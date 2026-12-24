// 线索雷达 LeadRadar v1.1 后端 - 纯 Node 内置模块，零第三方依赖
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, maskContact, maskName, extractContact, dedupKey, getSetting, setSetting, DB_PATH } = require('./src/db');
const { scoreLead, normalizeWeights, DEFAULT_WEIGHTS } = require('./src/scorer');
const { INDUSTRY_PRESETS, INDUSTRY_PACKS } = require('./src/industries');
const { buildXlsx } = require('./src/xlsx');
const { REGIONS, REGION_OPTIONS, withRegion, classifyRegion } = require('./src/regions');
const collector = require('./src/collector');

const PORT = Number(process.env.PORT) || 3210;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');
const VERSION = '2.0';

// ============ 常量与白名单 ============
const ALLOWED_PLATFORMS = ['抖音', '小红书', '快手', 'B站', '知乎', '微博', 'TikTok', 'X'];
// 允许跨域携带 Bearer 令牌访问 API 的前端来源（GitHub Pages 静态前端 + 本机/公网 API）
const ALLOWED_ORIGINS = ['https://hollandly.github.io'];
const STATUSES = ['待触达', '已触达', '已回复', '已成交', '已放弃'];
const OPEN_STATUSES = ['待触达', '已触达', '已回复']; // 计入「进行中」的看板状态
const CHANNELS = ['站内私信', '留资表单', '导出线索'];
const DRAFT_TEMPLATES = [
  { id: 'friendly', name: '亲切请方案', desc: '先给案例和报价单，降低对方防备' },
  { id: 'direct', name: '直接报价', desc: '突出价格实在、不合适也没关系' },
  { id: 'expert', name: '专业方案', desc: '强调同类项目经验与工期/预算测算' },
];
// 平台接入信息（与 OpenMediaCrawl 能力保持一致，不夸大）
const PLATFORM_DESC = {
  '抖音': { code: 'douyin', char: '抖', desc: '短视频/图文评论与搜索需求，公开内容采集', method: '关键词搜索' },
  '小红书': { code: 'xhs', char: '红', desc: '笔记与评论中的求推荐/求购需求', method: '关键词搜索' },
  '快手': { code: 'kuaishou', char: '快', desc: '老铁需求与二手/设备类求购信息', method: '关键词搜索' },
  'B站': { code: 'bilibili', char: 'B', desc: '专栏与视频简介中的合作/服务需求', method: '关键词搜索' },
  '知乎': { code: 'zhihu', char: '知', desc: '问答中的求推荐、求方案需求', method: '演示数据（引擎暂未开放搜索）' },
  '微博': { code: 'weibo', char: '微', desc: '公开博文中的需求与求助', method: '演示数据（引擎暂未开放搜索）' },
  'TikTok': { code: 'tiktok', char: 'T', desc: '海外版短视频公开需求（需对应区网络）', method: '关键词搜索' },
  'X': { code: 'x', char: 'X', desc: '海外社媒公开求购/合作帖', method: '关键词搜索' },
};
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

// ---------- 意向模型权重 / 过滤规则 ----------
function readWeights() {
  return normalizeWeights(getSetting('scoreWeights', null));
}
function readRules() {
  const v = getSetting('rules', null);
  return { excludeAds: !(v && typeof v === 'object' && v.excludeAds === false) };
}
function readScoring() {
  return { weights: readWeights(), excludeAds: readRules().excludeAds };
}

// 将一条采集项评分并入库（含去重）；所有 PII 在入库前脱敏
function ingest(item, kwString, rows, scoring) {
  const scOpts = scoring || readScoring();
  const rawContent = String(item.content || '');
  const key = dedupKey(item.platform, rawContent);
  const exists = db.prepare('SELECT id FROM leads WHERE dedup_key=?').get(key);
  if (exists) return { added: false, dup: true };
  const sc = scoreLead(item, kwString, scOpts);
  if (sc.rejected) return { added: false, rejected: true };
  const hitsKw = (sc.hits || []).join(',');
  const contact = maskContact(item.contact || '') || extractContact(rawContent);
  const industry = item.industry || classifyIndustry(rawContent, rows);
  const region = classifyRegion(rawContent) || (item.region ? String(item.region).trim() : '') || '';
  db.prepare(`INSERT INTO leads
    (platform,author,content,industry,region,keywords,contact,score,score_kw,score_intent,score_time,score_contact,confidence,source_url,published_at,dedup_key,channel)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(item.platform, maskContact(item.author || ''), maskContact(rawContent), industry, region, hitsKw,
      contact, sc.score, sc.kw, sc.intent, sc.time, sc.contact,
      sc.confidence, item.source_url || '', item.published_at || null, key, item.channel || '导出线索');
  return { added: true, score: sc.score };
}

// ---------- 站内私信话术 ----------
function buildDraft(lead, templateId, channel, origin) {
  const snippet = String(lead.content || '').replace(/\s+/g, ' ').replace(/^【留资表单】[^｜]*｜/, '').slice(0, 28);
  const tpl = DRAFT_TEMPLATES.some(t => t.id === templateId) ? templateId : 'friendly';
  if (channel === '留资表单') {
    return `您好，看到您在找「${snippet}」。方便的话填一下我们的需求登记表（约 1 分钟），我按您的情况出一份方案和报价：${origin}/f`;
  }
  if (tpl === 'direct') {
    return `您好，看到您的需求「${snippet}」。我们可以按您的量给到实在报价，先发一份方案和价格给您对比，不合适也没关系。`;
  }
  if (tpl === 'expert') {
    return `您好，关注到您在找「${snippet}」。我们做过同类项目，可先提供方案清单与预算测算，您留个联系方式，我把资料发您。`;
  }
  return `您好，看到您在找「${snippet}」，我们正好做这块，有现成案例和报价单，方便的话我发您参考一下？`;
}
function appOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!/^[a-zA-Z0-9.-]+(:\d+)?$/.test(host)) return '';
  return `${proto === 'https' ? 'https' : 'http'}://${host}`;
}

// ---------- 留资表单配置 ----------
const DEFAULT_FORM = {
  title: '获取专属方案与报价',
  subtitle: '留下需求，我们会在 24 小时内联系您',
  industries: ['物流运输', '装修建材', '企业服务', '制造加工', '其他'],
  enabled: true,
};
function readForm() {
  const v = getSetting('leadForm', null);
  if (!v || typeof v !== 'object') return Object.assign({}, DEFAULT_FORM);
  const inds = (Array.isArray(v.industries) ? v.industries : DEFAULT_FORM.industries)
    .map(x => cleanText(x, 20)).filter(Boolean).slice(0, 12);
  return {
    title: cleanText(v.title, 40) || DEFAULT_FORM.title,
    subtitle: cleanText(v.subtitle, 80) || DEFAULT_FORM.subtitle,
    industries: inds.length ? inds : DEFAULT_FORM.industries,
    enabled: v.enabled !== false,
  };
}

// ============ 扫描任务 ============
let scanBusy = false;
async function runScan(opts) {
  const platforms = (Array.isArray(opts.platforms) ? opts.platforms : []).filter(p => ALLOWED_PLATFORMS.includes(p));
  if (!platforms.length) throw new HttpError(400, '请选择至少一个有效平台');
  const rows = keywordRows();
  const baseKw = cleanText(opts.keyword, 100) || defaultSearchKw(rows);
  // 地区选择：拼到搜索词前面收窄范围；「全国」/留空表示不限
  const region = cleanText(opts.region, 30);
  const searchKw = withRegion(baseKw, region);
  if (!searchKw) throw new HttpError(400, '请填写关键词或启用至少一个词库');
  const maxItems = Math.min(100, Math.max(1, Number(opts.maxItems) || 30));
  const kwString = allKwString(rows);
  const scoring = readScoring();
  const source = opts.source || 'manual';

  const runIns = db.prepare('INSERT INTO runs(platforms,note) VALUES(?,?)')
    .run(platforms.join(','), (source === 'auto' ? '[自动任务] ' : '') + '关键词：' + searchKw + (region && region !== '全国' ? ' [地区：' + region + ']' : ''));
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
      // 扫描时指定地区则打上地区标签（内容里识别不到时作为兜底）
      const r = ingest(Object.assign({}, it, { region: region || it.region }), kwString, rows, scoring);
      if (r.added) added++;
    }
  }
  const mode = realCount && demoCount ? 'mixed' : realCount ? 'real' : 'demo';
  const note = (mode === 'demo' ? '[演示数据] ' : mode === 'mixed' ? '[混合模式] ' : '')
    + (source === 'auto' ? '[自动任务] ' : '') + '关键词：' + searchKw
    + (region && region !== '全国' ? ' [地区：' + region + ']' : '')
    + (details.length ? ' | ' + details.join('; ') : '');
  db.prepare('UPDATE runs SET scanned=?,matched=?,added=?,status=?,note=? WHERE id=?')
    .run(scanned, matched, added, 'done', note, runId);
  return { ok: true, mode, scanned, matched, added, runId, details, region };
}

// ============ 自动任务（每日多时段定时扫描） ============
const DEFAULT_AUTO = { enabled: false, time: '09:00', times: ['09:00'], maxItems: 30, platforms: ['抖音', '小红书'], keyword: '', region: '' };
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function cleanTimes(v) {
  const list = Array.isArray(v) ? v : (v ? [v] : []);
  const out = [];
  for (const t of list) {
    const s = String(t || '').trim();
    if (TIME_RE.test(s) && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 4).sort();
}
function readAutoScan() {
  const v = getSetting('autoScan', null);
  if (!v || typeof v !== 'object') return Object.assign({}, DEFAULT_AUTO, { times: DEFAULT_AUTO.times.slice() });
  const times = cleanTimes(v.times && v.times.length ? v.times : v.time);
  const finalTimes = times.length ? times : [DEFAULT_AUTO.time];
  const mi = Number(v.maxItems);
  return {
    enabled: !!v.enabled,
    time: finalTimes[0],
    times: finalTimes,
    maxItems: Number.isFinite(mi) ? Math.min(100, Math.max(1, Math.round(mi))) : DEFAULT_AUTO.maxItems,
    platforms: (Array.isArray(v.platforms) ? v.platforms : DEFAULT_AUTO.platforms).filter(p => ALLOWED_PLATFORMS.includes(p)),
    keyword: cleanText(v.keyword, 100),
    region: cleanText(v.region, 30),
  };
}
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
function nowLocal() {
  const d = new Date();
  return `${ymd(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

async function checkAutoScan() {
  if (scanBusy) return;
  const cfg = readAutoScan();
  if (!cfg.enabled || !cfg.platforms.length) return;
  const now = new Date();
  const today = ymd(now);
  // done 记录当天已执行过的时段，跨天自动清空
  let done = getSetting('autoScanDone', null);
  if (!done || typeof done !== 'object' || done.date !== today || !Array.isArray(done.slots)) done = { date: today, slots: [] };
  for (const t of cfg.times) {
    if (done.slots.includes(t)) continue;
    const [hh, mm] = t.split(':').map(Number);
    const sched = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    const diff = now.getTime() - sched.getTime();
    if (diff < 0 || diff > 15 * 60 * 1000) continue;
    done.slots.push(t);
    setSetting('autoScanDone', done);
    setSetting('autoScanLastDate', today);
    scanBusy = true;
    try {
      const r = await runScan({ platforms: cfg.platforms, keyword: cfg.keyword, region: cfg.region, maxItems: cfg.maxItems, source: 'auto' });
      console.log(`[自动任务 ${t}] 完成：扫描 ${r.scanned} 入库 ${r.added}`);
    } catch (e) {
      console.error(`[自动任务 ${t}] 失败：`, e.message);
    } finally {
      scanBusy = false;
    }
    return; // 单次轮询只执行一个时段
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
    if (p === '/f' || p === '/f/') { staticFile(res, path.join(PUBLIC, 'form.html')); return; }
    if (p === '/favicon.ico') { staticFile(res, path.join(PUBLIC, 'favicon.ico')); return; }
    if (p.startsWith('/static/')) {
      const name = p.slice(8);
      if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) { json(res, 400, { ok: false, error: '无效路径' }); return; }
      const target = path.resolve(PUBLIC, name);
      if (!target.startsWith(path.resolve(PUBLIC) + path.sep)) { json(res, 403, { ok: false, error: '禁止访问' }); return; }
      staticFile(res, target);
      return;
    }
  }

  // ---------- 公开留资表单（无需登录，限流 + 蜜罐 + 字段白名单） ----------
  if (p === '/api/public/form' && req.method === 'GET') {
    const rl = rateLimit('pubform:' + ip, 120, 60 * 1000);
    if (!rl.ok) { json(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' }, { 'Retry-After': String(rl.retryAfter) }); return; }
    const f = readForm();
    json(res, 200, { ok: true, enabled: f.enabled, title: f.title, subtitle: f.subtitle, industries: f.industries });
    return;
  }
  if (p === '/api/public/lead' && req.method === 'POST') {
    const rl = rateLimit('publead:' + ip, 8, 10 * 60 * 1000);
    if (!rl.ok) { json(res, 429, { ok: false, error: '提交过于频繁，请稍后再试' }, { 'Retry-After': String(rl.retryAfter) }); return; }
    let b;
    try { b = await body(req, 8 * 1024); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
    // 蜜罐字段：正常用户看不到也不会填写，填了直接静默丢弃
    if (cleanText(b.website, 100)) { json(res, 200, { ok: true }); return; }
    const form = readForm();
    if (!form.enabled) { json(res, 403, { ok: false, error: '表单暂未开放' }); return; }
    const name = cleanText(b.name, 30);
    const phone = cleanText(b.phone, 20).replace(/[\s-]/g, '');
    const industry = cleanText(b.industry, 20) || '其他';
    const region = cleanText(b.region, 30);
    const demand = cleanText(b.demand, 500);
    const pref = cleanText(b.pref, 20) || '电话';
    if (name.length < 1) { json(res, 400, { ok: false, error: '请填写姓名' }); return; }
    if (!/^1[3-9]\d{9}$/.test(phone)) { json(res, 400, { ok: false, error: '请填写正确的 11 位手机号' }); return; }
    if (demand.length < 2) { json(res, 400, { ok: false, error: '请简单描述您的需求' }); return; }
    if (!/^[\u4e00-\u9fa5A-Za-z0-9（）()·\s-]{1,20}$/.test(pref)) { json(res, 400, { ok: false, error: '期望联系方式格式不正确' }); return; }
    const key = dedupKey('留资表单', phone + '|' + demand);
    if (db.prepare('SELECT id FROM leads WHERE dedup_key=?').get(key)) { json(res, 200, { ok: true, dup: true }); return; }
    const rows = keywordRows();
    const kwString = allKwString(rows);
    const content = `【留资表单】${industry}｜${demand}（期望联系：${pref}）`;
    const regionFinal = classifyRegion(demand + ' ' + region) || region;
    const sc = scoreLead({ content: demand, contact: 'form' }, kwString, readScoring());
    // 留资表单自带联系方式，联系方式维度按权重给满；若被广告规则误杀则退回基础分，不丢真实留资
    const contactScore = sc.rejected ? Math.round(readWeights().contact) : sc.contact;
    const base = sc.rejected ? { kw: 0, intent: Math.round(readWeights().intent * 0.6), time: Math.round(readWeights().time * 0.6) } : { kw: sc.kw, intent: sc.intent, time: sc.time };
    const score = Math.min(100, base.kw + base.intent + base.time + contactScore);
    const industryFinal = rows.some(r => r.industry === industry) ? industry : (sc.rejected ? '其他' : classifyIndustry(content, rows));
    const pubAt = nowLocal();
    db.prepare(`INSERT INTO leads
      (platform,author,content,industry,region,keywords,contact,score,score_kw,score_intent,score_time,score_contact,confidence,source_url,dedup_key,channel,status,message,published_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('留资表单', maskName(name), content, industryFinal, regionFinal, (sc.hits || []).join(','), maskContact(phone),
        score, base.kw, base.intent, base.time, contactScore, 0.96, '/f', key, '留资表单', '待触达', '', pubAt);
    json(res, 200, { ok: true });
    return;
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
        const r = await runScan({ platforms: b.platforms, keyword: b.keyword, region: b.region, maxItems: b.maxItems, source: 'manual' });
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
      const region = cleanText(q.get('region'), 30);
      const status = q.get('status');
      const tab = q.get('tab');
      if (platform) { sql += ' AND platform=?'; args.push(platform); }
      if (industry) { sql += ' AND industry=?'; args.push(industry); }
      if (region) { sql += ' AND region=?'; args.push(region); }
      if (status) {
        if (!STATUSES.includes(status)) { json(res, 400, { ok: false, error: '无效状态' }); return; }
        sql += ' AND status=?'; args.push(status);
      }
      if (tab) {
        const TAB_SQL = {
          review: "status='待触达' AND message IS NOT NULL AND message<>''",
          todo: "status='待触达' AND (message IS NULL OR message='')",
          sent: "status='已触达'",
          replied: "status='已回复'",
          won: "status='已成交'",
          discarded: "status='已放弃'",
        };
        if (!TAB_SQL[tab]) { json(res, 400, { ok: false, error: '无效分组' }); return; }
        sql += ' AND ' + TAB_SQL[tab];
      }
      if (q.get('minScore')) {
        const ms = Number(q.get('minScore'));
        if (Number.isFinite(ms)) { sql += ' AND score>=?'; args.push(ms); }
      }
      const kw = cleanText(q.get('q'), 50);
      if (kw) { sql += ' AND (content LIKE ? OR keywords LIKE ? OR author LIKE ?)'; args.push('%' + kw + '%', '%' + kw + '%', '%' + kw + '%'); }
      sql += ' ORDER BY score DESC, collected_at DESC LIMIT 500';
      const rows = db.prepare(sql).all(...args);
      json(res, 200, { ok: true, total: rows.length, leads: rows });
      return;
    }

    // ---------- 删除线索 ----------
    if (p.startsWith('/api/leads/') && req.method === 'DELETE') {
      const id = parseId(p.split('/').pop());
      if (!id) { json(res, 400, { ok: false, error: '无效ID' }); return; }
      const r = db.prepare('DELETE FROM leads WHERE id=?').run(id);
      if (!r.changes) { json(res, 404, { ok: false, error: '线索不存在' }); return; }
      json(res, 200, { ok: true });
      return;
    }

    // ---------- 更新线索（触达状态/话术/通道） ----------
    if (p.startsWith('/api/leads/') && req.method === 'PATCH') {
      const id = parseId(p.split('/').pop());
      if (!id) { json(res, 400, { ok: false, error: '无效ID' }); return; }
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const old = db.prepare('SELECT id,status FROM leads WHERE id=?').get(id);
      if (!old) { json(res, 404, { ok: false, error: '线索不存在' }); return; }
      const fields = []; const vals = [];
      if (b.status !== undefined) {
        if (!STATUSES.includes(b.status)) { json(res, 400, { ok: false, error: '无效状态' }); return; }
        fields.push('status=?'); vals.push(b.status);
        if (b.status === '待触达') { fields.push('touched_at=NULL'); }
        else if (old.status === '待触达' && b.status !== '已放弃') { fields.push('touched_at=?'); vals.push(nowLocal()); }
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
    if (p === '/api/draft/templates' && req.method === 'GET') {
      json(res, 200, { ok: true, templates: DRAFT_TEMPLATES });
      return;
    }
    if (p === '/api/draft' && req.method === 'POST') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const id = parseId(b.id);
      if (!id) { json(res, 400, { ok: false, error: '无效线索ID' }); return; }
      const lead = db.prepare('SELECT * FROM leads WHERE id=?').get(id);
      if (!lead) { json(res, 404, { ok: false, error: '线索不存在' }); return; }
      if (lead.status === '已放弃') { json(res, 409, { ok: false, error: '该线索已放弃，不能生成话术' }); return; }
      const channel = CHANNELS.includes(b.channel) ? b.channel : '站内私信';
      const msg = buildDraft(lead, b.template, channel, appOrigin(req));
      db.prepare('UPDATE leads SET message=?,channel=? WHERE id=?').run(msg, channel, id);
      json(res, 200, { ok: true, message: msg, channel });
      return;
    }
    // 批量生成话术：ids 指定或按 minScore 筛选待触达且未生成话术的线索
    if (p === '/api/drafts/batch' && req.method === 'POST') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const template = DRAFT_TEMPLATES.some(t => t.id === b.template) ? b.template : 'friendly';
      const channel = CHANNELS.includes(b.channel) ? b.channel : '站内私信';
      const origin = appOrigin(req);
      let leads = [];
      if (Array.isArray(b.ids) && b.ids.length) {
        const ids = b.ids.map(parseId).filter(Boolean).slice(0, 50);
        if (!ids.length) { json(res, 400, { ok: false, error: '无效线索ID列表' }); return; }
        const ph = ids.map(() => '?').join(',');
        leads = db.prepare(`SELECT * FROM leads WHERE id IN (${ph}) AND status='待触达'`).all(...ids);
      } else {
        const ms = Number(b.minScore);
        const minScore = Number.isFinite(ms) ? Math.min(100, Math.max(0, ms)) : 80;
        leads = db.prepare("SELECT * FROM leads WHERE status='待触达' AND (message IS NULL OR message='') AND score>=? ORDER BY score DESC LIMIT 50").all(minScore);
      }
      const upd = db.prepare('UPDATE leads SET message=?,channel=? WHERE id=?');
      let count = 0;
      for (const l of leads) {
        if (l.status !== '待触达') continue;
        upd.run(buildDraft(l, template, channel, origin), channel, l.id);
        count++;
      }
      json(res, 200, { ok: true, count });
      return;
    }

    // ---------- 意向模型（权重配置） ----------
    if (p === '/api/scoring' && req.method === 'GET') {
      json(res, 200, { ok: true, weights: readWeights(), defaults: DEFAULT_WEIGHTS, rules: readRules() });
      return;
    }
    if (p === '/api/scoring' && req.method === 'PUT') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const src = b.weights && typeof b.weights === 'object' ? b.weights : null;
      if (!src) { json(res, 400, { ok: false, error: '缺少 weights 配置' }); return; }
      const w = {};
      for (const k of ['kw', 'intent', 'time', 'contact']) {
        const n = Number(src[k]);
        if (!Number.isFinite(n) || n < 0 || n > 100) { json(res, 400, { ok: false, error: '权重需为 0-100 的数字' }); return; }
        w[k] = Math.round(n);
      }
      if (w.kw + w.intent + w.time + w.contact !== 100) { json(res, 400, { ok: false, error: '四项权重之和必须等于 100' }); return; }
      setSetting('scoreWeights', w);
      json(res, 200, { ok: true, weights: w });
      return;
    }
    // 重新计算现有线索分数：按当前权重与规则对全部线索重打分（不改变线索状态）
    if (p === '/api/scoring/rescore' && req.method === 'POST') {
      const scoring = readScoring();
      const rows = keywordRows();
      const kwString = allKwString(rows);
      const all = db.prepare('SELECT * FROM leads').all();
      const upd = db.prepare('UPDATE leads SET score=?,score_kw=?,score_intent=?,score_time=?,score_contact=?,confidence=? WHERE id=?');
      let n = 0;
      for (const l of all) {
        if (l.platform === '留资表单') continue; // 表单留资不做重算，避免降级真实客户
        const sc = scoreLead({ content: l.content, contact: l.contact }, kwString, scoring);
        const sc2 = sc.rejected ? { score: 0, kw: 0, intent: 0, time: 0, contact: 0 } : sc;
        upd.run(sc.rejected ? Math.min(40, l.score) : sc2.score, sc2.kw, sc2.intent, sc2.time, sc2.contact, sc.confidence || l.confidence, l.id);
        n++;
      }
      json(res, 200, { ok: true, rescored: n });
      return;
    }

    // ---------- 行业预设库 ----------
    if (p === '/api/industries' && req.method === 'GET') {
      const kws = db.prepare('SELECT * FROM keywords').all();
      const counts = {};
      for (const r of db.prepare('SELECT industry, COUNT(*) c FROM leads GROUP BY industry').all()) counts[r.industry] = r.c;
      const presetNames = new Set(INDUSTRY_PRESETS.map(x => x.name));
      const list = INDUSTRY_PRESETS.map(p => {
        const k = kws.find(x => x.industry === p.name);
        return Object.assign({}, p, { enabled: !!(k && k.enabled), hasKw: !!k, leadCount: counts[p.name] || 0, preset: true });
      });
      for (const k of kws) {
        if (presetNames.has(k.industry)) continue;
        list.push({ icon: (k.industry || '自').slice(0, 1), name: k.industry, include_kw: k.include_kw, exclude_kw: k.exclude_kw || '', enabled: !!k.enabled, hasKw: true, leadCount: counts[k.industry] || 0, preset: false });
      }
      json(res, 200, { ok: true, industries: list, packs: INDUSTRY_PACKS });
      return;
    }
    if (p === '/api/industries/apply' && req.method === 'POST') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const names = Array.isArray(b.names) ? b.names : [b.name];
      let applied = 0;
      for (const raw of names.slice(0, 25)) {
        const pset = INDUSTRY_PRESETS.find(x => x.name === cleanText(raw, 30));
        if (!pset) continue;
        const exist = db.prepare('SELECT id FROM keywords WHERE industry=?').get(pset.name);
        if (exist) db.prepare('UPDATE keywords SET enabled=1 WHERE id=?').run(exist.id);
        else db.prepare('INSERT INTO keywords(industry,include_kw,exclude_kw,enabled) VALUES(?,?,?,1)').run(pset.name, pset.include_kw, pset.exclude_kw);
        applied++;
      }
      if (!applied) { json(res, 400, { ok: false, error: '没有匹配的行业预设' }); return; }
      json(res, 200, { ok: true, applied });
      return;
    }
    if (p === '/api/industries/disable' && req.method === 'POST') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const name = cleanText(b.name, 30);
      if (!name) { json(res, 400, { ok: false, error: '缺少行业名称' }); return; }
      db.prepare('UPDATE keywords SET enabled=0 WHERE industry=?').run(name);
      json(res, 200, { ok: true });
      return;
    }

    // ---------- 凭证安全：状态 / 一键清除 / 收紧权限 ----------
    if (p === '/api/platforms/auth' && req.method === 'GET') {
      json(res, 200, { ok: true, local: true, ...collector.authStatus() });
      return;
    }
    if (p === '/api/platforms/auth/clear' && req.method === 'POST') {
      const rl = rateLimit('authclear:' + ip, 6, 10 * 60 * 1000);
      if (!rl.ok) { json(res, 429, { ok: false, error: '操作过于频繁，请稍后再试' }, { 'Retry-After': String(rl.retryAfter) }); return; }
      let b;
      try { b = await body(req, 4 * 1024); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const platform = b && b.platform ? String(b.platform) : '';
      const removed = collector.clearAuth(platform);
      json(res, 200, { ok: true, removed, status: collector.authStatus() });
      return;
    }
    if (p === '/api/platforms/auth/lock' && req.method === 'POST') {
      const r = collector.lockAuth();
      json(res, 200, { ok: true, ...r });
      return;
    }

    // ---------- 地区选项 ----------
    if (p === '/api/regions' && req.method === 'GET') {
      json(res, 200, { ok: true, options: REGION_OPTIONS, regions: REGIONS });
      return;
    }

    // ---------- 平台接入 ----------
    if (p === '/api/platforms' && req.method === 'GET') {
      json(res, 200, {
        ok: true,
        cliReady: collector.cliReady(),
        platforms: ALLOWED_PLATFORMS.map(name => {
          const meta = PLATFORM_DESC[name] || {};
          const searchable = collector.SEARCH_OK.has(name);
          const logged = collector.isLoggedIn(name);
          return {
            name, code: meta.code || '', char: meta.char || name.slice(0, 1), desc: meta.desc || '',
            method: searchable ? (meta.method || '关键词搜索') : (meta.method || '演示数据'),
            searchable, logged,
            state: !searchable ? 'demo' : (logged ? 'real' : 'demo'),
            loginCmd: searchable ? `./login.sh ${meta.code || ''}` : '',
          };
        }),
      });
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

    // ---------- 自动化设置（定时任务 + 过滤规则） ----------
    if (p === '/api/settings' && req.method === 'GET') {
      json(res, 200, { ok: true, autoScan: readAutoScan(), rules: readRules(), lastAutoScanDate: getSetting('autoScanLastDate', null), platforms: ALLOWED_PLATFORMS });
      return;
    }
    if (p === '/api/settings' && req.method === 'PUT') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      let rulesOut = null;
      if (b.rules !== undefined) {
        if (!b.rules || typeof b.rules !== 'object') { json(res, 400, { ok: false, error: 'rules 配置格式错误' }); return; }
        const r = { excludeAds: b.rules.excludeAds !== false };
        setSetting('rules', r);
        rulesOut = r;
      }
      let cfgOut = null;
      if (b.autoScan !== undefined) {
        const a = b.autoScan;
        if (!a || typeof a !== 'object') { json(res, 400, { ok: false, error: '缺少 autoScan 配置' }); return; }
        const cur = readAutoScan();
        let times = cur.times;
        if (a.times !== undefined || a.time !== undefined) {
          const raw = a.times !== undefined ? a.times : [a.time];
          if (!Array.isArray(raw) || !raw.length || raw.length > 4) { json(res, 400, { ok: false, error: '时间格式应为 HH:MM，最多 4 个时段' }); return; }
          for (const t of raw) {
            if (!TIME_RE.test(String(t))) { json(res, 400, { ok: false, error: '时间格式应为 HH:MM' }); return; }
          }
          times = cleanTimes(raw);
          if (!times.length) { json(res, 400, { ok: false, error: '时间格式应为 HH:MM' }); return; }
        }
        const platforms = (Array.isArray(a.platforms) ? a.platforms : []).filter(x => ALLOWED_PLATFORMS.includes(x));
        if (a.enabled && !platforms.length) { json(res, 400, { ok: false, error: '开启自动任务需至少选择一个平台' }); return; }
        let maxItems = cur.maxItems;
        if (a.maxItems !== undefined) {
          const mi = Number(a.maxItems);
          if (!Number.isFinite(mi) || mi < 1 || mi > 100) { json(res, 400, { ok: false, error: '单平台采集条数需在 1-100 之间' }); return; }
          maxItems = Math.round(mi);
        }
        cfgOut = {
          enabled: !!a.enabled,
          time: times[0],
          times,
          maxItems,
          platforms: platforms.length ? platforms : DEFAULT_AUTO.platforms,
          keyword: cleanText(a.keyword, 100),
          region: cleanText(a.region, 30),
        };
        setSetting('autoScan', cfgOut);
      }
      if (!cfgOut && !rulesOut) { json(res, 400, { ok: false, error: '缺少 autoScan 或 rules 配置' }); return; }
      json(res, 200, { ok: true, autoScan: cfgOut || readAutoScan(), rules: rulesOut || readRules() });
      return;
    }

    // ---------- 留资表单配置与提交记录 ----------
    if (p === '/api/form' && req.method === 'GET') {
      const form = readForm();
      const total = db.prepare("SELECT COUNT(*) c FROM leads WHERE platform='留资表单'").get().c;
      const submissions = db.prepare("SELECT id,author,contact,industry,content,score,status,channel,message,collected_at FROM leads WHERE platform='留资表单' ORDER BY id DESC LIMIT 20").all();
      json(res, 200, { ok: true, form, total, submissions, publicPath: '/f' });
      return;
    }
    if (p === '/api/form' && req.method === 'PUT') {
      let b;
      try { b = await body(req); } catch (e) { json(res, e.status || 400, { ok: false, error: e.message }); return; }
      const cur = readForm();
      const title = b.title !== undefined ? cleanText(b.title, 40) : cur.title;
      const subtitle = b.subtitle !== undefined ? cleanText(b.subtitle, 80) : cur.subtitle;
      let industries = cur.industries;
      if (b.industries !== undefined) {
        const arr = Array.isArray(b.industries) ? b.industries : String(b.industries || '').split(/[,，\n]/);
        const cleaned = [];
        for (const x of arr) {
          const s = cleanText(x, 20);
          if (s && !cleaned.includes(s)) cleaned.push(s);
        }
        if (!cleaned.length || cleaned.length > 12) { json(res, 400, { ok: false, error: '行业选项需为 1-12 个' }); return; }
        industries = cleaned;
      }
      if (!title || !subtitle) { json(res, 400, { ok: false, error: '标题和说明不能为空' }); return; }
      const form = { title, subtitle, industries, enabled: b.enabled !== undefined ? !!b.enabled : cur.enabled };
      setSetting('leadForm', form);
      json(res, 200, { ok: true, form });
      return;
    }

    // ---------- 统计 ----------
    if (p === '/api/stats' && req.method === 'GET') {
      const total = db.prepare('SELECT COUNT(*) c FROM leads').get().c;
      const high = db.prepare('SELECT COUNT(*) c FROM leads WHERE score>=80').get().c;
      const touched = db.prepare("SELECT COUNT(*) c FROM leads WHERE status IN ('已触达','已回复','已成交')").get().c;
      const replied = db.prepare("SELECT COUNT(*) c FROM leads WHERE status IN ('已回复','已成交')").get().c;
      const won = db.prepare("SELECT COUNT(*) c FROM leads WHERE status='已成交'").get().c;
      const discarded = db.prepare("SELECT COUNT(*) c FROM leads WHERE status='已放弃'").get().c;
      const byPlatform = db.prepare('SELECT platform, COUNT(*) c FROM leads GROUP BY platform ORDER BY c DESC').all();
      const byIndustry = db.prepare('SELECT industry, COUNT(*) c FROM leads GROUP BY industry ORDER BY c DESC LIMIT 8').all();
      const byRegion = db.prepare("SELECT region, COUNT(*) c FROM leads WHERE region<>'' GROUP BY region ORDER BY c DESC LIMIT 12").all();
      // 近 7 天趋势：发现 = 当日采集入库，触达 = 当日首次推进
      const trend = [];
      const now = new Date();
      for (let i = 6; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const day = ymd(d);
        const found = db.prepare('SELECT COUNT(*) c FROM leads WHERE date(collected_at)=?').get(day).c;
        const tch = db.prepare('SELECT COUNT(*) c FROM leads WHERE date(touched_at)=?').get(day).c;
        trend.push({ d: day.slice(5), found, touched: tch });
      }
      const agg = db.prepare('SELECT COALESCE(SUM(scanned),0) s, COALESCE(SUM(matched),0) m, COALESCE(SUM(added),0) a, COUNT(*) r FROM runs').get();
      const funnel = { scanned: agg.s, matched: agg.m, added: total, touched, replied, won };
      const top = db.prepare('SELECT id,platform,author,content,industry,score,status,channel FROM leads ORDER BY score DESC, collected_at DESC LIMIT 5').all();
      json(res, 200, { ok: true, total, high, touched, replied, won, discarded, byPlatform, byIndustry, byRegion, trend, funnel, top });
      return;
    }

    // ---------- 运行日志 ----------
    if (p === '/api/runs' && req.method === 'GET') {
      json(res, 200, { ok: true, runs: db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 50').all() });
      return;
    }
    if (p === '/api/runs/export' && req.method === 'GET') {
      const rows = db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 1000').all();
      const cols = ['id', 'started_at', 'platforms', 'scanned', 'matched', 'added', 'status', 'note'];
      const csv = '\uFEFF' + cols.join(',') + '\r\n' + rows.map(r => cols.map(c => csvCell(r[c])).join(',')).join('\r\n');
      res.writeHead(200, Object.assign({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="runs.csv"',
        'Cache-Control': 'no-store',
      }, SEC_HEADERS));
      res.end(csv);
      return;
    }

    // ---------- 导出线索（CSV / JSON / XLSX，支持筛选） ----------
    function exportRows(q) {
      let sql = 'SELECT * FROM leads WHERE 1=1';
      const args = [];
      const industry = cleanText(q.get('industry'), 30);
      const platform = cleanText(q.get('platform'), 20);
      const region = cleanText(q.get('region'), 30);
      const status = q.get('status');
      const channel = q.get('channel');
      if (industry) { sql += ' AND industry=?'; args.push(industry); }
      if (platform) { sql += ' AND platform=?'; args.push(platform); }
      if (region) { sql += ' AND region=?'; args.push(region); }
      if (status) {
        if (!STATUSES.includes(status)) return { error: '无效状态' };
        sql += ' AND status=?'; args.push(status);
      }
      if (channel) {
        if (!CHANNELS.includes(channel)) return { error: '无效通道' };
        sql += ' AND channel=?'; args.push(channel);
      }
      if (q.get('minScore')) {
        const ms = Number(q.get('minScore'));
        if (Number.isFinite(ms)) { sql += ' AND score>=?'; args.push(ms); }
      }
      if (q.get('days')) {
        const days = Number(q.get('days'));
        if (Number.isFinite(days) && days >= 1 && days <= 365) {
          sql += " AND collected_at >= datetime('now','localtime',?)"; args.push('-' + Math.round(days) + ' days');
        }
      }
      sql += ' ORDER BY score DESC, collected_at DESC LIMIT 5000';
      return { rows: db.prepare(sql).all(...args) };
    }
    if (p === '/api/export/preview' && req.method === 'GET') {
      const r = exportRows(url.searchParams);
      if (r.error) { json(res, 400, { ok: false, error: r.error }); return; }
      const inds = db.prepare('SELECT DISTINCT industry FROM leads ORDER BY industry').all().map(x => x.industry);
      const plats = db.prepare('SELECT DISTINCT platform FROM leads ORDER BY platform').all().map(x => x.platform);
      const regs = db.prepare("SELECT DISTINCT region FROM leads WHERE region<>'' ORDER BY region").all().map(x => x.region);
      json(res, 200, { ok: true, count: r.rows.length, industries: inds, platforms: plats, regions: regs });
      return;
    }
    if (p === '/api/export' && req.method === 'GET') {
      const q = url.searchParams;
      const format = ['json', 'xlsx'].includes(q.get('format')) ? q.get('format') : 'csv';
      const r = exportRows(q);
      if (r.error) { json(res, 400, { ok: false, error: r.error }); return; }
      const rows = r.rows;
      const stamp = ymd(new Date());
      if (format === 'json') {
        const body = JSON.stringify({ exported_at: nowLocal(), total: rows.length, leads: rows }, null, 2);
        res.writeHead(200, Object.assign({
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="leads-${stamp}.json"`,
          'Cache-Control': 'no-store',
        }, SEC_HEADERS));
        res.end(body);
        return;
      }
      const cols = ['platform', 'author', 'contact', 'content', 'industry', 'region', 'keywords', 'score', 'score_kw', 'score_intent', 'score_time', 'score_contact', 'confidence', 'channel', 'status', 'message', 'source_url', 'collected_at', 'published_at', 'touched_at'];
      if (format === 'xlsx') {
        const headers = ['平台', '作者', '联系方式', '需求内容', '行业', '地区', '命中关键词', '意向分', '关键词分', '需求分', '时效分', '联系方式分', '置信度', '触达通道', '状态', '话术', '来源链接', '采集时间', '发布时间', '首次触达时间'];
        const data = rows.map(row => cols.map(c => {
          const v = row[c];
          if (['score', 'score_kw', 'score_intent', 'score_time', 'score_contact', 'confidence'].includes(c)) return Number(v) || 0;
          return v == null ? '' : String(v);
        }));
        const buf = buildXlsx(headers, data, '线索');
        res.writeHead(200, Object.assign({
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="leads-${stamp}.xlsx"`,
          'Cache-Control': 'no-store',
        }, SEC_HEADERS));
        res.end(buf);
        return;
      }
      const headers = ['平台', '作者', '联系方式', '需求内容', '行业', '地区', '命中关键词', '意向分', '关键词分', '需求分', '时效分', '联系方式分', '置信度', '触达通道', '状态', '话术', '来源链接', '采集时间', '发布时间', '首次触达时间'];
      const csv = '\uFEFF' + headers.join(',') + '\r\n' + rows.map(row => cols.map(c => csvCell(row[c])).join(',')).join('\r\n');
      res.writeHead(200, Object.assign({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="leads-${stamp}.csv"`,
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
        rules: readRules(),
        weights: readWeights(),
        formEnabled: readForm().enabled,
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
  // 安全加固：启动时自动收紧已有凭证文件权限（目录 700 / 文件 600）
  const locked = collector.lockAuth();
  if (locked.files) console.log(`凭证安全：已收紧 ${locked.files} 个登录态文件权限`);
  checkAutoScan();
});
