// 端到端自测 v2.0：覆盖鉴权、安全头、扫描去重、评分、脱敏、分类、触达、词库、设置、导出、看板、行业库、模型权重、平台、留资表单与异常校验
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
  console.log('\n=== 线索雷达 v2.0 端到端自测 ===\n');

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
  ok('状态接口', status.ok === true && status.version === '2.0', 'version ' + status.version);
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
  ok('CSV 导出', typeof csv === 'string' && csv.includes('平台') && csv.includes('意向分'));
  ok('CSV 不含完整手机号', typeof csv === 'string' && !/(?:^|\D)1[3-9]\d{9}(?:\D|$)/.test(csv.replace(/\uFEFF/g, '')));
  const jsonExp = await req('/api/export?format=json');
  ok('JSON 导出', jsonExp.total > 0 && Array.isArray(jsonExp.leads));
  ok('导出条数上限保护', jsonExp.leads.length <= 5000);
  const filtered = await req('/api/leads?minScore=80');
  ok('按意向筛选', filtered.leads.every(l => l.score >= 80));
  const byPlat = await req('/api/leads?platform=' + encodeURIComponent('抖音'));
  ok('按平台筛选', byPlat.leads.every(l => l.platform === '抖音'));
  const badStatusFilter = await req('/api/leads?status=' + encodeURIComponent('任意'));
  ok('非法状态筛选被拒', badStatusFilter.ok === false);
  const nf = await req('/api/does-not-exist');
  ok('未知接口返回 404', nf.ok === false);

  console.log('\n[10.5] v2.0 新功能');
  // 看板状态与线索详情
  const wonLead = (await req('/api/leads')).leads[1];
  const wonRes = await req('/api/leads/' + wonLead.id, jsonOpt('PATCH', { status: '已成交' }));
  ok('看板状态：已成交可流转', wonRes.ok === true);
  const giveUp = await req('/api/leads/' + wonLead.id, jsonOpt('PATCH', { status: '已放弃' }));
  ok('看板状态：已放弃可流转', giveUp.ok === true);
  const reopened = await req('/api/leads/' + wonLead.id, jsonOpt('PATCH', { status: '待触达' }));
  ok('放弃后可恢复待触达', reopened.ok === true);
  const tabReview = await req('/api/leads?tab=review');
  ok('触达中心待审核分组', tabReview.ok === true && tabReview.leads.every(l => l.status === '待触达' && l.message));
  const badTab = await req('/api/leads?tab=hack');
  ok('非法分组被拒', badTab.ok === false);
  const stats2 = await req('/api/stats');
  ok('趋势统计 7 天', Array.isArray(stats2.trend) && stats2.trend.length === 7);
  ok('漏斗统计字段齐全', stats2.funnel && ['scanned', 'matched', 'added', 'touched', 'replied', 'won'].every(k => typeof stats2.funnel[k] === 'number'));
  ok('最新高意向列表', Array.isArray(stats2.top) && stats2.top.length > 0);

  // 行业预设库
  const inds = await req('/api/industries');
  ok('行业预设库 20 个', inds.ok && inds.industries.filter(x => x.preset).length === 20, '共 ' + inds.industries.length + ' 个');
  ok('快捷行业包', Array.isArray(inds.packs) && inds.packs.length >= 4);
  const applyInd = await req('/api/industries/apply', jsonOpt('POST', { name: '宠物服务' }));
  ok('启用行业预设', applyInd.ok === true && applyInd.applied === 1);
  const kwAfterApply = await req('/api/keywords');
  const petKw = kwAfterApply.keywords.find(k => k.industry === '宠物服务');
  ok('行业预设写入词库并启用', !!petKw && petKw.enabled === 1 && petKw.include_kw.includes('宠物寄养'));
  const disInd = await req('/api/industries/disable', jsonOpt('POST', { name: '宠物服务' }));
  const kwAfterDis = await req('/api/keywords');
  ok('停用行业预设', disInd.ok === true && kwAfterDis.keywords.find(k => k.industry === '宠物服务').enabled === 0);
  await req('/api/keywords/' + petKw.id, { method: 'DELETE' });
  const badInd = await req('/api/industries/apply', jsonOpt('POST', { name: '不存在的行业XYZ' }));
  ok('非法行业预设被拒', badInd.ok === false);

  // 平台接入
  const plats = await req('/api/platforms');
  ok('平台接入列表 8 个', plats.ok && plats.platforms.length === 8);
  ok('平台能力标注真实', plats.platforms.some(p => p.name === '抖音' && p.searchable === true) && plats.platforms.some(p => p.name === '知乎' && p.searchable === false));
  ok('平台返回登录命令', plats.platforms.find(p => p.name === '小红书').loginCmd === './login.sh xhs');

  // 意向模型权重
  const sc0 = await req('/api/scoring');
  ok('读取模型权重', sc0.ok && sc0.weights.kw === 35 && sc0.weights.contact === 15);
  const badW = await req('/api/scoring', jsonOpt('PUT', { weights: { kw: 50, intent: 50, time: 50, contact: 50 } }));
  ok('权重和不为 100 被拒', badW.ok === false);
  const badW2 = await req('/api/scoring', jsonOpt('PUT', { weights: { kw: -1, intent: 31, time: 20, contact: 15 } }));
  ok('负权重被拒', badW2.ok === false);
  const putW = await req('/api/scoring', jsonOpt('PUT', { weights: { kw: 20, intent: 40, time: 20, contact: 20 } }));
  ok('保存新权重', putW.ok === true && putW.weights.intent === 40);
  const rescore = await req('/api/scoring/rescore', jsonOpt('POST', {}));
  ok('重算存量线索', rescore.ok === true && rescore.rescored > 0, '重算 ' + rescore.rescored + ' 条');
  await req('/api/scoring', jsonOpt('PUT', { weights: { kw: 35, intent: 30, time: 20, contact: 15 } }));
  await req('/api/scoring/rescore', jsonOpt('POST', {}));
  ok('恢复默认权重', (await req('/api/scoring')).weights.kw === 35);

  // 话术模板与批量话术
  const tpls = await req('/api/draft/templates');
  ok('话术模板列表', tpls.ok && tpls.templates.length === 3);
  const bd = await req('/api/drafts/batch', jsonOpt('POST', { minScore: 80 }));
  ok('批量生成话术', bd.ok === true && bd.count >= 1, '生成 ' + bd.count + ' 条');
  const reviewList = await req('/api/leads?tab=review');
  ok('批量话术进入待审核', reviewList.total >= bd.count);

  // 自动化规则：多时段 + 过滤规则
  const putRule = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: false, times: ['08:30', '13:30', '20:00'], maxItems: 25, platforms: ['抖音', '小红书'], keyword: '' }, rules: { excludeAds: true } }));
  ok('保存多时段自动任务', putRule.ok === true && putRule.autoScan.times.length === 3 && putRule.autoScan.maxItems === 25);
  const badTimes = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: false, times: ['08:30', '99:99'], platforms: ['抖音'] } }));
  ok('非法时段被拒', badTimes.ok === false);
  const badMax = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: false, times: ['08:30'], maxItems: 0, platforms: ['抖音'] } }));
  ok('非法采集上限被拒', badMax.ok === false);
  const putRules = await req('/api/settings', jsonOpt('PUT', { rules: { excludeAds: false } }));
  ok('保存过滤规则', putRules.ok === true && putRules.rules.excludeAds === false);
  await req('/api/settings', jsonOpt('PUT', { rules: { excludeAds: true }, autoScan: { enabled: false, times: ['09:00'], maxItems: 30, platforms: ['抖音', '小红书'], keyword: '' } }));
  ok('恢复默认自动化规则', (await req('/api/settings')).autoScan.times[0] === '09:00');

  // 留资表单（公开接口无需登录）
  const form0 = await req('/api/form');
  ok('读取表单配置', form0.ok && form0.form && form0.form.title);
  const savedForm = form0.form;
  const putForm = await req('/api/form', jsonOpt('PUT', { title: '自测表单标题', subtitle: '自测说明', industries: ['物流运输', '其他'], enabled: true }));
  ok('保存表单配置', putForm.ok === true && putForm.form.title === '自测表单标题');
  const pubForm = await fetch(BASE + '/api/public/form').then(r => r.json());
  ok('公开表单配置无需登录', pubForm.ok === true && pubForm.title === '自测表单标题' && pubForm.industries.length === 2);
  const fpage = await fetch(BASE + '/f');
  const fhtml = await fpage.text();
  ok('公开表单页可访问', fpage.status === 200 && fhtml.includes('需求登记') && (fpage.headers.get('content-security-policy') || '').includes("script-src 'self'"));
  const fjs = await fetch(BASE + '/static/form.js');
  ok('公开表单脚本可访问', fjs.status === 200);
  const fb = await fetch(BASE + '/api/public/lead', jsonOpt('POST', { name: '自测客户', phone: '13912345678', industry: '物流运输', demand: '自测需求：广州到全国零担物流，每月20车，求报价', pref: '电话' }));
  const fbd = await fb.json();
  ok('公开提交留资成功', fb.status === 200 && fbd.ok === true);
  const fList = await req('/api/leads?platform=' + encodeURIComponent('留资表单'));
  const formLead = fList.leads.find(l => l.content.includes('自测需求'));
  ok('留资自动进入线索池', !!formLead && formLead.status === '待触达' && formLead.channel === '留资表单');
  ok('留资手机号脱敏', !!formLead && formLead.contact === '139****5678' && !/1[3-9]\d{9}/.test(JSON.stringify(formLead)));
  ok('留资姓名脱敏', !!formLead && formLead.author === '自**');
  ok('留资四维求和正确', !!formLead && formLead.score === formLead.score_kw + formLead.score_intent + formLead.score_time + formLead.score_contact && formLead.score_contact === 15);
  const dupF = await fetch(BASE + '/api/public/lead', jsonOpt('POST', { name: '自测客户', phone: '13912345678', industry: '物流运输', demand: '自测需求：广州到全国零担物流，每月20车，求报价', pref: '电话' })).then(r => r.json());
  const fList2 = await req('/api/leads?platform=' + encodeURIComponent('留资表单'));
  ok('留资重复提交去重', dupF.ok === true && fList2.leads.filter(l => l.content.includes('自测需求')).length === 1);
  const badPhone = await fetch(BASE + '/api/public/lead', jsonOpt('POST', { name: '甲', phone: '12345', demand: '测试需求' }));
  ok('留资非法手机号被拒', badPhone.status === 400);
  const honeypot = await fetch(BASE + '/api/public/lead', jsonOpt('POST', { name: '机器人', phone: '13900001111', demand: '垃圾广告内容', website: 'http://spam.example' }));
  const hpList = await req('/api/leads?q=' + encodeURIComponent('垃圾广告内容'));
  ok('蜜罐字段拦截机器人', honeypot.status === 200 && hpList.total === 0);
  await req('/api/form', jsonOpt('PUT', { title: savedForm.title, subtitle: savedForm.subtitle, industries: savedForm.industries, enabled: savedForm.enabled }));
  ok('恢复表单配置', (await req('/api/form')).form.title === savedForm.title);
  if (formLead) {
    const delF = await req('/api/leads/' + formLead.id, { method: 'DELETE' });
    ok('删除测试留资线索', delF.ok === true);
  }

  // 导出三格式与筛选
  const xr = await fetch(BASE + '/api/export?format=xlsx', { headers: { Cookie: cookie } });
  const xbuf = Buffer.from(await xr.arrayBuffer());
  ok('XLSX 导出返回工作簿', xr.status === 200 && (xr.headers.get('content-type') || '').includes('spreadsheetml') && xbuf.length > 1500 && xbuf[0] === 0x50 && xbuf[1] === 0x4b, xbuf.length + ' 字节');
  ok('XLSX 不含完整手机号', !/(?:^|\D)1[3-9]\d{9}(?:\D|$)/.test(xbuf.toString('utf8')));
  const prev = await req('/api/export/preview?minScore=80');
  ok('导出预览条数', prev.ok && typeof prev.count === 'number' && prev.count >= 0);
  const csvFiltered = await req('/api/export?format=csv&status=' + encodeURIComponent('已放弃'));
  ok('导出按状态筛选', typeof csvFiltered === 'string' && !csvFiltered.includes('待触达'));
  const badExp = await req('/api/export?format=csv&status=' + encodeURIComponent('不存在'));
  ok('导出非法状态被拒', badExp.ok === false);
  const runsCsv = await req('/api/runs/export');
  ok('运行日志导出', typeof runsCsv === 'string' && runsCsv.includes('platforms') && runsCsv.includes('scanned'));

  console.log('\n[10.6] 地区（省/市）识别、扫描与筛选');
  const rg = require('./src/regions');
  ok('地区词库识别城市名', rg.classifyRegion('广州白云区厂房装修') === '广州' && rg.classifyRegion('深圳宝安找货车') === '深圳');
  ok('无地名时返回空地区', rg.classifyRegion('纯文字没有地方') === '');
  ok('地区词拼接并去重', rg.withRegion('厂房装修', '广州') === '广州 厂房装修' && rg.withRegion('广州 厂房装修', '广州') === '广州 厂房装修');
  const regs = await req('/api/regions');
  ok('地区选项接口返回', regs.ok === true && Array.isArray(regs.options) && regs.options.includes('广州') && regs.options.includes('深圳'), (regs.options || []).length + ' 个选项');
  const scanGz = await req('/api/scan', jsonOpt('POST', { platforms: ['抖音', '小红书'], keyword: '厂房装修', region: '广州', maxItems: 20 }));
  ok('带地区扫描成功', scanGz.ok === true && scanGz.region === '广州' && scanGz.matched >= 1, '匹配 ' + (scanGz.matched || 0) + ' 条，新增 ' + (scanGz.added || 0) + ' 条');
  const runLog = await req('/api/runs');
  ok('扫描日志记录地区', (runLog.runs && runLog.runs[0] && String(runLog.runs[0].note || '').includes('地区：广州')) === true);
  const gzLeads = await req('/api/leads?region=' + encodeURIComponent('广州'));
  ok('扫描线索带地区标签', gzLeads.leads.length >= 1 && gzLeads.leads.every(l => l.region === '广州'), gzLeads.total + ' 条');
  const szLeads = await req('/api/leads?region=' + encodeURIComponent('深圳'));
  ok('地区筛选互不串数据', szLeads.leads.every(l => l.region === '深圳'));
  const prevGz = await req('/api/export/preview?region=' + encodeURIComponent('广州'));
  ok('导出预览支持地区筛选', prevGz.ok === true && prevGz.count === gzLeads.total && (prevGz.regions || []).includes('广州'), 'count=' + prevGz.count);
  const gzCsv = await req('/api/export?format=csv&region=' + encodeURIComponent('广州'));
  const gzLines = String(gzCsv).replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  ok('导出的 CSV 含地区列且按地区过滤', gzLines[0].includes('地区') && gzLines.length === gzLeads.total + 1, (gzLines.length - 1) + ' 行数据');
  const stRegion = await req('/api/stats');
  ok('统计含地区分布', Array.isArray(stRegion.byRegion) && stRegion.byRegion.some(x => x.region === '广州' && x.c >= 1));
  const putRegion = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: false, times: ['09:00'], maxItems: 30, platforms: ['抖音', '小红书'], keyword: '', region: '深圳' } }));
  ok('自动任务可保存地区', putRegion.ok === true && putRegion.autoScan.region === '深圳');
  const restoreRegion = await req('/api/settings', jsonOpt('PUT', { autoScan: { enabled: false, times: ['09:00'], maxItems: 30, platforms: ['抖音', '小红书'], keyword: '', region: '' } }));
  ok('自动任务地区可清空', restoreRegion.ok === true && restoreRegion.autoScan.region === '');
  ok('留资表单自动识别地区', !!formLead && formLead.region === '广州', formLead && formLead.region);
  const formRg = await fetch(BASE + '/api/public/lead', jsonOpt('POST', { name: '地区客户', phone: '13912340001', industry: '物流运输', demand: '在佛山找仓储配送合作', region: '佛山', pref: '电话' })).then(r => r.json());
  const rgLead = (await req('/api/leads?region=' + encodeURIComponent('佛山'))).leads.find(l => l.content.includes('佛山找仓储'));
  ok('留资提交带地区字段入库', formRg.ok === true && !!rgLead && rgLead.region === '佛山');
  if (rgLead) await req('/api/leads/' + rgLead.id, { method: 'DELETE' });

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
