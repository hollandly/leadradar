// 采集器：优先调用 OpenMediaCrawl（需扫码登录）；未登录时用演示数据跑通闭环
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const VENDOR = path.join(__dirname, '..', 'vendor', 'OpenMediaCrawl');
const CLI = path.join(VENDOR, 'dist', 'cli', 'main.js');

// 平台中文名 → OpenMediaCrawl 平台代码（支持 search 的类型见 mediacrawl platforms）
const PLATFORM_CODE = { '抖音': 'douyin', '小红书': 'xhs', '快手': 'kuaishou', 'B站': 'bilibili', '知乎': 'zhihu', '微博': 'weibo', 'TikTok': 'tiktok', 'X': 'x' };
// 当前引擎真正支持关键词搜索（feed/list）的平台
const SEARCH_OK = new Set(['抖音', '小红书', '快手', 'B站', 'TikTok', 'X']);

// 演示数据（未登录时注入，字段与 mediacrawl 归一化输出对齐）
const DEMO = [
  { platform: '抖音', author: '陈**', content: '广州白云区 500 平厂房装修，月底前完工，需要水电改造和办公室装修，有靠谱施工队吗？报价合理直接定。', industry: '装修建材', contact: '评论区留电话', published_at: null, source_url: 'https://www.douyin.com/video/demo1' },
  { platform: '小红书', author: '林**', content: '求推荐物流公司，广州发全国零担、整车运输，每天稳定货源信息，找车找货，能签正规合同有破损理赔。', industry: '物流运输', contact: '主页留微信', published_at: null, source_url: 'https://www.xiaohongshu.com/demo2' },
  { platform: '抖音', author: '李**', content: '谁家有小批量 CNC 加工和钣金加工？图纸已备好，先做 50 件试样，长期有单，急！', industry: '制造加工', contact: '私信已开放', published_at: null, source_url: 'https://www.douyin.com/video/demo3' },
  { platform: '快手', author: '周**', content: '求购二手叉车一台，3 吨以上，广州周边能现场看车，联系电话 13812345000。', industry: '制造加工', contact: '13812345000', published_at: null, source_url: 'https://www.kuaishou.com/demo4' },
  { platform: '小红书', author: '黄**', content: '白云区找仓储配送仓 2000 平，带货架和消防，放电子料，长期租，有的私信。', industry: '仓储租赁', contact: '评论区留电话', published_at: null, source_url: 'https://www.xiaohongshu.com/demo5' },
  { platform: '抖音', author: '吴**', content: '公司 30 人，想找财税代理、代理记账做年度筹划，有实际案例的请联系我。', industry: '企业服务', contact: '私信已开放', published_at: null, source_url: 'https://www.douyin.com/video/demo6' },
  { platform: '知乎', author: '孙**', content: '跨境电商 ERP 求推荐，日单 500 左右，主要做东南亚，需要多店铺管理功能。', industry: '', contact: '', published_at: null, source_url: 'https://www.zhihu.com/demo7' },
  { platform: 'B站', author: '冯**', content: '找日语翻译兼职，长期合作，主要是商务邮件和技术文档，按件结算。', industry: '', contact: '', published_at: null, source_url: 'https://www.bilibili.com/demo8' },
];

function cliReady() {
  return fs.existsSync(CLI);
}

function runCli(args, timeout = 120000) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI, ...args], { cwd: VENDOR, timeout, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && !stdout) return reject(new Error(stderr || err.message));
        resolve({ stdout, stderr });
      });
  });
}

// 登录态目录：~/.catbus/auth/<平台代码>/web/<账号>.json（guest.json 是游客凭证，不算登录）
function authHome() { return process.env.CATBUS_HOME || path.join(os.homedir(), '.catbus'); }
function authWebDir(code) { return path.join(authHome(), 'auth', code, 'web'); }
function isLoggedIn(platform) {
  const code = PLATFORM_CODE[platform];
  if (!code) return false;
  try {
    return fs.readdirSync(authWebDir(code)).some(f => f.endsWith('.json') && f !== 'guest.json');
  } catch { return false; }
}

// ---------- 凭证安全：权限收紧 / 状态 / 一键清除 ----------
// 凭证是账号登录态，只应当前用户可读写：目录 700、文件 600（Windows 忽略）
function chmodQuiet(p, mode) { try { fs.chmodSync(p, mode); return true; } catch { return false; } }
function lockAuth() {
  const home = authHome();
  const dirs = [home, path.join(home, 'auth')];
  for (const code of Object.values(PLATFORM_CODE)) dirs.push(path.join(home, 'auth', code), authWebDir(code));
  let dirsDone = 0, filesDone = 0;
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    if (chmodQuiet(d, 0o700)) dirsDone++;
    try {
      for (const f of fs.readdirSync(d)) {
        if (!f.endsWith('.json')) continue;
        if (chmodQuiet(path.join(d, f), 0o600)) filesDone++;
      }
    } catch { /* 目录不可读则跳过 */ }
  }
  return { dirs: dirsDone, files: filesDone };
}
function authStatus() {
  const out = [];
  for (const [platform, code] of Object.entries(PLATFORM_CODE)) {
    const dir = authWebDir(code);
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'guest.json'); } catch { /* 无目录 */ }
    out.push({ platform, code, count: files.length, logged: files.length > 0 });
  }
  return { home: authHome(), platforms: out };
}
// 清除登录态（保留 guest.json 游客凭证），返回删除文件数；platform 为空则清全部
function clearAuth(platform) {
  const codes = platform ? [PLATFORM_CODE[platform]].filter(Boolean) : Object.values(PLATFORM_CODE);
  let removed = 0;
  for (const code of codes) {
    const dir = authWebDir(code);
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json') || f === 'guest.json') continue;
        try { fs.unlinkSync(path.join(dir, f)); removed++; } catch { /* 忽略单个失败 */ }
      }
    } catch { /* 无目录 */ }
  }
  return removed;
}

// 真实采集：调用 OpenMediaCrawl 的 crawl --type search，读取 jsonl 归一化结果
// 输出路径：<out>/<平台代码>/search_item_<日期>.jsonl，每行是一个 Item（见引擎 src/core/schemas.ts）
async function collectReal(platform, keyword, maxItems) {
  const code = PLATFORM_CODE[platform];
  if (!code) throw new Error('采集引擎不支持该平台：' + platform);
  if (!SEARCH_OK.has(platform)) throw new Error('该平台暂无关键词搜索能力：' + platform);
  const outDir = path.join(__dirname, '..', 'data', 'raw');
  fs.mkdirSync(outDir, { recursive: true });
  const { stdout } = await runCli(['crawl', '--platform', code, '--type', 'search', '--keywords', keyword,
    '--max-items', String(maxItems || 30), '--save', 'jsonl', '--out', outDir, '--quiet']);
  // 引擎失败时以 JSON 输出 {"ok":false,"error":{...}}（如 AUTH_REQUIRED 登录过期），要抛出而不是当 0 条
  const out = (stdout || '').trim();
  if (out.startsWith('{')) {
    let res = null;
    try { res = JSON.parse(out); } catch { /* 非 JSON 输出则忽略 */ }
    if (res && res.ok === false) {
      throw new Error((res.error && (res.error.message || res.error.code)) || '采集失败');
    }
  }
  const platformDir = path.join(outDir, code);
  if (!fs.existsSync(platformDir)) return [];
  const files = fs.readdirSync(platformDir).filter(f => f.startsWith('search_item_') && f.endsWith('.jsonl')).sort().reverse();
  if (!files.length) return [];
  const raw = fs.readFileSync(path.join(platformDir, files[0]), 'utf8');
  return raw.trim().split('\n').filter(Boolean).map(line => {
    try {
      const o = JSON.parse(line);
      const content = [o.title, o.text].filter(Boolean).join(' ').trim();
      if (!content) return null;
      return {
        platform,
        author: (o.author && o.author.name) || '',
        content,
        contact: '',
        published_at: o.created_at || null,
        source_url: o.url || '',
      };
    } catch { return null; }
  }).filter(Boolean);
}

function collectDemo() { return DEMO; }

module.exports = { collectReal, collectDemo, cliReady, isLoggedIn, runCli, lockAuth, authStatus, clearAuth, DEMO, CLI, VENDOR, PLATFORM_CODE, SEARCH_OK };
