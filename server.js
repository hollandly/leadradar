// 线索雷达 LeadRadar v1.1 后端 - 纯 Node 内置模块，零第三方依赖
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, maskContact, extractContact, dedupKey, getSetting, setSetting, DB_PATH } = require('./src/db');
const { scoreLead } = require('./src/scorer');
const collector = require('./src/collector');

const PORT = Number(process.env.PORT) || 3210;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');
const VERSION = '1.1';

// ============ 常量与白名单 ============
const ALLOWED_PLATFORMS = ['抖音', '小红书', '快手', 'B站', '知乎', '微博', 'TikTok', 'X'];
// 允许跨域携带 Bearer 令牌访问 API 的前端来源（GitHub Pages 静态前端 + 本机/公网 API）
const ALLOWED_ORIGINS = ['https://hollandly.github.io'];
const STATUSES = ['待触达', '已触达', '已回复'];
const CHANNELS = ['站内私信', '留资表单', '导出线索'];
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const CSP_HTML = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

// ============ 访问密钥（公网防未授权访问） ============
const KEY_FILE = path.join(__dirname, 'data', 'access-key.txt');
function loadAccessKey() {
  if (process.env.LEADRADAR_KEY && process.env.LEADRADAR_KEY.trim()) return process.env.LEADRADAR_KEY.trim();
  try {
    const k = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (k.length >= 8) return k;
  } catch { /* 首次运行生成 */ }
  const hex = crypto.randomBytes(8).toString('hex').toUpperCase();
  const key = 'LR-' + hex.match(/.{4}/g).join('-');
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  fs.writeFileSync(KEY_FILE, key + '\n', { mode: 0o600 });
  return key;
}
const ACCESS_KEY = loadAccessKey();
const KEY_DIGEST = crypto.createHash('sha256').update(ACCESS_KEY).digest();
const COOKIE_NAME = 'lr_sid';
const COOKIE_MAX_AGE = 30 * 24 * 3600; // 30 天

function safeEqualStr(a, b) {
  const da = crypto.createHash('sha256').update(String(a || '')).digest();
  const db2 = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(da, db2);
}
function signSid(sid) {
  return crypto.createHmac('sha256', KEY_DIGEST).update('sid:' + sid).digest('hex');
}
// 登录会话：服务端 sessions 表登记（退出即吊销），令牌 = sid.签名
function issueSession() {
  const sid = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO sessions(id) VALUES(?)').run(sid);
  db.prepare("DELETE FROM sessions WHERE id NOT IN (SELECT id FROM sessions ORDER BY created_at DESC, rowid DESC LIMIT 20)").run();
  return sid + '.' + signSid(sid);
}
function verifySession(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [sid, sig] = parts;
  if (!/^[a-f0-9]{32}$/.test(sid) || !/^[a-f0-9]{64}$/.test(sig)) return null;
  if (!safeEqualStr(sig, signSid(sid))) return null;
  return db.prepare('SELECT id FROM sessions WHERE id=?').get(sid) ? sid : null;
}
function revokeSession(token) {
  const sid = verifySession(token);
  if (sid) db.prepare('DELETE FROM sessions WHERE id=?').run(sid);
}
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i <= 0) return;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* 忽略畸形 cookie */ }
  });
  return out;
}
function isAuthed(req) {
  const hkey = req.headers['x-access-key'];
  if (hkey && safeEqualStr(hkey, ACCESS_KEY)) return true;
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const t = auth.slice(7).trim();
    if (safeEqualStr(t, ACCESS_KEY) || verifySession(t)) return true;
  }
  const cookies = parseCookies(req);
  return !!verifySession(cookies[COOKIE_NAME]);
}
function sessionCookie(req, token) {
  const secure = String(req.headers['x-forwarded-proto'] || '') === 'https' ? '; Secure' : '';
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}${secure}`;
}
function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

// ============ 限流（内存滑动窗口） ============
const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  let arr = (buckets.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) {
    buckets.set(key, arr);
    return { ok: false, retryAfter: Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000)) };
  }
  arr.push(now);
  buckets.set(key, arr);
  return { ok: true };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of buckets) {
    const kept = arr.filter(t => now - t < 60 * 60 * 1000);
    if (kept.length) buckets.set(k, kept); else buckets.delete(k);
  }
}, 10 * 60 * 1000).unref();

function clientIp(req) {
  // 经隧道访问时以代理追加的最右侧地址为准，避免客户端伪造首段 X-Forwarded-For 绕过限流
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const parts = String(xff).split(',').map(s => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

// ============ 响应工具 ============
function writeHeadExtra(res, extra) { for (const k in extra) res.setHeader(k, extra[k]); }

function json(res, code, data, extra) {
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }, SEC_HEADERS, extra || {}));
  res.end(JSON.stringify(data));
}

function staticFile(res, file, cache = 'no-cache') {
  const ext = path.extname(file).toLowerCase();
  const type = STATIC_TYPES[ext];
  if (!type) { res.writeHead(404, SEC_HEADERS); res.end('Not found'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, SEC_HEADERS); res.end('Not found'); return; }
    const extra = Object.assign({ 'Content-Type': type, 'Cache-Control': cache }, SEC_HEADERS);
    if (ext === '.html') extra['Content-Security-Policy'] = CSP_HTML;
    res.writeHead(200, extra);
    res.end(data);
  });
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function body(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0, settled = false;
    const chunks = [];
    req.on('data', c => {
      if (settled) return;
      size += c.length;
      if (size > limit) {
        settled = true;
        chunks.length = 0;
        reject(new HttpError(413, '请求体过大'));
        req.resume(); // 丢弃剩余数据，不缓存
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch { reject(new HttpError(400, '请求格式错误')); }
    });
    req.on('error', () => { if (!settled) { settled = true; reject(new HttpError(400, '请求读取失败')); } });
  });
}

// 文本清洗：去控制字符、截断长度
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function parseId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 && id < 1e12 ? id : null;
}

// ============ 数据模型辅助 ============
function keywordRows() { return db.prepare('SELECT * FROM keywords WHERE enabled=1').all(); }
function allKwString(rows) { return rows.map(r => r.include_kw).join(','); }
function defaultSearchKw(rows) {
  const terms = [];
  for (const r of rows) {
    for (const t of String(r.include_kw || '').split(/[,，]/)) {
      const s = t.trim();
      if (s && !terms.includes(s)) terms.push(s);
    }
  }
  return terms.slice(0, 6).join(',');
}
function classifyIndustry(text, rows) {
  const low = String(text || '').toLowerCase();
  for (const r of rows) {
    const parts = String(r.include_kw || '').split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean);
    if (parts.some(k => low.includes(k))) return r.industry;
  }
  return '其他';
}

// 将一条采集项评分并入库（含去重）；所有 PII 在入库前脱敏
function ingest(item, kwString, rows) {
  const rawContent = String(item.content || '');
  const key = dedupKey(item.platform, rawContent);
  const exists = db.prepare('SELECT id FROM leads WHERE dedup_key=?').get(key);
  if (exists) return { added: false, dup: true };
  const sc = scoreLead(item, kwString);
  if (sc.rejected) return { added: false, rejected: true };
  const hitsKw = (sc.hits || []).join(',');
  const contact = maskContact(item.contact || '') || extractContact(rawContent);
  const industry = item.industry || classifyIndustry(rawContent, rows);
  db.prepare(`INSERT INTO leads
    (platform,author,content,industry,keywords,contact,score,score_kw,score_intent,score_time,score_contact,confidence,source_url,published_at,dedup_key)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(item.platform, maskContact(item.author || ''), maskContact(rawContent), industry, hitsKw,
      contact, sc.score, sc.kw, sc.intent, sc.time, sc.contact,
      sc.confidence, item.source_url || '', item.published_at || null, key);
  return { added: true, score: sc.score };
}

// ============ 扫描任务 ============
let scanBusy = false;
async function runScan(opts) {
  const platforms = (Array.isArray(opts.platforms) ? opts.platforms : []).filter(p => ALLOWED_PLATFORMS.includes(p));
  if (!platforms.length) throw new HttpError(400, '请选择至少一个有效平台');
  const rows = keywordRows();
  const searchKw = cleanText(opts.keyword, 100) || defaultSearchKw(rows);
  if (!searchKw) throw new HttpError(400, '请填写关键词或启用至少一个词库');
  const maxItems = Math.min(100, Math.max(1, Number(opts.maxItems) || 30));
  const kwString = allKwString(rows);
  const source = opts.source || 'manual';

  const runIns = db.prepare('INSERT INTO runs(platforms,note) VALUES(?,?)')
    .run(platforms.join(','), (source === 'auto' ? '[自动任务] ' : '') + '关键词：' + searchKw);
  const runId = runIns.lastInsertRowid;

  let scanned = 0, matched = 0, added = 0, realCount = 0, demoCount = 0;
  const details = [];

  for (const pf of platforms) {
    let items = [];
    try {
      if (collector.cliReady() && collector.isLoggedIn(pf)) {
        items = await collector.collectReal(pf, searchKw, maxItems);
        realCount++;
      } else {
        const pool = collector.collectDemo().filter(x => x.platform === pf);
        items = pool;
        demoCount++;
        if (!items.length) details.push(pf + '：暂无演示数据');
      }
    } catch (e) {
      const pool = collector.collectDemo().filter(x => x.platform === pf);
      items = pool;
      demoCount++;
      details.push(pf + ' 真实采集失败，改用演示：' + cleanText(e.message, 40));
    }
    scanned += items.length;
    for (const it of items) {
      matched++;
      const r = ingest(it, kwString, rows);
      if (r.added) added++;
    }
  }
  const mode = realCount && demoCount ? 'mixed' : realCount ? 'real' : 'demo';
  const note = (mode === 'demo' ? '[演示数据] ' : mode === 'mixed' ? '[混合模式] ' : '')
    + (source === 'auto' ? '[自动任务] ' : '') + '关键词：' + searchKw
    + (details.length ? ' | ' + details.join('; ') : '');
  db.prepare('UPDATE runs SET scanned=?,matched=?,added=?,status=?,note=? WHERE id=?')
    .run(scanned, matched, added, 'done', note, runId);
  return { ok: true, mode, scanned, matched, added, runId, details };
}

// ============ 自动任务（每日定时扫描） ============
const DEFAULT_AUTO = { enabled: false, time: '09:00', platforms: ['抖音', '小红书'], keyword: '' };
function readAutoScan() {
  const v = getSetting('autoScan', null);
  if (!v || typeof v !== 'object') return Object.assign({}, DEFAULT_AUTO);
  return {
    enabled: !!v.enabled,
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(v.time || '') ? v.time : DEFAULT_AUTO.time,
    platforms: (Array.isArray(v.platforms) ? v.platforms : DEFAULT_AUTO.platforms).filter(p => ALLOWED_PLATFORMS.includes(p)),
    keyword: cleanText(v.keyword, 100),
  };
}
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

async function checkAutoScan() {
  if (scanBusy) return;
  const cfg = readAutoScan();
  if (!cfg.enabled || !cfg.platforms.length) return;
  const now = new Date();
  const today = ymd(now);
  if (getSetting('autoScanLastDate', '') === today) return;
  const [hh, mm] = cfg.time.split(':').map(Number);
  const sched = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
  const diff = now.getTime() - sched.getTime();
  if (diff < 0 || diff > 15 * 60 * 1000) return;
  setSetting('autoScanLastDate', today);
  scanBusy = true;
  try {
    const r = await runScan({ platforms: cfg.platforms, keyword: cfg.keyword, maxItems: 30, source: 'auto' });
    console.log(`[自动任务] 完成：扫描 ${r.scanned} 入库 ${r.added}`);
  } catch (e) {
    console.error('[自动任务] 失败：', e.message);
  } finally {
    scanBusy = false;
  }
}
const autoTimer = setInterval(checkAutoScan, 30 * 1000);
autoTimer.unref();

// ============ CSV 安全转义（防公式注入） ============
function csvCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

// ============ 请求处理 ============
async function handle(req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { json(res, 400, { ok: false, error: '无效请求' }); return; }
  const p = url.pathname;
  const ip = clientIp(req);

  // 跨域白名单（GitHub Pages 静态前端调用本 API，使用 Authorization Bearer 会话令牌，不携带跨站 Cookie）
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') {
    if (origin && ALLOWED_ORIGINS.includes(origin)) { res.writeHead(204, SEC_HEADERS); res.end(); }
    else json(res, 403, { ok: false, error: '来源不允许' });
    return;
  }

  // 全局限流：每 IP 每 5 分钟最多 900 次请求（静态资源也计）
  const rlAll = rateLimit('all:' + ip, 900, 5 * 60 * 1000);
  if (!rlAll.ok) { json(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' }, { 'Retry-After': String(rlAll.retryAfter) }); return; }

  // ---------- 静态资源（无需登录，仅登录页与前端资源） ----------
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (p === '/' || p === '/index.html') { staticFile(res, path.join(PUBLIC, 'index.html')); return; }
    if (p === '/favicon.ico') { res.writeHead(204, SEC_HEADERS); res.end(); return; }
    if (p.startsWith('/static/')) {
      const name = p.slice(8);
      if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) { json(res, 400, { ok: false, error: '无效路径' }); return; }
      const target = path.resolve(PUBLIC, name);
      if (!target.startsWith(path.resolve(PUBLIC) + path.sep)) { json(res, 403, { ok: false, error: '禁止访问' }); return; }
      staticFile(res, target);
      return;
    }
  }

  // ---------- 鉴权接口（无需登录） ----------
  if (p === '/api/auth/check' && req.method === 'GET') {
    json(res, 200, { ok: true, authed: isAuthed(req), version: VERSION });
    return;
  }
  if (p === '/api/auth/login' && req.method === 'POST') {
    const rl = rateLimit('login:' + ip, 10, 15 * 60 * 1000);
    if (!rl.ok) { json(res, 429, { ok: false, error: '尝试次数过多，请稍后再试' }, { 'Retry-After': String(rl.retryAfter) }); return; }
    let b;
    try { b = await body(req, 4 * 1024); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
    if (!safeEqualStr(cleanText(b.key, 80), ACCESS_KEY)) {
      json(res, 401, { ok: false, error: '访问密钥不正确' });
      return;
    }
    const token = issueSession();
    json(res, 200, { ok: true, token }, { 'Set-Cookie': sessionCookie(req, token) });
    return;
  }
  if (p === '/api/auth/logout' && req.method === 'POST') {
    const cookies = parseCookies(req);
    if (cookies[COOKIE_NAME]) revokeSession(cookies[COOKIE_NAME]);
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) revokeSession(auth.slice(7).trim());
    json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() });
    return;
  }

  // ---------- 以下所有接口都需要登录 ----------
  if (p.startsWith('/api/')) {
    if (!isAuthed(req)) { json(res, 401, { ok: false, error: '未登录或会话已失效' }); return; }
    const rlApi = rateLimit('api:' + ip, 240, 60 * 1000);
    if (!rlApi.ok) { json(res, 429, { ok: false, error: '操作过于频繁，请稍后再试' }, { 'Retry-After': String(rlApi.retryAfter) }); return; }

    // ---------- 扫描 ----------
    if (p === '/api/scan' && req.method === 'POST') {
      const rlScan = rateLimit('scan:' + ip, 40, 10 * 60 * 1000);
      if (!rlScan.ok) { json(res, 429, { ok: false, error: '扫描太频繁，请稍后再试' }, { 'Retry-After': String(rlScan.retryAfter) }); return; }
      if (scanBusy) { json(res, 409, { ok: false, error: '已有扫描任务在执行，请稍候' }); return; }
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      scanBusy = true;
      try {
        const r = await runScan({ platforms: b.platforms, keyword: b.keyword, maxItems: b.maxItems, source: 'manual' });
        json(res, 200, r);
      } catch (e) {
        json(res, e.status || 500, { ok: false, error: e.status ? e.message : '扫描失败，请稍后重试' });
        if (!e.status) console.error('[scan]', e.stack || e.message);
      } finally { scanBusy = false; }
      return;
    }

    // ---------- 线索列表 ----------
    if (p === '/api/leads' && req.method === 'GET') {
      const q = url.searchParams;
      let sql = 'SELECT * FROM leads WHERE 1=1';
      const args = [];
      const platform = cleanText(q.get('platform'), 20);
      const industry = cleanText(q.get('industry'), 30);
      const status = q.get('status');
      if (platform) { sql += ' AND platform=?'; args.push(platform); }
      if (industry) { sql += ' AND industry=?'; args.push(industry); }
      if (status) {
        if (!STATUSES.includes(status)) { json(res, 400, { ok: false, error: '无效状态' }); return; }
        sql += ' AND status=?'; args.push(status);
      }
      if (q.get('minScore')) {
        const ms = Number(q.get('minScore'));
        if (Number.isFinite(ms)) { sql += ' AND score>=?'; args.push(ms); }
      }
      const kw = cleanText(q.get('q'), 50);
      if (kw) { sql += ' AND (content LIKE ? OR keywords LIKE ?)'; args.push('%' + kw + '%', '%' + kw + '%'); }
      sql += ' ORDER BY score DESC, collected_at DESC LIMIT 500';
      const rows = db.prepare(sql).all(...args);
      json(res, 200, { ok: true, total: rows.length, leads: rows });
      return;
    }

    // ---------- 更新线索（触达状态/话术/通道） ----------
    if (p.startsWith('/api/leads/') && req.method === 'PATCH') {
      const id = parseId(p.split('/').pop());
      if (!id) { json(res, 400, { ok: false, error: '无效ID' }); return; }
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const fields = []; const vals = [];
      if (b.status !== undefined) {
        if (!STATUSES.includes(b.status)) { json(res, 400, { ok: false, error: '无效状态' }); return; }
        fields.push('status=?'); vals.push(b.status);
      }
      if (b.channel !== undefined) {
        if (!CHANNELS.includes(b.channel)) { json(res, 400, { ok: false, error: '无效通道' }); return; }
        fields.push('channel=?'); vals.push(b.channel);
      }
      if (b.message !== undefined) { fields.push('message=?'); vals.push(cleanText(b.message, 2000)); }
      if (!fields.length) { json(res, 400, { ok: false, error: '没有可更新字段' }); return; }
      vals.push(id);
      const r = db.prepare('UPDATE leads SET ' + fields.join(',') + ' WHERE id=?').run(...vals);
      if (!r.changes) { json(res, 404, { ok: false, error: '线索不存在' }); return; }
      json(res, 200, { ok: true });
      return;
    }

    // ---------- 生成话术 ----------
    if (p === '/api/draft' && req.method === 'POST') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const id = parseId(b.id);
      if (!id) { json(res, 400, { ok: false, error: '无效线索ID' }); return; }
      const lead = db.prepare('SELECT * FROM leads WHERE id=?').get(id);
      if (!lead) { json(res, 404, { ok: false, error: '线索不存在' }); return; }
      const channel = CHANNELS.includes(b.channel) ? b.channel : '站内私信';
      const snippet = (lead.content || '').replace(/\s+/g, ' ').slice(0, 24);
      const msg = `您好，看到您在找「${snippet}」，我们在这个领域有成熟经验，可以给您一份方案和报价参考，方便的话聊两句？`;
      db.prepare('UPDATE leads SET message=?,channel=? WHERE id=?').run(msg, channel, id);
      json(res, 200, { ok: true, message: msg });
      return;
    }

    // ---------- 关键词管理 ----------
    if (p === '/api/keywords' && req.method === 'GET') {
      json(res, 200, { ok: true, keywords: db.prepare('SELECT * FROM keywords ORDER BY id').all() });
      return;
    }
    if (p === '/api/keywords' && req.method === 'POST') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const industry = cleanText(b.industry, 30);
      const include_kw = cleanText(b.include_kw, 300);
      const exclude_kw = cleanText(b.exclude_kw, 200);
      if (!industry || !include_kw) { json(res, 400, { ok: false, error: '行业和包含关键词不能为空' }); return; }
      const enabled = b.enabled ? 1 : 0;
      if (b.id) {
        const id = parseId(b.id);
        if (!id) { json(res, 400, { ok: false, error: '无效ID' }); return; }
        const r = db.prepare('UPDATE keywords SET industry=?,include_kw=?,exclude_kw=?,enabled=? WHERE id=?')
          .run(industry, include_kw, exclude_kw, enabled, id);
        if (!r.changes) { json(res, 404, { ok: false, error: '词库不存在' }); return; }
      } else {
        db.prepare('INSERT INTO keywords(industry,include_kw,exclude_kw,enabled) VALUES(?,?,?,?)')
          .run(industry, include_kw, exclude_kw, enabled);
      }
      json(res, 200, { ok: true });
      return;
    }
    if (p === '/api/keywords/toggle' && req.method === 'POST') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const id = parseId(b.id);
      if (!id) { json(res, 400, { ok: false, error: '无效ID' }); return; }
      db.prepare('UPDATE keywords SET enabled=? WHERE id=?').run(b.enabled ? 1 : 0, id);
      json(res, 200, { ok: true });
      return;
    }
    if (p.startsWith('/api/keywords/') && req.method === 'DELETE') {
      const id = parseId(p.split('/').pop());
      if (!id) { json(res, 400, { ok: false, error: '无效ID' }); return; }
      db.prepare('DELETE FROM keywords WHERE id=?').run(id);
      json(res, 200, { ok: true });
      return;
    }
    // 重置演示数据：只删演示来源（source_url 含 /demo）的线索与演示运行记录
    if (p === '/api/reset-demo' && req.method === 'POST') {
      const d1 = db.prepare("DELETE FROM leads WHERE source_url LIKE '%/demo%'").run();
      const d2 = db.prepare("DELETE FROM runs WHERE note LIKE '%演示%'").run();
      json(res, 200, { ok: true, removedLeads: Number(d1.changes), removedRuns: Number(d2.changes) });
      return;
    }

    // ---------- 自动任务设置 ----------
    if (p === '/api/settings' && req.method === 'GET') {
      json(res, 200, { ok: true, autoScan: readAutoScan(), lastAutoScanDate: getSetting('autoScanLastDate', null), platforms: ALLOWED_PLATFORMS });
      return;
    }
    if (p === '/api/settings' && req.method === 'PUT') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const a = b.autoScan;
      if (!a || typeof a !== 'object') { json(res, 400, { ok: false, error: '缺少 autoScan 配置' }); return; }
      if (a.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(a.time))) { json(res, 400, { ok: false, error: '时间格式应为 HH:MM' }); return; }
      const platforms = (Array.isArray(a.platforms) ? a.platforms : []).filter(x => ALLOWED_PLATFORMS.includes(x));
      if (a.enabled && !platforms.length) { json(res, 400, { ok: false, error: '开启自动任务需至少选择一个平台' }); return; }
      const cfg = {
        enabled: !!a.enabled,
        time: a.time || '09:00',
        platforms: platforms.length ? platforms : DEFAULT_AUTO.platforms,
        keyword: cleanText(a.keyword, 100),
      };
      setSetting('autoScan', cfg);
      json(res, 200, { ok: true, autoScan: cfg });
      return;
    }

    // ---------- 统计 ----------
    if (p === '/api/stats' && req.method === 'GET') {
      const total = db.prepare('SELECT COUNT(*) c FROM leads').get().c;
      const high = db.prepare('SELECT COUNT(*) c FROM leads WHERE score>=80').get().c;
      const touched = db.prepare("SELECT COUNT(*) c FROM leads WHERE status!='待触达'").get().c;
      const replied = db.prepare("SELECT COUNT(*) c FROM leads WHERE status='已回复'").get().c;
      const byPlatform = db.prepare('SELECT platform, COUNT(*) c FROM leads GROUP BY platform ORDER BY c DESC').all();
      const byIndustry = db.prepare('SELECT industry, COUNT(*) c FROM leads GROUP BY industry ORDER BY c DESC LIMIT 8').all();
      json(res, 200, { ok: true, total, high, touched, replied, byPlatform, byIndustry });
      return;
    }

    // ---------- 运行日志 ----------
    if (p === '/api/runs' && req.method === 'GET') {
      json(res, 200, { ok: true, runs: db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 30').all() });
      return;
    }

    // ---------- 导出 ----------
    if (p === '/api/export' && req.method === 'GET') {
      const q = url.searchParams;
      const format = q.get('format') === 'json' ? 'json' : 'csv';
      let sql = 'SELECT * FROM leads WHERE 1=1';
      const args = [];
      const industry = cleanText(q.get('industry'), 30);
      if (industry) { sql += ' AND industry=?'; args.push(industry); }
      if (q.get('minScore')) { const ms = Number(q.get('minScore')); if (Number.isFinite(ms)) { sql += ' AND score>=?'; args.push(ms); } }
      sql += ' ORDER BY score DESC LIMIT 5000';
      const rows = db.prepare(sql).all(...args);
      if (format === 'json') { json(res, 200, { ok: true, data: rows }); return; }
      const cols = ['id', 'platform', 'author', 'content', 'industry', 'keywords', 'contact', 'score', 'channel', 'status', 'source_url', 'collected_at'];
      const csv = '\uFEFF' + cols.join(',') + '\r\n' + rows.map(r => cols.map(c => csvCell(r[c])).join(',')).join('\r\n');
      res.writeHead(200, Object.assign({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="leads.csv"',
        'Cache-Control': 'no-store',
      }, SEC_HEADERS));
      res.end(csv);
      return;
    }

    // ---------- 系统状态 ----------
    if (p === '/api/status' && req.method === 'GET') {
      json(res, 200, {
        ok: true,
        version: VERSION,
        cliReady: collector.cliReady(),
        loggedIn: Object.keys(collector.PLATFORM_CODE).map(pf => ({
          platform: pf,
          logged: collector.isLoggedIn(pf),
          searchable: collector.SEARCH_OK.has(pf),
        })),
        platforms: ALLOWED_PLATFORMS,
        autoScan: readAutoScan(),
        lastAutoScanDate: getSetting('autoScanLastDate', null),
      });
      return;
    }
  }

  json(res, 404, { ok: false, error: 'Not found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(err => {
    if (err instanceof HttpError) { json(res, err.status, { ok: false, error: err.message }); return; }
    console.error('[未捕获异常]', err && (err.stack || err.message));
    if (!res.headersSent) json(res, 500, { ok: false, error: '服务器内部错误' });
    else res.end();
  });
});

// 防慢速攻击
server.headersTimeout = 15 * 1000;
server.requestTimeout = 60 * 1000;
server.keepAliveTimeout = 65 * 1000;

process.on('uncaughtException', err => console.error('[未捕获异常]', err && (err.stack || err.message)));
process.on('unhandledRejection', err => console.error('[未处理拒绝]', err && (err.stack || err.message)));

server.listen(PORT, HOST, () => {
  console.log(`线索雷达 LeadRadar v${VERSION} 已启动：http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`数据文件：${DB_PATH}`);
  console.log(`访问密钥：${ACCESS_KEY}（文件：${KEY_FILE}）`);
  checkAutoScan();
});
