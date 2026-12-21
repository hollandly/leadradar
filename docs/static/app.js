/* 线索雷达 LeadRadar v2.0 前端逻辑（无内联脚本，事件委托，动态内容全部转义） */
'use strict';

const $ = id => document.getElementById(id);
const TIT = {
  ov: '数据总览', leads: '线索池', pipe: '跟进看板', scan: '扫描任务', dm: '触达中心',
  ind: '行业与关键词', plat: '平台接入', model: '意向模型', rule: '自动化规则',
  form: '留资表单', exp: '导出线索', logs: '运行日志', tech: '开源技术栈',
};
const API_BASE = (((document.querySelector('meta[name="lr-api"]') || {}).content) || '').replace(/\/+$/, '');
let TOKEN = '';
try { TOKEN = localStorage.getItem('lr_token') || ''; } catch { /* 隐私模式 */ }
/* GitHub Pages 静态版：后端不可达时切到 offline.js（快照数据 + 本机浏览器存储） */
let OFFLINE = false;
const OFF = (window.LR_OFFLINE && window.LR_SNAPSHOT) ? window.LR_OFFLINE : null;
function enterOffline() {
  if (!OFF) return;
  OFFLINE = true;
  boot();
}
function setToken(t) {
  TOKEN = t || '';
  try { if (TOKEN) localStorage.setItem('lr_token', TOKEN); else localStorage.removeItem('lr_token'); } catch { /* ignore */ }
}
function authHeaders() { return TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}; }

let META = {}, KW = [], INDU = [], PACKS = [], REGIONS = [], LEAD_CACHE = [], ALL_LEADS = [];
let WEIGHTS = { kw: 35, intent: 30, time: 20, contact: 15 };
let RULES = { excludeAds: true };
let FORM = { title: '', subtitle: '', industries: [], enabled: true };
let DM_TAB = 'review', editingId = null, booted = false, FORM_BASE = '';
const TABS = ['review', 'todo', 'sent', 'replied', 'won', 'discarded'];
const PIPE_COLS = [['待触达', '#d97706'], ['已触达', '#4f46e5'], ['已回复', '#059669'], ['已成交', '#0d9488']];
const NEXT_STATUS = { '待触达': '已触达', '已触达': '已回复', '已回复': '已成交' };
const PLAT_COLORS = { '抖音': '#111827', '小红书': '#e11d48', '快手': '#c2410c', 'B站': '#0284c7', '知乎': '#2563eb', '微博': '#ea580c', 'TikTok': '#0f172a', 'X': '#334155', '留资表单': '#0891b2' };

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(m) {
  const t = $('toast');
  t.textContent = m;
  t.classList.add('on');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('on'), 2600);
}
function num(n) { return Number(n) || 0; }
function statusCls(s) {
  return s === '待触达' ? 'w' : s === '已触达' ? 'd' : s === '已回复' ? 'r' : s === '已成交' ? 'g' : 'x';
}

async function api(p, opt) {
  const o = Object.assign({ credentials: 'same-origin' }, opt || {});
  if (OFFLINE) return OFF.handle(p, o);
  o.headers = Object.assign({ 'Content-Type': 'application/json' }, authHeaders(), o.headers || {});
  let r;
  try {
    r = await fetch(API_BASE + p, o);
  } catch (e) {
    if (OFF) { enterOffline(); return OFF.handle(p, o); }
    throw e;
  }
  if (r.status === 401) {
    setToken('');
    showLogin();
    const e = new Error('登录已失效，请重新输入密钥');
    e.status = 401;
    throw e;
  }
  const ct = r.headers.get('content-type') || '';
  // 后端不可达（Pages 上同源 /api 返回 404 HTML、隧道断开返回 5xx/HTML）→ 自动切换静态版
  if (OFF && !ct.includes('json') && (r.status === 404 || r.status >= 500)) {
    enterOffline();
    return OFF.handle(p, o);
  }
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) {
    const e = new Error((data && data.error) || ('请求失败 ' + r.status));
    e.status = r.status;
    throw e;
  }
  return data;
}

/* ===== 登录 ===== */
function showLogin() {
  $('authLayer').hidden = false;
  $('app').hidden = true;
  setTimeout(() => { try { $('keyInput').focus(); } catch { /* ignore */ } }, 50);
}
function hideLogin() { $('authLayer').hidden = true; $('app').hidden = false; }

async function submitLogin(ev) {
  ev.preventDefault();
  const key = $('keyInput').value.trim();
  if (!key) return;
  const btn = $('loginBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span> 验证中…';
  $('loginErr').textContent = '';
  try {
    const r = await fetch(API_BASE + '/api/auth/login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('loginErr').textContent = d.error || '登录失败，请稍后再试'; return; }
    if (d.token) setToken(d.token);
    $('keyInput').value = '';
    hideLogin();
    boot();
  } catch {
    $('loginErr').textContent = '网络异常，请检查网络后重试';
  } finally {
    btn.disabled = false;
    btn.textContent = '进入工作台';
  }
}
async function logout() {
  if (OFFLINE) { toast('GitHub 静态版无需登录，刷新页面可重置本机演示数据'); return; }
  try { await fetch(API_BASE + '/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: authHeaders() }); } catch { /* ignore */ }
  setToken('');
  location.reload();
}

/* ===== 下载 ===== */
async function download(path, fallbackName) {
  let blob, name = fallbackName;
  if (OFFLINE) {
    const f = OFF.download(path);
    blob = f.blob;
    name = f.filename || fallbackName;
  } else {
    const r = await fetch(API_BASE + path, { headers: authHeaders() });
    if (r.status === 401) { setToken(''); showLogin(); return false; }
    if (!r.ok) { toast('导出失败，请稍后重试'); return false; }
    blob = await r.blob();
  }
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
  return true;
}
async function exportNow(fmt) {
  let f = ['csv', 'json', 'xlsx'].includes(fmt) ? fmt : 'csv';
  if (OFFLINE && f === 'xlsx') { f = 'csv'; toast('静态版暂不支持 XLSX，已改为 CSV 下载'); }
  const qs = currentView() === 'exp' ? expQuery() : '';
  const stamp = new Date().toISOString().slice(0, 10);
  try {
    if (await download('/api/export?format=' + f + (qs ? '&' + qs : ''), 'leads-' + stamp + '.' + f)) toast('已开始下载 ' + f.toUpperCase());
  } catch { toast('导出失败，请检查网络'); }
}
async function runsExport() {
  try {
    if (await download('/api/runs/export', 'runs.csv')) toast('已开始下载运行日志 CSV');
  } catch { toast('导出失败，请检查网络'); }
}

/* ===== 导航 ===== */
function currentView() {
  const on = document.querySelector('.view.on');
  return on ? on.id.replace(/^v-/, '') : 'ov';
}
function closeDrawer() {
  $('side').classList.remove('open');
  $('backdrop').classList.remove('on');
}
function go(v) {
  if (!TIT[v]) return;
  document.querySelectorAll('.view').forEach(x => x.classList.remove('on'));
  const sec = $('v-' + v);
  if (sec) sec.classList.add('on');
  document.querySelectorAll('.ni').forEach(n => n.classList.toggle('on', n.dataset.v === v));
  $('pt').textContent = TIT[v];
  closeDrawer();
  window.scrollTo({ top: 0 });
  const loaders = {
    ov: loadStats, leads: loadLeads, pipe: loadPipe, scan: loadStatus, dm: loadDM,
    ind: loadInd, plat: loadPlat, model: loadModel, rule: loadRule,
    form: loadForm, exp: loadExp, logs: loadRuns,
  };
  if (loaders[v]) { try { Promise.resolve(loaders[v]()).catch(e => { if (e.status !== 401) toast(e.message); }); } catch { /* ignore */ } }
}
async function refreshAll() {
  await loadStatus();
  const v = currentView();
  if (v === 'ov') await loadStats();
  else if (v === 'leads') await loadLeads();
  else if (v === 'pipe') await loadPipe();
  else if (v === 'dm') await loadDM();
  else if (v === 'ind') await loadInd();
  else if (v === 'plat') await loadPlat();
  else if (v === 'model') await loadModel();
  else if (v === 'rule') await loadRule();
  else if (v === 'form') await loadForm();
  else if (v === 'exp') await loadExp();
  else if (v === 'logs') await loadRuns();
  toast('数据已刷新');
}

/* ===== 状态与公共 ===== */
async function loadStatus() {
  const s = await api('/api/status');
  META = s;
  if (OFFLINE || s.offline) {
    $('sfStatus').textContent = '静态快照';
    $('sfMode').textContent = 'GitHub Pages 静态版 · 数据存本机浏览器';
    $('livePill').textContent = '● 静态版 v' + (s.version || '2.0');
    $('loginState').innerHTML = '<span class="chk static">快照 ' + esc(s.snapshotAt || (OFF && OFF.snapshotAt && OFF.snapshotAt()) || '—') + '</span>';
    $('scanHint').innerHTML = '当前是 GitHub Pages 静态版：数据来自快照，改动只保存在本机浏览器；实时采集需在本机运行 <code>node server.js</code>。';
    const au = s.autoScan || {};
    $('autoSummary').textContent = au.enabled
      ? '已保存配置：每天 ' + ((au.times && au.times.length ? au.times : [au.time || '09:00']).join('、')) + ' 扫描「' + ((au.platforms || []).join('、')) + '」（静态版不会自动执行）'
      : '静态版不会自动执行定时扫描：到点巡检需本机后端在线。';
    return;
  }
  const live = (s.loggedIn || []).filter(x => x.logged).map(x => x.platform);
  $('sfStatus').textContent = '服务在线';
  $('sfMode').textContent = '采集引擎：' + (s.cliReady ? '已就绪' : '未构建') + ' · ' + (live.length ? '已登录 ' + live.join('/') : '演示模式');
  $('livePill').textContent = '● 在线 v' + s.version;
  $('loginState').innerHTML = (s.loggedIn || []).map(x =>
    '<span class="chk static' + (x.logged ? ' on' : '') + '">' + esc(x.platform) + (x.logged ? ' ✓ 已登录' : (x.searchable ? ' 未登录' : ' · 无搜索')) + '</span>').join('');
  if (!s.cliReady) $('scanHint').textContent = '采集引擎未就绪，当前使用演示数据跑通闭环。';
  else if (!live.length) $('scanHint').innerHTML = '未检测到扫码登录态，当前为演示模式。要真实采集：在服务器终端运行 <code>./login.sh xhs</code> 或 <code>./login.sh douyin</code> 扫码，完成后刷新本页。';
  else $('scanHint').textContent = '已检测到登录态（' + live.join('、') + '），这些平台走真实采集；未登录平台用演示数据。';
  const a = s.autoScan || {};
  const times = (a.times && a.times.length ? a.times : [a.time || '09:00']).join('、');
  const regionText = a.region && a.region !== '全国' ? ' · 地区 <b>' + esc(a.region) + '</b>' : '';
  $('autoSummary').innerHTML = a.enabled
    ? '已开启：每天 <b>' + esc(times) + '</b> 扫描「' + esc((a.platforms || []).join('、')) + '」，每平台 <b>' + num(a.maxItems) + '</b> 条' + regionText + (s.lastAutoScanDate ? ' · 最近自动执行 ' + esc(s.lastAutoScanDate) : '')
    : '未开启自动任务：开启后到点自动扫描并入库，无需手动点扫描。';
}

async function fillSelects() {
  if (!INDU.length) {
    try { const d = await api('/api/industries'); INDU = d.industries || []; PACKS = d.packs || []; } catch { /* ignore */ }
  }
  if (!REGIONS.length) {
    try { const d = await api('/api/regions'); REGIONS = d.options || []; } catch { /* ignore */ }
  }
  const ps = (META.platforms || []).slice();
  if (!ps.includes('留资表单')) ps.push('留资表单');
  $('fp').innerHTML = '<option value="">全部平台</option>' + ps.map(p => '<option>' + esc(p) + '</option>').join('');
  $('fi').innerHTML = '<option value="">全部行业</option>' + INDU.map(x => '<option>' + esc(x.name) + '</option>').join('');
  const ropts = '<option value="">不限地区</option>' + REGIONS.map(r => '<option>' + esc(r) + '</option>').join('');
  if ($('scanRegion')) $('scanRegion').innerHTML = ropts;
  if ($('autoRegion')) $('autoRegion').innerHTML = ropts;
  if ($('fr')) $('fr').innerHTML = '<option value="">全部地区</option>' + REGIONS.map(r => '<option>' + esc(r) + '</option>').join('');
  renderChecks($('platChecks'), ['抖音', '小红书']);
}
function renderChecks(el, selected) {
  if (!el) return;
  const ps = (META && META.platforms) || [];
  const sel = new Set(selected || []);
  el.innerHTML = ps.map(p =>
    '<label class="chk' + (sel.has(p) ? ' on' : '') + '"><input type="checkbox" value="' + esc(p) + '"' + (sel.has(p) ? ' checked' : '') + '><span>' + esc(p) + '</span></label>').join('');
}
function checkedValues(id) {
  return [...$(id).querySelectorAll('input[type=checkbox]')].filter(x => x.checked).map(x => x.value);
}
function bars(list, key, grad) {
  if (!list.length) return '<div class="empty">暂无数据</div>';
  const max = Math.max(1, ...list.map(x => num(x.c)));
  return list.map(x =>
    '<div style="display:flex;align-items:center;gap:10px;margin:9px 0;font-size:12px">' +
      '<span style="width:68px;color:var(--muted);flex:0 0 68px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(x[key]) + '</span>' +
      '<div style="flex:1;height:8px;background:#f1f5f9;border-radius:5px;overflow:hidden"><div style="height:100%;width:' + (num(x.c) / max * 100) + '%;background:linear-gradient(90deg,' + grad + ');border-radius:5px"></div></div>' +
      '<b style="width:28px;text-align:right">' + num(x.c) + '</b>' +
    '</div>').join('');
}
function hl(t, kws) {
  let s = esc(t);
  String(kws || '').split(',').filter(Boolean).forEach(k => {
    const ek = esc(k);
    if (ek) s = s.split(ek).join('<mark>' + ek + '</mark>');
  });
  return s;
}

/* ===== 数据总览 ===== */
async function loadStats() {
  const s = await api('/api/stats');
  const total = num(s.total), high = num(s.high), touched = num(s.touched), replied = num(s.replied), won = num(s.won);
  $('kTotal').textContent = total;
  $('kHigh').textContent = high;
  $('kTouched').textContent = touched;
  $('kReplied').textContent = replied;
  const trend = s.trend || [];
  const today = trend.length ? trend[trend.length - 1].found : 0;
  $('kTotalDt').textContent = '今日新增 ' + today + ' 条 · 去重后';
  $('kHighDt').textContent = '占比 ' + (total ? (high / total * 100).toFixed(1) : '0.0') + '% · 优先跟进';
  $('kTouchedDt').textContent = '已成交 ' + won + ' 条';
  $('kRepliedDt').textContent = '回复率 ' + (touched ? (replied / touched * 100).toFixed(1) : '0.0') + '%';
  $('ovSub').textContent = '今日新增 ' + today + ' 条线索 · 累计 ' + total + ' 条 · 高意向 ' + high + ' 条';

  // 趋势
  const maxT = Math.max(1, ...trend.map(x => Math.max(x.found, x.touched)));
  $('trend').innerHTML = trend.length ? '<div class="trend">' + trend.map(x =>
    '<div class="tcol"><div class="tval">' + (x.found || '') + '</div><div class="tbars">' +
      '<span class="tbar a" style="height:' + Math.max(2, x.found / maxT * 100) + '%" title="发现 ' + x.found + '"></span>' +
      '<span class="tbar b" style="height:' + Math.max(2, x.touched / maxT * 100) + '%" title="触达 ' + x.touched + '"></span>' +
    '</div><div class="tlab">' + esc(x.d) + '</div></div>').join('') + '</div>' +
    '<div class="tlg"><span><i style="background:#4f46e5"></i>发现线索</span><span><i style="background:#bae6fd"></i>当日触达</span></div>'
    : '<div class="empty">暂无趋势数据</div>';

  // 漏斗
  const f = s.funnel || {};
  const stages = [
    ['扫描内容', num(f.scanned), '#6366f1'],
    ['初筛命中', num(f.matched), '#7c3aed'],
    ['去重入库', num(f.added), '#0891b2'],
    ['已触达', num(f.touched), '#059669'],
    ['有效回复', num(f.replied), '#d97706'],
    ['已成交', num(f.won), '#0d9488'],
  ];
  const maxF = Math.max(1, ...stages.map(x => x[1]));
  $('funnel').innerHTML = stages.map((st, i) =>
    (i ? '<div class="fnarrow">↓</div>' : '') +
    '<div class="fnrow"><span class="fnl">' + esc(st[0]) + '</span>' +
      '<div class="fnbar" style="width:' + Math.max(16, st[1] / maxF * 100) + '%;background:' + st[2] + '"><span>' + esc(st[0]) + '</span><b>' + st[1] + '</b></div></div>').join('') +
    (num(f.scanned) ? '' : '<div class="hint" style="margin-top:8px">尚无扫描记录，去「扫描任务」跑一轮后这里会出现漏斗</div>');

  // 最新高意向
  const top = s.top || [];
  $('topBody').innerHTML = top.length ? top.map(l =>
    '<div class="toprow" data-act="detail" data-id="' + num(l.id) + '" style="cursor:pointer" title="点击查看评分详情">' +
      '<span class="pf" style="background:' + (PLAT_COLORS[l.platform] || '#4f46e5') + '14;color:' + (PLAT_COLORS[l.platform] || '#4f46e5') + '">' + esc(l.platform) + '</span>' +
      '<span class="tx">' + esc(l.content) + '</span>' +
      '<span class="tag i">' + esc(l.industry) + '</span>' +
      '<span class="sc">' + num(l.score) + '</span></div>').join('')
    : '<div class="empty">暂无线索，先去「扫描任务」跑一轮</div>';

  $('byPlat').innerHTML = bars(s.byPlatform || [], 'platform', '#6366f1,#8b5cf6');
  $('byInd').innerHTML = bars(s.byIndustry || [], 'industry', '#0891b2,#4f46e5');
  if ($('byRegion')) $('byRegion').innerHTML = (s.byRegion || []).length
    ? '<div class="ct" style="font-size:12px;margin-bottom:8px">地区分布</div>' + bars(s.byRegion, 'region', '#d97706,#f59e0b')
    : '<div class="hint">暂无地区数据：扫描时选择地区后会自动识别并统计</div>';
}

/* ===== 线索池 ===== */
async function loadLeads() {
  const q = new URLSearchParams();
  if ($('fq') && $('fq').value.trim()) q.set('q', $('fq').value.trim());
  if ($('fp') && $('fp').value) q.set('platform', $('fp').value);
  if ($('fi') && $('fi').value) q.set('industry', $('fi').value);
  if ($('fr') && $('fr').value) q.set('region', $('fr').value);
  if ($('fs') && $('fs').value) q.set('minScore', $('fs').value);
  const d = await api('/api/leads?' + q.toString());
  LEAD_CACHE = d.leads || [];
  $('leadCnt').textContent = '共 ' + num(d.total) + ' 条';
  if (!LEAD_CACHE.length) {
    $('leadList').innerHTML = '<div class="card empty">暂无线索，先去「扫描任务」跑一轮</div>';
    return;
  }
  $('leadList').innerHTML = LEAD_CACHE.map(l => {
    const cls = l.score >= 80 ? 'a' : l.score >= 60 ? 'b' : 'c';
    const st = statusCls(l.status);
    const color = PLAT_COLORS[l.platform] || '#4f46e5';
    let acts = '<button class="btn sm" data-act="detail" data-id="' + num(l.id) + '" type="button">详情/评分</button>';
    if (l.status === '待触达') {
      acts += '<button class="btn sm pri" data-act="draft" data-id="' + num(l.id) + '" type="button">✦ 生成话术</button>' +
              '<button class="btn sm" data-act="mark" data-id="' + num(l.id) + '" data-status="已触达" type="button">标记已触达</button>';
    } else if (l.status === '已触达') {
      acts += '<button class="btn sm" data-act="mark" data-id="' + num(l.id) + '" data-status="已回复" type="button">标记已回复</button>';
    } else if (l.status === '已回复') {
      acts += '<button class="btn sm" data-act="mark" data-id="' + num(l.id) + '" data-status="已成交" type="button">标记成交</button>';
    } else if (l.status === '已放弃') {
      acts += '<button class="btn sm" data-act="mark" data-id="' + num(l.id) + '" data-status="待触达" type="button">恢复待触达</button>';
    }
    return '<div class="lead">' +
      '<div class="ltop"><span class="pf" style="background:' + color + '14;color:' + color + '">' + esc(l.platform) + '</span>' +
        '<span class="au">' + esc(l.author || '匿名') + '</span>' +
        (l.message ? '<span class="tag">已有话术</span>' : '') +
        '<span class="tm">' + esc(l.collected_at) + '</span></div>' +
      '<div class="ltext">' + hl(l.content, l.keywords) + '</div>' +
      '<div class="lmeta"><span class="tag i">' + esc(l.industry) + '</span>' +
        (l.region ? '<span class="tag g">📍 ' + esc(l.region) + '</span>' : '') +
        (l.keywords ? '<span class="tag">' + esc(l.keywords) + '</span>' : '') +
        (l.contact ? '<span class="tag">' + esc(l.contact) + '</span>' : '') +
        '<span class="stat ' + st + '">' + esc(l.status) + '</span>' +
        '<div style="margin-left:auto;display:flex;align-items:center;gap:8px"><span style="font-size:10px;color:var(--faint)">' + num(l.score) + '分</span><div class="score ' + cls + '">' + num(l.score) + '</div></div></div>' +
      '<div class="lact">' + acts + '</div></div>';
  }).join('');
}

function detailHtml(l) {
  const w = WEIGHTS;
  const dims = [['关键词匹配', l.score_kw, w.kw, '#6366f1'], ['需求明确', l.score_intent, w.intent, '#8b5cf6'], ['时效新鲜', l.score_time, w.time, '#0891b2'], ['联系方式', l.score_contact, w.contact, '#059669']];
  const color = PLAT_COLORS[l.platform] || '#4f46e5';
  const url = /^https?:\/\//i.test(l.source_url || '') ? l.source_url : '';
  return '<div class="ltop"><span class="pf" style="background:' + color + '14;color:' + color + '">' + esc(l.platform) + '</span>' +
      '<span class="au">' + esc(l.author || '匿名') + '</span><span class="tag i">' + esc(l.industry) + '</span>' +
      '<span class="tm">' + esc(l.collected_at) + '</span></div>' +
    '<div class="ltext" style="margin:10px 0">' + esc(l.content) + '</div>' +
    '<div class="lmeta" style="margin-bottom:14px">' +
      '<span class="tag i">' + esc(l.industry) + '</span>' +
      (l.region ? '<span class="tag g">📍 ' + esc(l.region) + '</span>' : '') +
      (l.keywords ? '<span class="tag">命中：' + esc(l.keywords) + '</span>' : '') +
      (l.contact ? '<span class="tag">' + esc(l.contact) + '</span>' : '') +
      '<span class="stat ' + statusCls(l.status) + '">' + esc(l.status) + '</span>' +
      '<span class="tag">通道：' + esc(l.channel || '—') + '</span></div>' +
    '<div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap">' +
      '<div class="score ' + (l.score >= 80 ? 'a' : l.score >= 60 ? 'b' : 'c') + '" style="width:58px;height:58px;flex:0 0 58px;font-size:18px">' + num(l.score) + '</div>' +
      '<div style="flex:1;min-width:200px">' + dims.map(d =>
        '<div class="exrow" style="display:block;padding:6px 0"><div style="display:flex;justify-content:space-between"><span>' + d[0] + '</span><b>' + num(d[1]) + ' / ' + num(d[2]) + '</b></div>' +
        '<div class="exbar"><i style="width:' + (d[2] ? Math.min(100, num(d[1]) / num(d[2]) * 100) : 0) + '%;background:' + d[3] + '"></i></div></div>').join('') + '</div>' +
    '</div>' +
    '<div class="autoState" style="margin-top:6px">置信度 ' + (num(l.confidence) * 100).toFixed(0) + '% · 通道：' + esc(l.channel || '—') +
      (l.touched_at ? ' · 首次触达 ' + esc(l.touched_at) : '') + '</div>' +
    (l.message ? '<div class="note" style="margin-top:12px"><b>当前话术：</b><br>' + esc(l.message) + '</div>' : '') +
    (url ? '<div class="autoState" style="word-break:break-all">来源：' + esc(url) + '</div>' : '');
}
function openModal(title, html, buttons) {
  $('mt').textContent = title;
  $('mb').innerHTML = html;
  $('mf').innerHTML = (buttons || [{ act: 'closeModal', label: '关闭', cls: '' }]).map(b =>
    '<button class="btn ' + (b.cls || '') + '" type="button" data-act="' + esc(b.act) + '"' +
    (b.id !== undefined ? ' data-id="' + num(b.id) + '"' : '') +
    (b.status ? ' data-status="' + esc(b.status) + '"' : '') +
    (b.fmt ? ' data-fmt="' + esc(b.fmt) + '"' : '') + '>' + esc(b.label) + '</button>').join('');
  $('modal').classList.add('on');
}
function closeModal() { $('modal').classList.remove('on'); }

function viewDetail(id) {
  const all = LEAD_CACHE.concat(ALL_LEADS);
  const l = all.find(x => num(x.id) === num(id));
  if (!l) { toast('线索数据已刷新，请重新点击'); return; }
  const buttons = [{ act: 'closeModal', label: '关闭', cls: '' }];
  if (l.status !== '已放弃' && l.status !== '已成交') buttons.push({ act: 'draft', id: l.id, label: '✦ 生成话术', cls: 'pri' });
  buttons.push({ act: 'delLead', id: l.id, label: '删除线索', cls: 'dg' });
  openModal('线索详情 #' + num(l.id), detailHtml(l), buttons);
}
async function delLead(id) {
  if (!window.confirm('确定删除这条线索？删除后不可恢复')) return;
  await api('/api/leads/' + num(id), { method: 'DELETE' });
  closeModal();
  toast('线索已删除');
  reloadCurrent();
}
function reloadCurrent() {
  const v = currentView();
  const map = { ov: loadStats, leads: loadLeads, pipe: loadPipe, dm: loadDM, ind: loadInd, model: loadModel, form: loadForm, exp: loadExp, logs: loadRuns };
  if (map[v]) Promise.resolve(map[v]()).catch(() => {});
}

async function genDraft(id) {
  const channel = ($('dmCh') && $('dmCh').value) || '站内私信';
  const template = ($('dmTpl') && $('dmTpl').value) || 'friendly';
  await api('/api/draft', { method: 'POST', body: JSON.stringify({ id: num(id), channel, template }) });
  closeModal();
  DM_TAB = 'review';
  toast('话术已生成，请到触达中心审核');
  go('dm');
}
async function batchDraft() {
  const template = ($('dmTpl') && $('dmTpl').value) || 'friendly';
  const channel = ($('dmCh') && $('dmCh').value) || '站内私信';
  const d = await api('/api/drafts/batch', { method: 'POST', body: JSON.stringify({ minScore: 80, template, channel }) });
  if (!d.count) { toast('没有待生成话术的高意向线索'); return; }
  toast('已为 ' + d.count + ' 条高意向线索生成话术，请审核');
  DM_TAB = 'review';
  go('dm');
}
async function mark(id, status) {
  await api('/api/leads/' + num(id), { method: 'PATCH', body: JSON.stringify({ status }) });
  toast('已标记为' + status);
  reloadCurrent();
}
async function saveMsg(id) {
  const ta = document.querySelector('.dmsg[data-msg="' + num(id) + '"]');
  if (!ta) { toast('未找到话术内容'); return; }
  const v = ta.value.trim();
  if (!v) { toast('话术不能为空'); return; }
  await api('/api/leads/' + num(id), { method: 'PATCH', body: JSON.stringify({ message: v }) });
  toast('话术已保存');
}

/* ===== 跟进看板 ===== */
async function loadPipe() {
  const d = await api('/api/leads');
  ALL_LEADS = d.leads || [];
  $('pipeBoard').innerHTML = PIPE_COLS.map(([st, color]) => {
    const list = ALL_LEADS.filter(l => l.status === st);
    return '<div class="pcol"><div class="phead"><span class="pdot" style="background:' + color + '"></span>' + esc(st) +
      '<span class="pcnt">' + list.length + '</span></div>' +
      (list.length ? list.map(l => {
        const next = NEXT_STATUS[st];
        return '<div class="pcard"><div class="pt" data-act="detail" data-id="' + num(l.id) + '" title="点击查看详情">' + esc(l.content) + '</div>' +
          '<div class="pm"><span class="pf" style="background:' + (PLAT_COLORS[l.platform] || '#4f46e5') + '14;color:' + (PLAT_COLORS[l.platform] || '#4f46e5') + '">' + esc(l.platform) + '</span><span>' + esc(l.industry) + '</span><b style="color:var(--rose)">' + num(l.score) + '分</b></div>' +
          '<div class="pa2">' +
            (next ? '<button class="btn sm pri" data-act="mark" data-id="' + num(l.id) + '" data-status="' + next + '" type="button">推进 → ' + next + '</button>' : '') +
            (st !== '已成交' ? '<button class="btn sm" data-act="mark" data-id="' + num(l.id) + '" data-status="已放弃" type="button">放弃</button>' : '') +
          '</div></div>';
      }).join('') : '<div class="pempty">暂无' + esc(st) + '线索</div>') + '</div>';
  }).join('');
}

/* ===== 触达中心 ===== */
async function loadDM() {
  const d = await api('/api/leads');
  ALL_LEADS = d.leads || [];
  const counts = {
    review: ALL_LEADS.filter(l => l.status === '待触达' && l.message).length,
    todo: ALL_LEADS.filter(l => l.status === '待触达' && !l.message).length,
    sent: ALL_LEADS.filter(l => l.status === '已触达').length,
    replied: ALL_LEADS.filter(l => l.status === '已回复').length,
    won: ALL_LEADS.filter(l => l.status === '已成交').length,
    discarded: ALL_LEADS.filter(l => l.status === '已放弃').length,
  };
  TABS.forEach(t => { const el = $('dmc-' + t); if (el) el.textContent = counts[t]; });
  document.querySelectorAll('#dmTabs .tab').forEach(x => x.classList.toggle('on', x.dataset.t === DM_TAB));
  const list = DM_TAB === 'review' ? ALL_LEADS.filter(l => l.status === '待触达' && l.message)
    : DM_TAB === 'todo' ? ALL_LEADS.filter(l => l.status === '待触达' && !l.message)
    : ALL_LEADS.filter(l => l.status === ({ sent: '已触达', replied: '已回复', won: '已成交', discarded: '已放弃' }[DM_TAB]));
  if (!list.length) {
    const msg = { review: '没有待审核的话术。可在「线索池」点生成话术，或去「待生成」里挑选。', todo: '没有待生成话术的待触达线索。', sent: '还没有已发送的线索。', replied: '暂无已回复线索。', won: '暂无已成交线索。', discarded: '暂无已放弃线索。' }[DM_TAB];
    $('dmList').innerHTML = '<div class="card empty">' + esc(msg) + '</div>';
    return;
  }
  $('dmList').innerHTML = list.map(l => {
    const color = PLAT_COLORS[l.platform] || '#4f46e5';
    let body = '';
    if (DM_TAB === 'review') {
      body = '<textarea class="dmsg" data-msg="' + num(l.id) + '" maxlength="2000" aria-label="话术内容">' + esc(l.message) + '</textarea>' +
        '<div class="lact">' +
          '<button class="btn sm pri" data-act="mark" data-id="' + num(l.id) + '" data-status="已触达" type="button">确认发送 →</button>' +
          '<button class="btn sm" data-act="saveMsg" data-id="' + num(l.id) + '" type="button">保存修改</button>' +
          '<button class="btn sm dg" data-act="mark" data-id="' + num(l.id) + '" data-status="已放弃" type="button">放弃</button>' +
        '</div>';
    } else if (DM_TAB === 'todo') {
      body = '<div class="lact">' +
          '<button class="btn sm pri" data-act="draft" data-id="' + num(l.id) + '" type="button">✦ 生成话术</button>' +
          '<button class="btn sm dg" data-act="mark" data-id="' + num(l.id) + '" data-status="已放弃" type="button">放弃</button>' +
        '</div>';
    } else if (DM_TAB === 'sent') {
      body = (l.message ? '<div class="note" style="margin:8px 0">' + esc(l.message) + '</div>' : '') +
        '<div class="lact">' +
          '<button class="btn sm pri" data-act="mark" data-id="' + num(l.id) + '" data-status="已回复" type="button">标记已回复</button>' +
          '<button class="btn sm dg" data-act="mark" data-id="' + num(l.id) + '" data-status="已放弃" type="button">放弃</button>' +
        '</div>';
    } else if (DM_TAB === 'replied') {
      body = (l.message ? '<div class="note" style="margin:8px 0">' + esc(l.message) + '</div>' : '') +
        '<div class="lact">' +
          '<button class="btn sm pri" data-act="mark" data-id="' + num(l.id) + '" data-status="已成交" type="button">标记成交</button>' +
          '<button class="btn sm dg" data-act="mark" data-id="' + num(l.id) + '" data-status="已放弃" type="button">放弃</button>' +
        '</div>';
    } else if (DM_TAB === 'won') {
      body = (l.message ? '<div class="note" style="margin:8px 0">' + esc(l.message) + '</div>' : '') +
        '<div class="lact"><button class="btn sm" data-act="detail" data-id="' + num(l.id) + '" type="button">查看详情</button></div>';
    } else if (DM_TAB === 'discarded') {
      body = '<div class="lact">' +
          '<button class="btn sm" data-act="mark" data-id="' + num(l.id) + '" data-status="待触达" type="button">恢复待触达</button>' +
        '</div>';
    }
    return '<div class="lead">' +
      '<div class="ltop"><span class="pf" style="background:' + color + '14;color:' + color + '">' + esc(l.platform) + '</span>' +
        '<span class="au">' + esc(l.author || '匿名') + '</span><span class="tag i">' + esc(l.industry) + '</span>' +
        '<span class="tag">' + num(l.score) + '分</span>' +
        '<span class="tm">' + esc(l.collected_at) + '</span></div>' +
      '<div class="ltext">' + esc(l.content) + '</div>' + body + '</div>';
  }).join('');
}

/* ===== 行业与关键词 ===== */
async function loadInd() {
  const [d, k] = await Promise.all([api('/api/industries'), api('/api/keywords')]);
  INDU = d.industries || [];
  PACKS = d.packs || [];
  KW = k.keywords || [];
  const enabled = INDU.filter(x => x.enabled).map(x => x.name);
  $('selIndText').textContent = enabled.length ? enabled.join('、') : '尚未启用任何行业';
  const custom = INDU.filter(x => !x.preset).length;
  $('indSummary').textContent = INDU.length + ' 个行业（预设 20 + 自定义 ' + custom + '）· 已启用 ' + enabled.length + ' 个';
  $('indGrid').innerHTML = INDU.map(x =>
    '<div class="indcard' + (x.enabled ? ' on' : '') + '" data-act="indToggle" data-name="' + esc(x.name) + '" role="button" tabindex="0" title="点击' + (x.enabled ? '停用' : '启用') + '">' +
      '<div class="ii">' + esc(x.icon || x.name.slice(0, 1)) + '</div><div class="inm">' + esc(x.name) + '</div>' +
      '<div class="ic2">' + num(x.leadCount) + ' 条线索</div><span class="itg">' + (x.enabled ? '已启用' : '') + '</span></div>').join('');
  $('packWrap').innerHTML = PACKS.map(p =>
    '<span class="chip2" data-act="packApply" data-name="' + esc(p.name) + '" role="button" tabindex="0">▣ ' + esc(p.name) + '</span>').join('') +
    '<span class="chip2 add" data-act="newKw" role="button" tabindex="0">+ 自定义行业包</span>';
  $('kwList').innerHTML = KW.length ? KW.map(k =>
    '<div class="kwrow"><div class="kh"><span class="kn">' + esc(k.industry) + '</span><span class="ki">' + (k.enabled ? '启用中' : '已停用') + '</span>' +
      '<button class="sw' + (k.enabled ? ' on' : '') + '" data-act="kwToggle" data-id="' + num(k.id) + '" type="button" aria-label="切换启用"></button></div>' +
      '<div style="font-size:11px;color:var(--muted);margin-top:6px;word-break:break-all"><b>包含：</b>' + esc(k.include_kw) + '</div>' +
      '<div style="font-size:11px;color:var(--faint);word-break:break-all"><b>排除：</b>' + esc(k.exclude_kw || '—') + '</div>' +
      '<div class="kacts"><button class="btn sm" data-act="kwEdit" data-id="' + num(k.id) + '" type="button">编辑</button>' +
      '<button class="btn sm dg" data-act="kwDel" data-id="' + num(k.id) + '" type="button">删除</button></div></div>').join('')
    : '<div class="card empty">暂无词库，点右上角新建</div>';
}
async function indToggle(name) {
  const it = INDU.find(x => x.name === name);
  if (!it) return;
  if (it.enabled) {
    await api('/api/industries/disable', { method: 'POST', body: JSON.stringify({ name }) });
    toast('已停用行业：' + name);
  } else {
    await api('/api/industries/apply', { method: 'POST', body: JSON.stringify({ name }) });
    toast('已启用行业：' + name);
  }
  await loadInd();
  fillSelects();
}
async function packApply(name) {
  const p = PACKS.find(x => x.name === name);
  if (!p) return;
  const d = await api('/api/industries/apply', { method: 'POST', body: JSON.stringify({ names: p.industries }) });
  toast('已启用「' + p.name + '」' + d.applied + ' 个行业词库');
  await loadInd();
  fillSelects();
}
async function toggleKw(id) {
  const k = KW.find(x => num(x.id) === num(id));
  if (!k) return;
  await api('/api/keywords/toggle', { method: 'POST', body: JSON.stringify({ id: num(id), enabled: !k.enabled }) });
  toast(k.enabled ? '已停用' : '已启用');
  loadInd();
}
function editKw(id) {
  editingId = id ? num(id) : null;
  const k = KW.find(x => num(x.id) === editingId) || {};
  $('mt').textContent = editingId ? '编辑词库' : '新建词库';
  $('mb').innerHTML =
    '<div class="fld"><label>行业名称</label><input id="k_ind" maxlength="30" value="' + esc(k.industry || '') + '"></div>' +
    '<div class="fld"><label>包含关键词（逗号分隔）</label><input id="k_inc" maxlength="300" value="' + esc(k.include_kw || '') + '"></div>' +
    '<div class="fld"><label>排除词（逗号分隔）</label><input id="k_exc" maxlength="200" value="' + esc(k.exclude_kw || '') + '"></div>' +
    '<div class="hint">保存后立即参与扫描与自动归类；新建时默认启用。</div>';
  $('mf').innerHTML = '<button class="btn" type="button" data-act="closeModal">取消</button><button class="btn pri" type="button" data-act="saveKw">保存</button>';
  $('modal').classList.add('on');
}
async function saveKw() {
  const body = { id: editingId, industry: $('k_ind').value.trim(), include_kw: $('k_inc').value.trim(), exclude_kw: $('k_exc').value.trim(), enabled: 1 };
  if (!body.industry || !body.include_kw) { toast('请填写行业和关键词'); return; }
  try {
    await api('/api/keywords', { method: 'POST', body: JSON.stringify(body) });
    closeModal();
    toast('已保存');
    await loadInd();
    fillSelects();
  } catch (e) { toast(e.message); }
}
async function delKw(id) {
  const k = KW.find(x => num(x.id) === num(id));
  if (!k) return;
  if (!window.confirm('删除词库「' + k.industry + '」？此操作不可撤销')) return;
  await api('/api/keywords/' + num(id), { method: 'DELETE' });
  toast('已删除');
  loadInd();
  fillSelects();
}

/* ===== 平台接入 ===== */
async function loadAuthState() {
  const el = $('authState');
  if (!el) return;
  try {
    const s = await api('/api/platforms/auth');
    const logged = (s.platforms || []).filter(x => x.logged).map(x => x.platform);
    el.textContent = s.local === false
      ? '当前为 GitHub 静态版：本机凭证不受影响，请在本机终端运行 ./logout-accounts.sh 管理。'
      : (logged.length ? '凭证状态：本机已登录 ' + logged.join('、') + ' · 目录 ' + s.home + '（仅本人可读写）' : '凭证状态：本机暂无平台登录态（未扫码）');
  } catch { el.textContent = '凭证状态：无法读取（本机后端未在线时属正常）'; }
}
async function clearAuth() {
  if (!window.confirm('确定清除本机所有平台登录态？清除后需重新扫码才能真实采集，此操作不可恢复。')) return;
  try {
    const d = await api('/api/platforms/auth/clear', { method: 'POST', body: '{}' });
    toast('已清除 ' + num(d.removed) + ' 个登录态文件');
    loadAuthState();
    loadPlat();
  } catch (e) { toast(e.message); }
}
async function authLock() {
  try {
    const d = await api('/api/platforms/auth/lock', { method: 'POST', body: '{}' });
    toast('已收紧 ' + num(d.files) + ' 个凭证文件权限（仅本人可读写）');
    loadAuthState();
  } catch (e) { toast(e.message); }
}
async function loadPlat() {
  const d = await api('/api/platforms');
  loadAuthState().catch(() => {});
  const list = d.platforms || [];
  const real = list.filter(x => x.state === 'real').length;
  $('platNote').innerHTML = '采集引擎：<b>' + (d.cliReady ? '已就绪' : '未构建') + '</b> · 共接入 <b>' + list.length + '</b> 个平台 · 当前可真实采集 <b>' + real + '</b> 个（已扫码登录）· 其余使用演示数据';
  $('plGrid').innerHTML = list.map(p => {
    const color = PLAT_COLORS[p.name] || '#4f46e5';
    const tag = p.state === 'real' ? ['real', '真实采集'] : (p.searchable ? ['warn', '演示模式 · 未登录'] : ['demo', '演示模式 · 无搜索']);
    return '<div class="plcard"><div class="plhead"><div class="plchar" style="background:' + color + '">' + esc(p.char) + '</div>' +
      '<div><div class="plname">' + esc(p.name) + '</div></div><span class="plstate ' + tag[0] + '">' + tag[1] + '</span></div>' +
      '<div class="pldesc">' + esc(p.desc) + '</div>' +
      '<div class="plmeta"><span class="tag">' + esc(p.method) + '</span>' + (p.searchable ? '<span class="tag">登录态：' + (p.logged ? '已检测到' : '未检测到') + '</span>' : '') + '</div>' +
      (p.searchable ? '<div class="plcmd">' + esc(p.loginCmd) + '</div>' : '') + '</div>';
  }).join('');
}

/* ===== 意向模型 ===== */
const W_KEYS = ['kw', 'intent', 'time', 'contact'];
function syncWeightUI() {
  W_KEYS.forEach(k => {
    const id = 'w' + k.charAt(0).toUpperCase() + k.slice(1);
    const el = $(id), lab = $(id + 'V');
    if (el) el.value = WEIGHTS[k];
    if (lab) lab.textContent = WEIGHTS[k];
  });
  if ($('wSum')) $('wSum').textContent = W_KEYS.reduce((a, k) => a + num(WEIGHTS[k]), 0);
}
function adjustWeights(changed, rawValue) {
  const v = Math.max(0, Math.min(100, Math.round(Number(rawValue) || 0)));
  const others = W_KEYS.filter(k => k !== changed);
  const remain = 100 - v;
  const cur = others.map(k => num(WEIGHTS[k]));
  const sumOther = cur.reduce((a, b) => a + b, 0);
  let alloc;
  if (sumOther <= 0) {
    const base = Math.floor(remain / others.length);
    alloc = others.map((_, i) => base + (i < remain - base * others.length ? 1 : 0));
  } else {
    const raw = cur.map(c => remain * c / sumOther);
    alloc = raw.map(x => Math.floor(x));
    let rem = remain - alloc.reduce((a, b) => a + b, 0);
    // 余数按小数部分从大到小补齐
    const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
    for (let i = 0; i < rem; i++) alloc[order[i % order.length][1]] += 1;
  }
  WEIGHTS[changed] = v;
  others.forEach((k, i) => { WEIGHTS[k] = alloc[i]; });
  syncWeightUI();
}
async function loadModel() {
  const [d, leads] = await Promise.all([api('/api/scoring'), api('/api/leads')]);
  WEIGHTS = Object.assign({ kw: 35, intent: 30, time: 20, contact: 15 }, d.weights || {});
  syncWeightUI();
  const list = (leads.leads || []).slice();
  const top = list.find(l => l.platform !== '留资表单') || list[0];
  if (!top) { $('explainBox').innerHTML = '<div class="empty">暂无线索可供拆解，先扫描一批线索</div>'; return; }
  const dims = [['关键词匹配（' + (top.keywords || '无命中') + '）', top.score_kw, WEIGHTS.kw, '#6366f1'], ['需求明确（意图词 + 数字规格）', top.score_intent, WEIGHTS.intent, '#8b5cf6'], ['时效性（发布新鲜度 + 紧急词）', top.score_time, WEIGHTS.time, '#0891b2'], ['联系方式（' + (top.contact || '未识别') + '）', top.score_contact, WEIGHTS.contact, '#059669']];
  $('explainBox').innerHTML = '<div class="exgrid2"><div>' +
      '<div class="ltext" style="font-weight:600;margin-bottom:10px">「' + esc(top.content) + '」</div>' +
      '<div class="autoState" style="line-height:2">平台：' + esc(top.platform) + ' · 作者：' + esc(top.author || '匿名') + '<br>行业识别：' + esc(top.industry) + '<br>命中关键词：' + esc(top.keywords || '无') + '<br>置信度：' + (num(top.confidence) * 100).toFixed(0) + '% · 采集时间：' + esc(top.collected_at) + '</div></div>' +
    '<div>' + dims.map(x =>
      '<div class="exrow" style="display:block;padding:7px 0"><div style="display:flex;justify-content:space-between;gap:8px"><span>' + esc(x[0]) + '</span><b>' + num(x[1]) + ' / ' + num(x[2]) + '</b></div>' +
      '<div class="exbar"><i style="width:' + (x[2] ? Math.min(100, num(x[1]) / num(x[2]) * 100) : 0) + '%;background:' + x[3] + '"></i></div></div>').join('') +
      '<div class="exrow" style="font-size:13px"><span><b>综合意向分</b></span><b style="font-size:17px;color:var(--rose)">' + num(top.score) + ' / 100</b></div></div></div>';
}
async function saveWeights() {
  const sum = W_KEYS.reduce((a, k) => a + num(WEIGHTS[k]), 0);
  if (sum !== 100) { toast('四项权重之和必须等于 100，当前 ' + sum); return; }
  try {
    await api('/api/scoring', { method: 'PUT', body: JSON.stringify({ weights: WEIGHTS }) });
    toast('模型权重已保存，新线索按新权重大分');
    loadModel();
  } catch (e) { toast(e.message); }
}
async function rescore() {
  if (!window.confirm('按当前权重与规则重新计算全部存量线索的分数（留资表单不重算），确定继续？')) return;
  const d = await api('/api/scoring/rescore', { method: 'POST', body: '{}' });
  toast('已重算 ' + d.rescored + ' 条线索');
  loadModel();
}

/* ===== 自动化规则 ===== */
async function loadRule() {
  const s = await api('/api/settings');
  const a = s.autoScan || {};
  RULES = s.rules || { excludeAds: true };
  $('autoEnabled').checked = !!a.enabled;
  $('autoTimes').value = (a.times && a.times.length ? a.times : [a.time || '09:00']).join(', ');
  $('autoMax').value = a.maxItems || 30;
  $('autoKw').value = a.keyword || '';
  if ($('autoRegion')) {
    if (!REGIONS.length) { try { REGIONS = (await api('/api/regions')).options || []; } catch { /* ignore */ } }
    $('autoRegion').innerHTML = '<option value="">不限地区</option>' + REGIONS.map(r => '<option>' + esc(r) + '</option>').join('');
    $('autoRegion').value = a.region || '';
  }
  renderChecks($('autoPlats'), a.platforms || []);
  $('ruleExcludeAds').checked = RULES.excludeAds !== false;
  const times = (a.times || []).join('、');
  $('autoState').textContent = (a.enabled ? '已开启：每天 ' + times + ' 扫描「' + (a.platforms || []).join('、') + '」' : '未开启：开启后到点自动扫描并入库')
    + (s.lastAutoScanDate ? ' · 最近自动执行 ' + s.lastAutoScanDate : '');
}
async function saveRules() {
  const raw = $('autoTimes').value.split(/[,，\s]+/).map(x => x.trim()).filter(Boolean);
  const times = [...new Set(raw)];
  if (!times.length || times.length > 4) { toast('请填写 1-4 个时段，如 08:30, 13:30, 20:00'); return; }
  if (times.some(t => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) { toast('时间格式应为 HH:MM（如 08:30）'); return; }
  const platforms = checkedValues('autoPlats');
  if ($('autoEnabled').checked && !platforms.length) { toast('开启自动任务需至少选择一个平台'); return; }
  const maxItems = Number($('autoMax').value);
  if (!Number.isFinite(maxItems) || maxItems < 1 || maxItems > 100) { toast('单平台采集上限需在 1-100 之间'); return; }
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        autoScan: { enabled: $('autoEnabled').checked, times, maxItems: Math.round(maxItems), platforms, keyword: $('autoKw').value.trim(), region: $('autoRegion') ? $('autoRegion').value : '' },
        rules: { excludeAds: $('ruleExcludeAds').checked },
      }),
    });
    toast('自动化规则已保存');
    await loadRule();
    await loadStatus();
  } catch (e) { toast(e.message); }
}

/* ===== 留资表单 ===== */
function formBase() {
  if (OFFLINE) return location.origin + location.pathname.replace(/[^/]*$/, '') + 'form.html';
  return API_BASE || location.origin;
}
function formFullUrl() { return OFFLINE ? formBase() : formBase() + '/f'; }
function renderFormPreview() {
  const title = $('formTitle').value.trim() || '获取专属方案与报价';
  const subtitle = $('formSubtitle').value.trim() || '留下需求，我们会在 24 小时内联系您';
  const inds = $('formIndustries').value.split(/[\n,，]+/).map(x => x.trim()).filter(Boolean).slice(0, 12);
  $('formPreview').innerHTML = '<div class="formprev"><div class="fph"><h3>' + esc(title) + '</h3><p>' + esc(subtitle) + '</p></div><div class="fpb">' +
    '<div class="ff"><label>姓名 *</label><input placeholder="请输入姓名" disabled></div>' +
    '<div class="ff"><label>手机号 *</label><input placeholder="请输入手机号" disabled></div>' +
    '<div class="ff"><label>所属行业 *</label><select disabled>' + (inds.length ? inds : ['其他']).map(x => '<option>' + esc(x) + '</option>').join('') + '</select></div>' +
    '<div class="ff"><label>需求描述 *</label><textarea placeholder="简单描述您的需求…" disabled></textarea></div>' +
    '<div class="ff"><label>期望联系方式（选填）</label><select disabled><option>电话</option><option>微信</option><option>短信</option></select></div>' +
    '<button class="fsub" type="button" disabled>提交需求</button></div></div>';
}
async function loadForm() {
  const d = await api('/api/form');
  FORM = d.form || FORM;
  FORM_BASE = formBase();
  $('formLink').textContent = formFullUrl();
  $('formEnabled').checked = FORM.enabled !== false;
  $('formTitle').value = FORM.title || '';
  $('formSubtitle').value = FORM.subtitle || '';
  $('formIndustries').value = (FORM.industries || []).join('\n');
  renderFormPreview();
  const subs = d.submissions || [];
  $('formTotal').textContent = '共 ' + num(d.total) + ' 条';
  $('formSubs').innerHTML = subs.length ? subs.map(s =>
    '<div class="subrow"><span class="sa">' + esc(s.author || '匿名') + '</span>' +
      '<div class="sc2">' + esc(s.content) + '<div class="dmeta"><span class="tag">' + esc(s.contact || '无联系方式') + '</span><span class="tag i">' + esc(s.industry) + '</span><span class="stat ' + statusCls(s.status) + '">' + esc(s.status) + '</span><b style="color:var(--rose)">' + num(s.score) + '分</b></div></div>' +
      '<span class="sm">' + esc(s.collected_at) + '</span></div>').join('')
    : '<div class="empty">暂无提交，复制表单链接分享出去试试</div>';
}
async function saveForm() {
  const body = {
    enabled: $('formEnabled').checked,
    title: $('formTitle').value.trim(),
    subtitle: $('formSubtitle').value.trim(),
    industries: $('formIndustries').value.split(/[\n,，]+/).map(x => x.trim()).filter(Boolean),
  };
  if (!body.title || !body.subtitle) { toast('标题和说明不能为空'); return; }
  if (!body.industries.length) { toast('至少填写一个行业选项'); return; }
  try {
    await api('/api/form', { method: 'PUT', body: JSON.stringify(body) });
    toast('表单配置已保存');
    loadForm();
  } catch (e) { toast(e.message); }
}
async function copyFormLink() {
  const link = formFullUrl();
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(link);
    else {
      const ta = document.createElement('textarea');
      ta.value = link; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    toast('表单链接已复制：' + link);
  } catch { toast('复制失败，请手动复制：' + link); }
}
function openForm() { window.open(formFullUrl(), '_blank', 'noopener'); }

/* ===== 导出线索 ===== */
function expQuery() {
  const q = new URLSearchParams();
  if ($('expIndustry').value) q.set('industry', $('expIndustry').value);
  if ($('expPlatform').value) q.set('platform', $('expPlatform').value);
  if ($('expRegion') && $('expRegion').value) q.set('region', $('expRegion').value);
  if ($('expScore').value) q.set('minScore', $('expScore').value);
  if ($('expStatus').value) q.set('status', $('expStatus').value);
  if ($('expDays').value) q.set('days', $('expDays').value);
  return q.toString();
}
async function loadExp() {
  const q = expQuery();
  const d = await api('/api/export/preview' + (q ? '?' + q : ''));
  $('expCount').textContent = d.count;
  const keepI = $('expIndustry').value, keepP = $('expPlatform').value, keepR = $('expRegion') ? $('expRegion').value : '';
  $('expIndustry').innerHTML = '<option value="">全部行业</option>' + (d.industries || []).map(x => '<option>' + esc(x) + '</option>').join('');
  $('expPlatform').innerHTML = '<option value="">全部平台</option>' + (d.platforms || []).map(x => '<option>' + esc(x) + '</option>').join('');
  if ($('expRegion')) $('expRegion').innerHTML = '<option value="">全部地区</option>' + (d.regions || []).map(x => '<option>' + esc(x) + '</option>').join('');
  $('expIndustry').value = keepI;
  $('expPlatform').value = keepP;
  if ($('expRegion')) $('expRegion').value = keepR;
}

/* ===== 运行日志 ===== */
async function loadRuns() {
  const [d, s] = await Promise.all([api('/api/runs'), api('/api/stats')]);
  const f = s.funnel || {};
  $('lgScanned').textContent = num(f.scanned);
  $('lgMatched').textContent = num(f.matched);
  $('lgAdded').textContent = num(f.added);
  $('lgRuns').textContent = (d.runs || []).length;
  const runs = d.runs || [];
  $('runList').innerHTML = runs.length ? runs.map(r =>
    '<div class="lgrow"><span class="lgdot' + (/自动任务/.test(r.note || '') ? ' auto' : '') + '"></span>' +
      '<div class="lgmain"><b>' + (r.status === 'done' ? '扫描完成' : esc(r.status)) + '</b>' +
        '<div class="lgmeta">平台：' + esc(r.platforms) + ' · 扫描 ' + num(r.scanned) + ' → 命中 ' + num(r.matched) + ' → 入库 ' + num(r.added) + '</div>' +
        (r.note ? '<div class="lgmeta">' + esc(r.note) + '</div>' : '') + '</div>' +
      '<span class="lgtm">' + esc(r.started_at) + '</span></div>').join('')
    : '<div class="empty">暂无运行记录，去「扫描任务」跑一轮</div>';
}

/* ===== 扫描 ===== */
async function doScan() {
  const platforms = checkedValues('platChecks');
  if (!platforms.length) { toast('请至少选择一个平台'); return; }
  const btn = $('scanBtn');
  btn.innerHTML = '<span class="spin"></span> 扫描中…';
  btn.disabled = true;
  try {
    const d = await api('/api/scan', {
      method: 'POST',
      body: JSON.stringify({ platforms, keyword: $('scanKw').value.trim(), region: $('scanRegion') ? $('scanRegion').value : '', maxItems: Number($('scanMax').value) || 30 }),
    });
    const modeLabel = d.mode === 'real' ? '真实采集' : d.mode === 'mixed' ? '部分真实采集' : '演示数据（未扫码登录或平台无搜索能力）';
    const modeColor = d.mode === 'demo' ? 'var(--amber)' : 'var(--green)';
    $('scanResult').className = '';
    $('scanResult').innerHTML = '<div style="font-size:12px;line-height:2"><b>扫描完成</b> · 模式：<span style="color:' + modeColor + '">' + modeLabel + '</span><br>' +
      '扫描 ' + num(d.scanned) + ' 条 → 命中 ' + num(d.matched) + ' 条 → 入库 ' + num(d.added) + ' 条' +
      ((d.details && d.details.length) ? '<br><span style="color:var(--muted);font-size:11px">' + esc(d.details.join('; ')) + '</span>' : '') + '</div>';
    toast('扫描完成，新增 ' + num(d.added) + ' 条线索');
    await loadStatus();
  } catch (e) {
    toast('扫描失败：' + e.message);
    $('scanResult').className = '';
    $('scanResult').textContent = '扫描失败：' + e.message;
  } finally {
    btn.innerHTML = '▶ 开始扫描';
    btn.disabled = false;
  }
}

/* ===== 事件绑定（委托，无内联脚本） ===== */
document.addEventListener('click', ev => {
  const ni = ev.target.closest('.ni');
  if (ni && ni.dataset.v) { go(ni.dataset.v); return; }
  const tab = ev.target.closest('#dmTabs .tab');
  if (tab && tab.dataset.t) { DM_TAB = tab.dataset.t; loadDM().catch(e => { if (e.status !== 401) toast(e.message); }); return; }
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const id = el.dataset.id || '';
  const run = p => Promise.resolve(p).catch(e => { if (e.status !== 401) toast(e.message); });
  if (act === 'refresh') run(refreshAll());
  else if (act === 'newScan') go('scan');
  else if (act === 'goRule') go('rule');
  else if (act === 'goLeads') go('leads');
  else if (act === 'reloadPipe') run(loadPipe());
  else if (act === 'reloadPlat') run(loadPlat());
  else if (act === 'clearAuth') run(clearAuth());
  else if (act === 'authLock') run(authLock());
  else if (act === 'reloadRuns') run(loadRuns());
  else if (act === 'newKw') editKw(null);
  else if (act === 'closeModal') closeModal();
  else if (act === 'saveKw') run(saveKw());
  else if (act === 'scan') run(doScan());
  else if (act === 'detail') viewDetail(id);
  else if (act === 'delLead') run(delLead(id));
  else if (act === 'draft') run(genDraft(id));
  else if (act === 'batchDraft') run(batchDraft());
  else if (act === 'mark') run(mark(id, el.dataset.status));
  else if (act === 'saveMsg') run(saveMsg(id));
  else if (act === 'exportNow') run(exportNow(el.dataset.fmt));
  else if (act === 'runsExport') run(runsExport());
  else if (act === 'kwToggle') run(toggleKw(id));
  else if (act === 'kwEdit') editKw(Number(id));
  else if (act === 'kwDel') run(delKw(id));
  else if (act === 'indToggle') run(indToggle(el.dataset.name));
  else if (act === 'packApply') run(packApply(el.dataset.name));
  else if (act === 'saveWeights') run(saveWeights());
  else if (act === 'rescore') run(rescore());
  else if (act === 'saveRules') run(saveRules());
  else if (act === 'saveForm') run(saveForm());
  else if (act === 'copyFormLink') run(copyFormLink());
  else if (act === 'openForm') openForm();
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') { closeModal(); closeDrawer(); return; }
  if (ev.key === 'Enter' && ev.target.matches && ev.target.matches('.indcard, .chip2[data-act]')) { ev.target.click(); }
});

document.addEventListener('change', ev => {
  const t = ev.target;
  if (t.matches('.chk input[type=checkbox]')) t.closest('.chk').classList.toggle('on', t.checked);
  if (t.matches('[data-filter="leads"]')) loadLeads().catch(e => { if (e.status !== 401) toast(e.message); });
  if (t.matches('#expIndustry,#expPlatform,#expRegion,#expScore,#expStatus,#expDays')) loadExp().catch(e => { if (e.status !== 401) toast(e.message); });
});

let fqTimer = null;
document.addEventListener('input', ev => {
  const t = ev.target;
  if (t.id === 'fq') {
    clearTimeout(fqTimer);
    fqTimer = setTimeout(() => loadLeads().catch(() => {}), 220);
  } else if (t.matches('input[type=range][data-w]')) {
    adjustWeights(t.dataset.w, t.value);
  } else if (t.id === 'formTitle' || t.id === 'formSubtitle' || t.id === 'formIndustries') {
    renderFormPreview();
  }
});

function initEventsOnce() {
  $('menuBtn').addEventListener('click', () => {
    $('side').classList.add('open');
    $('backdrop').classList.add('on');
  });
  $('backdrop').addEventListener('click', closeDrawer);
  $('logoutBtn').addEventListener('click', logout);
  $('modal').addEventListener('click', ev => { if (ev.target === $('modal')) closeModal(); });
}

/* ===== 启动 ===== */
async function boot() {
  hideLogin();
  if (booted) return;
  booted = true;
  initEventsOnce();
  try {
    await loadStatus();
    await fillSelects();
    await Promise.all([loadStats(), loadLeads(), loadInd()]);
  } catch (e) {
    if (e.status !== 401) toast(e.message);
  }
  $('sfStatus').textContent = OFFLINE ? '静态快照' : '服务在线';
  $('livePill').textContent = OFFLINE ? '● 静态版 v' + (META.version || '2.0') : '● 在线';
  if (OFFLINE) toast('GitHub 静态版已载入：数据为快照，修改保存在本机浏览器');
}

(async function init() {
  $('loginForm').addEventListener('submit', submitLogin);
  // GitHub Pages 上没有后端：直接进入静态版，不再探测 /api
  if (OFF && /\.github\.io$/i.test(location.hostname)) { enterOffline(); return; }
  try {
    const r = await fetch(API_BASE + '/api/auth/check', { credentials: 'same-origin', headers: authHeaders() });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || !ct.includes('json')) throw new Error('non-json');
    const d = await r.json();
    if (d.authed) boot();
    else { setToken(''); showLogin(); }
  } catch {
    if (OFF) { enterOffline(); return; }
    showLogin();
    $('loginErr').textContent = '无法连接服务器，请稍后刷新重试';
  }
})();
