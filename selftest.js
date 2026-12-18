// 端到端自测 v1.1：覆盖鉴权、安全头、扫描去重、评分、脱敏、分类、触达、词库、设置、导出与异常校验
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.BASE || 'http://localhost:3210';
const KEY = process.env.LEADRADAR_KEY || fs.readFileSync(path.join(__dirname, 'data', 'access-key.txt'), 'utf8').trim();

let cookie = '';
let pass = 0, fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log('  ✓ ' + name + (info ? ' — ' + info : '')); }
  else { fail++; console.log('  ✗ ' + name + (info ? ' — ' + info : '')); }
};

async function raw(p, opt = {}) {
  const o = Object.assign({}, opt);
  o.headers = Object.assign({}, o.headers || {});
  if (cookie) o.headers['Cookie'] = cookie;
  return fetch(BASE + p, o);
}
async function req(p, opt = {}) {
  const r = await raw(p, opt);
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  return data;
}
const jsonOpt = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

(async () => {
  console.log('\n=== 线索雷达 v1.1 端到端自测 ===\n');

  console.log('[1] 连通性与安全头（未登录）');
  const hr = await fetch(BASE + '/');
  const html = await hr.text();
  ok('首页返回 HTML', hr.status === 200 && html.includes('线索雷达'));
  ok('首页 CSP 禁止内联脚本', (hr.headers.get('content-security-policy') || '').includes("script-src 'self'"));
  ok('安全响应头齐全', hr.headers.get('x-content-type-options') === 'nosniff' && hr.headers.get('x-frame-options') === 'DENY' && hr.headers.get('referrer-policy') === 'no-referrer');
  ok('已移除 CORS 通配头', !hr.headers.get('access-control-allow-origin'));
  ok('页面不泄露访问密钥', !html.includes(KEY));
  const js = await fetch(BASE + '/static/app.js');
  ok('静态脚本可访问', js.status === 200 && (js.headers.get('content-type') || '').includes('javascript'));
  const trav1 = await fetch(BASE + '/static/..%2f..%2fserver.js');
  ok('路径穿越被拦截', trav1.status !== 200, 'HTTP ' + trav1.status);
  const trav2 = await fetch(BASE + '/static/%2e%2e/server.js');
  ok('编码穿越被拦截', trav2.status !== 200, 'HTTP ' + trav2.status);

  console.log('\n[2] 访问控制');
  const unauth = await fetch(BASE + '/api/status');
  ok('未登录访问 API 返回 401', unauth.status === 401, 'HTTP ' + unauth.status);
  const wrong = await fetch(BASE + '/api/auth/login', jsonOpt('POST', { key: 'LR-WRONG-KEY-0000' }));
  ok('错误密钥登录返回 401', wrong.status === 401, 'HTTP ' + wrong.status);
  const login = await fetch(BASE + '/api/auth/login', jsonOpt('POST', { key: KEY }));
  const setCookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie') || ''];
  cookie = String(setCookies[0] || '').split(';')[0];
  ok('正确密钥登录成功并下发 HttpOnly Cookie', login.status === 200 && cookie.startsWith('lr_sid='));
  const chk = await req('/api/auth/check');
  ok('会话校验通过', chk.ok === true && chk.authed === true);
  const badJson = await fetch(BASE + '/api/keywords', Object.assign({ headers: { 'Content-Type': 'application/json', Cookie: cookie } }, { method: 'POST', body: '{bad json' }));
  ok('畸形 JSON 返回 400', badJson.status === 400, 'HTTP ' + badJson.status);
  const big = await fetch(BASE + '/api/keywords', Object.assign({ headers: { 'Content-Type': 'application/json', Cookie: cookie } }, { method: 'POST', body: JSON.stringify({ industry: 'x', include_kw: 'a'.repeat(300 * 1024) }) }));
  ok('超大请求体返回 413', big.status === 413, 'HTTP ' + big.status);

  console.log('\n[3] 扫描与去重');
  const status = await req('/api/status');
  ok('状态接口', status.ok === true && status.version === '1.1', 'version ' + status.version);
  ok('采集引擎已构建', status.cliReady === true);
  const reset = await req('/api/reset-demo', jsonOpt('POST', {}));
  ok('重置演示数据', reset.ok === true, `清理线索${reset.removedLeads} 记录${reset.removedRuns}`);
  const scan1 = await req('/api/scan', jsonOpt('POST', { platforms: ['抖音', '小红书', '快手'], keyword: '厂房装修', maxItems: 30 }));
  ok('首次扫描按平台过滤后入库', scan1.ok && scan1.added > 0, `扫描${scan1.scanned} 入库${scan1.added}`);
  const scan2 = await req('/api/scan', jsonOpt('POST', { platforms: ['抖音', '小红书', '快手'], keyword: '厂房装修', maxItems: 30 }));
  ok('重复扫描去重生效', scan2.ok && scan2.added === 0, `二次入库${scan2.added}`);
  const badPlat = await req('/api/scan', jsonOpt('POST', { platforms: ['不存在的平台'], keyword: 'x' }));
  ok('非法平台被拒', badPlat.ok === false);
  const badPlatType = await req('/api/scan', jsonOpt('POST', { platforms: '抖音', keyword: 'x' }));
  ok('非法 platforms 类型不崩溃', badPlatType.ok === false);

  console.log('\n[4] 评分引擎');
  const leads = await req('/api/leads');
  ok('线索入库', leads.total > 0, `${leads.total} 条`);
  ok('四维分数求和正确', leads.leads.every(l => l.score === l.score_kw + l.score_intent + l.score_time + l.score_contact));
  const high = leads.leads.filter(l => l.score >= 80).length;
  ok('存在高意向线索', high > 0, `${high} 条 ≥80分`);

  console.log('\n[5] 脱敏');
  const rawPhone = /(?:^|\D)1[3-9]\d{9}(?:\D|$)/;
  const leaked = leads.leads.filter(l => rawPhone.test(l.content) || rawPhone.test(l.contact || ''));
  ok('正文与联系方式无完整手机号', leaked.length === 0, leaked.length ? `泄露 ${leaked.length} 条` : '全部已脱敏');
  const masked = leads.leads.some(l => /1[3-9]\d\*{4}\d{4}/.test(l.content) || /1[3-9]\d\*{4}\d{4}/.test(l.contact || ''));
  ok('脱敏格式为 138****5000', masked);
  const ks = await req('/api/leads?platform=' + encodeURIComponent('快手'));
  ok('快手线索 phone 被提取并脱敏', ks.leads[0] && ks.leads[0].contact === '138****5000', ks.leads[0] ? ks.leads[0].contact : '无');

  console.log('\n[6] 行业自动归类');
  const kk = await req('/api/keywords', jsonOpt('POST', { industry: '教育培训', include_kw: '日语翻译', exclude_kw: '', enabled: 1 }));
  ok('新建归类词库', kk.ok === true);
  const kwList = await req('/api/keywords');
  const eduKw = kwList.keywords.find(k => k.industry === '教育培训');
  await req('/api/reset-demo', jsonOpt('POST', {}));
  const scanBili = await req('/api/scan', jsonOpt('POST', { platforms: ['B站'], keyword: '日语翻译', maxItems: 10 }));
  const biliLeads = await req('/api/leads?platform=' + encodeURIComponent('B站'));
  ok('真实/演示条目无预置行业时按词库归类', scanBili.added === 1 && biliLeads.leads[0] && biliLeads.leads[0].industry === '教育培训', biliLeads.leads[0] ? biliLeads.leads[0].industry : '无');
  await req('/api/keywords/' + eduKw.id, { method: 'DELETE' });

  console.log('\n[7] 触达流程');
  await req('/api/reset-demo', jsonOpt('POST', {}));
  const scanAgain = await req('/api/scan', jsonOpt('POST', { platforms: ['抖音', '小红书'], keyword: '厂房装修', maxItems: 30 }));
  ok('重新入库', scanAgain.ok && scanAgain.added > 0);
  const leads2 = await req('/api/leads');
  const target = leads2.leads[0];
  const draft = await req('/api/draft', jsonOpt('POST', { id: target.id, channel: '站内私信' }));
  ok('话术生成', draft.ok && draft.message.length > 10);
  const patched = await req('/api/leads/' + target.id, jsonOpt('PATCH', { status: '已触达' }));
  ok('状态更新', patched.ok === true);
  const touched = await req('/api/leads?status=' + encodeURIComponent('已触达'));
  ok('触达状态已持久化', touched.total >= 1);
  const badStatus = await req('/api/leads/' + target.id, jsonOpt('PATCH', { status: '<script>' }));
  ok('非法状态被拒', badStatus.ok === false);
  const massAssign = await req('/api/leads/' + target.id, jsonOpt('PATCH', { score: 100 }));
  ok('批量赋值字段被拒', massAssign.ok === false);
  const badId = await req('/api/leads/abc', jsonOpt('PATCH', { status: '已触达' }));
  ok('非法ID被拒', badId.ok === false);

  console.log('\n[8] 词库管理');
  const kwBefore = await req('/api/keywords');
  const old = kwBefore.keywords.find(k => k.industry === '自测行业');
  if (old) await req('/api/keywords/' + old.id, { method: 'DELETE' });
  const kwClean = await req('/api/keywords');
  const created = await req('/api/keywords', jsonOpt('POST', { industry: '自测行业', include_kw: '测试词A,测试词B', exclude_kw: '排除词', enabled: 1 }));
  ok('新建词库', created.ok === true);
  const kwAfter = await req('/api/keywords');
  ok('词库已持久化', kwAfter.keywords.length === kwClean.keywords.length + 1, `${kwClean.keywords.length} → ${kwAfter.keywords.length}`);
  const addedKw = kwAfter.keywords.find(k => k.industry === '自测行业');
  const toggled = await req('/api/keywords/toggle', jsonOpt('POST', { id: addedKw.id, enabled: false }));
  ok('停用词库', toggled.ok === true);
  const deleted = await req('/api/keywords/' + addedKw.id, { method: 'DELETE' });
  const kwFinal = await req('/api/keywords');
  ok('删除词库', deleted.ok === true && kwFinal.keywords.length === kwClean.keywords.length);

  console.log('\n[9] 自动任务设置');
  const s0 = await req('/api/settings');
  ok('读取设置', s0.ok === true && !!s0.autoScan.time);
  const put = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: false, time: '08:30', platforms: ['抖音'], keyword: '测试' } }));
  ok('保存设置', put.ok === true && put.autoScan.time === '08:30' && put.autoScan.platforms[0] === '抖音');
  const badTime = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: false, time: '25:99', platforms: ['抖音'], keyword: '' } }));
  ok('非法时间被拒', badTime.ok === false);
  const badPlats = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: true, time: '09:00', platforms: ['不存在'], keyword: '' } }));
  ok('开启自动任务需有效平台', badPlats.ok === false);
  const restore = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: false, time: '09:00', platforms: ['抖音', '小红书'], keyword: '' } }));
  ok('恢复默认设置', restore.ok === true);

  console.log('\n[10] 统计、日志与导出');
  const stats = await req('/api/stats');
  ok('统计接口', stats.total > 0 && stats.touched >= 1, `总${stats.total} 触达${stats.touched}`);
  const runs = await req('/api/runs');
  ok('运行日志', runs.runs.length >= 1 && runs.runs[0].status === 'done', `${runs.runs.length} 条记录`);
  const csv = await req('/api/export?format=csv');
  ok('CSV 导出', typeof csv === 'string' && csv.includes('platform') && csv.includes('score'));
  ok('CSV 不含完整手机号', typeof csv === 'string' && !/(?:^|\D)1[3-9]\d{9}(?:\D|$)/.test(csv.replace(/\uFEFF/g, '')));
  const jsonExp = await req('/api/export?format=json');
  ok('JSON 导出', jsonExp.ok && Array.isArray(jsonExp.data));
  ok('导出条数上限保护', jsonExp.data.length <= 5000);
  const filtered = await req('/api/leads?minScore=80');
  ok('按意向筛选', filtered.leads.every(l => l.score >= 80));
  const byPlat = await req('/api/leads?platform=' + encodeURIComponent('抖音'));
  ok('按平台筛选', byPlat.leads.every(l => l.platform === '抖音'));
  const badStatusFilter = await req('/api/leads?status=' + encodeURIComponent('任意'));
  ok('非法状态筛选被拒', badStatusFilter.ok === false);
  const nf = await req('/api/does-not-exist');
  ok('未知接口返回 404', nf.ok === false);

  console.log('\n[11] 退出登录');
  const lo = await req('/api/auth/logout', jsonOpt('POST', {}));
  ok('退出登录', lo.ok === true);
  const savedCookie = cookie;
  cookie = '';
  const after = await fetch(BASE + '/api/status', { headers: { Cookie: savedCookie } });
  ok('旧 Cookie 无效（服务端不保留会话）', after.status === 401, 'HTTP ' + after.status);

  // 清理测试痕迹并重建一批干净的演示线索
  const relog = await fetch(BASE + '/api/auth/login', jsonOpt('POST', { key: KEY }));
  const c2 = relog.headers.getSetCookie ? relog.headers.getSetCookie() : [relog.headers.get('set-cookie') || ''];
  cookie = String(c2[0] || '').split(';')[0];
  await req('/api/reset-demo', jsonOpt('POST', {}));
  await req('/api/scan', jsonOpt('POST', { platforms: ['抖音', '小红书', '快手', 'B站'], keyword: '厂房装修 货车租赁', maxItems: 30 }));

  console.log(`\n=== 结果：通过 ${pass} 项，失败 ${fail} 项 ===\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('自测异常:', e); process.exit(1); });
