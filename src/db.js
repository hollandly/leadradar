// 数据层：基于 Node 内置 node:sqlite，零第三方依赖
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.LEADRADAR_DB || path.join(__dirname, '..', 'data', 'leads.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  author TEXT,
  content TEXT NOT NULL,
  industry TEXT,
  keywords TEXT,
  contact TEXT,
  score REAL DEFAULT 0,
  score_kw REAL DEFAULT 0,
  score_intent REAL DEFAULT 0,
  score_time REAL DEFAULT 0,
  score_contact REAL DEFAULT 0,
  confidence REAL DEFAULT 0,
  source_url TEXT,
  channel TEXT DEFAULT '导出线索',
  status TEXT DEFAULT '待触达',
  message TEXT,
  published_at TEXT,
  collected_at TEXT DEFAULT (datetime('now','localtime')),
  dedup_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS keywords (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  industry TEXT NOT NULL,
  include_kw TEXT NOT NULL,
  exclude_kw TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT DEFAULT (datetime('now','localtime')),
  platforms TEXT,
  scanned INTEGER DEFAULT 0,
  matched INTEGER DEFAULT 0,
  added INTEGER DEFAULT 0,
  status TEXT DEFAULT 'running',
  note TEXT
);
`);

// 轻量迁移：老库缺列时补齐（仅新增可空列，不动已有数据）
function ensureColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
ensureColumn('leads', 'touched_at', 'TEXT');
ensureColumn('leads', 'region', 'TEXT');
// 存量线索回填地区：按正文识别（地区识别是纯规则，无副作用）
try {
  const { classifyRegion } = require('./regions');
  const rows = db.prepare("SELECT id,content FROM leads WHERE region IS NULL OR region=''").all();
  const upd = db.prepare('UPDATE leads SET region=? WHERE id=?');
  for (const r of rows) {
    const reg = classifyRegion(r.content);
    if (reg) upd.run(reg, r.id);
  }
} catch { /* 识别失败不影响启动 */ }

// 默认词库（物流为主 + 通用行业）
const seedKeywords = [
  ['物流运输', '货源信息,整车运输,零担,货车租赁,找车,找货,仓储配送,专线', '招聘司机,加盟代理'],
  ['装修建材', '厂房装修,办公室装修,店铺装修,旧房翻新,水电改造', '材料批发,招工'],
  ['企业服务', '财税代理,代理记账,企业团购,ERP,工商注册', '免费注册,零元代理'],
  ['制造加工', 'CNC加工,钣金加工,注塑,二手设备,模具', '技术培训,招商'],
];
for (const [ind, inc, exc] of seedKeywords) {
  const exists = db.prepare('SELECT id FROM keywords WHERE industry=?').get(ind);
  if (!exists) db.prepare('INSERT INTO keywords(industry,include_kw,exclude_kw) VALUES(?,?,?)').run(ind, inc, exc);
}

// PII 脱敏：手机号保留前3后4（138****5000）；微信号保留前2后1（微信：ab****1）
function maskContact(text) {
  if (!text) return '';
  return String(text)
    .replace(/(1[3-9]\d)\d{4}(\d{4})/g, '$1****$2')
    .replace(/(微信|weixin|vx|v信|加v)[:：\s]*([A-Za-z][A-Za-z0-9_-]{4,19})/gi,
      (m, p, id) => `${p}：${id.slice(0, 2)}****${id.slice(-1)}`);
}

// 姓名脱敏：保留姓氏，其余星号（张三 → 张*）
function maskName(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  return s.slice(0, 1) + '*'.repeat(Math.max(1, Math.min(2, s.length - 1)));
}

// 从正文提取可用联系方式（返回已脱敏文本），用于 contact 字段
function extractContact(text) {
  if (!text) return '';
  const s = String(text);
  const phone = s.match(/1[3-9]\d{9}/);
  if (phone) return maskContact(phone[0]);
  const wx = s.match(/(?:微信|weixin|vx|v信|加v)[:：\s]*[A-Za-z][A-Za-z0-9_-]{4,19}/i);
  if (wx) return maskContact(wx[0]);
  if (/私信|留言|评论/.test(s)) return '可私信';
  return '';
}

function dedupKey(platform, content) {
  const crypto = require('node:crypto');
  const norm = String(content).replace(/\s+/g, '').slice(0, 120);
  return crypto.createHash('md5').update(platform + '|' + norm).digest('hex');
}

// settings 键值存取（简单 JSON 值）
function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, typeof value === 'string' ? value : JSON.stringify(value));
}

module.exports = { db, maskContact, maskName, extractContact, dedupKey, getSetting, setSetting, DB_PATH };
