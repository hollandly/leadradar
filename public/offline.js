/* 线索雷达 LeadRadar · GitHub Pages 静态版数据层
 * 后端不可达时由 app.js 调用：读取 build-snapshot.js 注入的 window.LR_SNAPSHOT，
 * 把状态保存在本机浏览器 localStorage（不联网、不上传），所有改动仅对本机生效。 */
'use strict';

(function () {
  var KEY = 'lr_offline_state_v1';
  var SNAP = window.LR_SNAPSHOT || null;
  var mem = null;

  var STATUSES = ['待触达', '已触达', '已回复', '已成交', '已放弃'];
  var CHANNELS = ['站内私信', '留资表单', '导出线索'];
  var TPL_IDS = ['friendly', 'direct', 'expert'];
  var EXP_COLS = ['platform', 'author', 'contact', 'content', 'industry', 'region', 'keywords', 'score', 'score_kw', 'score_intent', 'score_time', 'score_contact', 'confidence', 'channel', 'status', 'message', 'source_url', 'collected_at', 'published_at', 'touched_at'];
  var EXP_HEAD = ['平台', '作者', '联系方式', '需求内容', '行业', '地区', '命中关键词', '意向分', '关键词分', '需求分', '时效分', '联系方式分', '置信度', '触达通道', '状态', '话术', '来源链接', '采集时间', '发布时间', '首次触达时间'];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function nowLocal() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function num(n) { return Number(n) || 0; }
  function clean(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || 200); }
  function err(msg, status) { var e = new Error(msg); e.status = status || 400; return e; }

  function readStore() {
    if (mem) return mem;
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) {
        var o = JSON.parse(raw);
        if (o && o.build === SNAP.build && Array.isArray(o.leads)) { mem = o; return mem; }
      }
    } catch (e) { /* ignore */ }
    mem = seed();
    save();
    return mem;
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch (e) { /* 隐私模式：仅内存 */ }
  }
  function seed() {
    var leads = (SNAP.leads && SNAP.leads.leads) || [];
    var runs = (SNAP.runs && SNAP.runs.runs) || [];
    var kws = (SNAP.keywords && SNAP.keywords.keywords) || [];
    var maxLead = leads.reduce(function (m, x) { return Math.max(m, num(x.id)); }, 0);
    var maxKw = kws.reduce(function (m, x) { return Math.max(m, num(x.id)); }, 0);
    var maxRun = runs.reduce(function (m, x) { return Math.max(m, num(x.id)); }, 0);
    return {
      build: SNAP.build,
      leads: JSON.parse(JSON.stringify(leads)),
      runs: JSON.parse(JSON.stringify(runs)),
      kws: JSON.parse(JSON.stringify(kws)),
      weights: Object.assign({ kw: 35, intent: 30, time: 20, contact: 15 }, (SNAP.scoring && SNAP.scoring.weights) || {}),
      rules: Object.assign({ excludeAds: true }, (SNAP.settings && SNAP.settings.rules) || {}),
      autoScan: Object.assign({ enabled: false, time: '09:00', times: ['09:00'], maxItems: 30, platforms: ['抖音', '小红书'], keyword: '' }, (SNAP.settings && SNAP.settings.autoScan) || {}),
      lastAutoScanDate: (SNAP.settings && SNAP.settings.lastAutoScanDate) || null,
      form: Object.assign({ title: '获取专属方案与报价', subtitle: '留下需求，我们会在 24 小时内联系您', industries: ['其他'], enabled: true }, (SNAP.form && SNAP.form.form) || {}),
      seq: { lead: maxLead + 1, kw: maxKw + 1, run: maxRun + 1 },
    };
  }

  function todayStr() { return ymd(new Date()); }

  /* ---------- 统计 ---------- */
  function stats() {
    var leads = readStore().leads, runs = readStore().runs;
    var total = leads.length;
    var high = leads.filter(function (l) { return num(l.score) >= 80; }).length;
    var touched = leads.filter(function (l) { return ['已触达', '已回复', '已成交'].indexOf(l.status) >= 0; }).length;
    var replied = leads.filter(function (l) { return ['已回复', '已成交'].indexOf(l.status) >= 0; }).length;
    var won = leads.filter(function (l) { return l.status === '已成交'; }).length;
    var discarded = leads.filter(function (l) { return l.status === '已放弃'; }).length;
    var byPlatform = {}, byIndustry = {}, byRegion = {};
    leads.forEach(function (l) {
      byPlatform[l.platform] = (byPlatform[l.platform] || 0) + 1;
      byIndustry[l.industry] = (byIndustry[l.industry] || 0) + 1;
      if (l.region) byRegion[l.region] = (byRegion[l.region] || 0) + 1;
    });
    function toList(obj, key, limit) {
      return Object.keys(obj).map(function (k) { var o = {}; o[key] = k || '未分类'; o.c = obj[k]; return o; })
        .sort(function (a, b) { return b.c - a.c; }).slice(0, limit || 99);
    }
    var trend = [];
    var now = new Date();
    for (var i = 6; i >= 0; i--) {
      var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      var day = ymd(d);
      var found = leads.filter(function (l) { return String(l.collected_at || '').slice(0, 10) === day; }).length;
      var tch = leads.filter(function (l) { return String(l.touched_at || '').slice(0, 10) === day; }).length;
      trend.push({ d: day.slice(5), found: found, touched: tch });
    }
    var scanned = runs.reduce(function (a, r) { return a + num(r.scanned); }, 0);
    var matched = runs.reduce(function (a, r) { return a + num(r.matched); }, 0);
    var top = leads.slice().sort(function (a, b) { return num(b.score) - num(a.score) || String(b.collected_at).localeCompare(String(a.collected_at)); }).slice(0, 5)
      .map(function (l) { return { id: l.id, platform: l.platform, author: l.author, content: l.content, industry: l.industry, score: l.score, status: l.status, channel: l.channel }; });
    return {
      ok: true, total: total, high: high, touched: touched, replied: replied, won: won, discarded: discarded,
      byPlatform: toList(byPlatform, 'platform'), byIndustry: toList(byIndustry, 'industry', 8), byRegion: toList(byRegion, 'region', 12),
      trend: trend, funnel: { scanned: scanned, matched: matched, added: total, touched: touched, replied: replied, won: won }, top: top,
    };
  }

  /* ---------- 线索 ---------- */
  function filterLeads(q, forExport) {
    var leads = readStore().leads.slice();
    var TAB = {
      review: function (l) { return l.status === '待触达' && !!l.message; },
      todo: function (l) { return l.status === '待触达' && !l.message; },
      sent: function (l) { return l.status === '已触达'; },
      replied: function (l) { return l.status === '已回复'; },
      won: function (l) { return l.status === '已成交'; },
      discarded: function (l) { return l.status === '已放弃'; },
    };
    var platform = clean(q.platform, 20), industry = clean(q.industry, 30), status = q.get('status'), tab = q.get('tab'), channel = q.get('channel');
    if (status && STATUSES.indexOf(status) < 0) throw err('无效状态');
    if (tab && !TAB[tab]) throw err('无效分组');
    if (channel && CHANNELS.indexOf(channel) < 0) throw err('无效通道');
    var region = clean(q.get('region'), 30);
    var ms = q.get('minScore');
    ms = ms !== null && ms !== '' && isFinite(Number(ms)) ? Number(ms) : null;
    var days = Number(q.get('days'));
    var since = isFinite(days) && days >= 1 && days <= 365 ? ymd(new Date(Date.now() - Math.round(days) * 86400000)) : null;
    var kw = clean(q.get('q'), 50).toLowerCase();
    leads = leads.filter(function (l) {
      if (platform && l.platform !== platform) return false;
      if (industry && l.industry !== industry) return false;
      if (region && l.region !== region) return false;
      if (status && l.status !== status) return false;
      if (channel && l.channel !== channel) return false;
      if (tab && !TAB[tab](l)) return false;
      if (ms !== null && num(l.score) < ms) return false;
      if (since && String(l.collected_at || '').slice(0, 10) < since) return false;
      if (kw) {
        var hay = (String(l.content || '') + '\n' + String(l.keywords || '') + '\n' + String(l.author || '')).toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      return true;
    });
    leads.sort(function (a, b) { return num(b.score) - num(a.score) || String(b.collected_at).localeCompare(String(a.collected_at)); });
    return forExport ? leads.slice(0, 5000) : leads.slice(0, 500);
  }

  /* ---------- 话术（与服务端同一套模板） ---------- */
  function formUrl() {
    var base = location.origin + location.pathname.replace(/[^/]*$/, '');
    return base + 'form.html';
  }
  function buildDraft(lead, templateId, channel) {
    var snippet = String(lead.content || '').replace(/\s+/g, ' ').replace(/^【留资表单】[^｜]*｜/, '').slice(0, 28);
    var tpl = TPL_IDS.indexOf(templateId) >= 0 ? templateId : 'friendly';
    if (channel === '留资表单') {
      return '您好，看到您在找「' + snippet + '」。方便的话填一下我们的需求登记表（约 1 分钟），我按您的情况出一份方案和报价：' + formUrl();
    }
    if (tpl === 'direct') return '您好，看到您的需求「' + snippet + '」。我们可以按您的量给到实在报价，先发一份方案和价格给您对比，不合适也没关系。';
    if (tpl === 'expert') return '您好，关注到您在找「' + snippet + '」。我们做过同类项目，可先提供方案清单与预算测算，您留个联系方式，我把资料发您。';
    return '您好，看到您在找「' + snippet + '」，我们正好做这块，有现成案例和报价单，方便的话我发您参考一下？';
  }
  function findLead(id) {
    var l = readStore().leads.find(function (x) { return num(x.id) === num(id); });
    if (!l) throw err('线索不存在', 404);
    return l;
  }

  /* ---------- 导出 ---------- */
  function csvCell(v) {
    var s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function exportData(path) {
    var u = new URL(path, location.origin);
    var fmt = u.searchParams.get('format');
    fmt = fmt === 'json' || fmt === 'xlsx' ? fmt : 'csv';
    var rows = filterLeads(u.searchParams, true);
    var stamp = todayStr();
    if (u.pathname === '/api/runs/export') {
      var cols = ['id', 'started_at', 'platforms', 'scanned', 'matched', 'added', 'status', 'note'];
      var csv = '\uFEFF' + cols.join(',') + '\r\n' + readStore().runs.map(function (r) { return cols.map(function (c) { return csvCell(r[c]); }).join(','); }).join('\r\n');
      return { blob: new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename: 'runs.csv' };
    }
    if (fmt === 'json') {
      var body = JSON.stringify({ exported_at: nowLocal(), total: rows.length, leads: rows, offline: true }, null, 2);
      return { blob: new Blob([body], { type: 'application/json;charset=utf-8' }), filename: 'leads-' + stamp + '.json' };
    }
    var lines = rows.map(function (row) { return EXP_COLS.map(function (c) { return csvCell(row[c]); }).join(','); });
    var out = '\uFEFF' + EXP_HEAD.join(',') + '\r\n' + lines.join('\r\n');
    return { blob: new Blob([out], { type: 'text/csv;charset=utf-8' }), filename: 'leads-' + stamp + '.csv' };
  }

  /* ---------- 行业 / 关键词 ---------- */
  function industriesPayload() {
    var st = readStore();
    var presetNames = {};
    var counts = {};
    st.leads.forEach(function (l) { counts[l.industry] = (counts[l.industry] || 0) + 1; });
    var list = ((SNAP.industries && SNAP.industries.industries) || []).filter(function (p) { return p.preset; }).map(function (p) {
      var k = st.kws.find(function (x) { return x.industry === p.name; });
      presetNames[p.name] = 1;
      return Object.assign({}, p, { enabled: !!(k && k.enabled), hasKw: !!k, leadCount: counts[p.name] || 0, preset: true });
    });
    st.kws.forEach(function (k) {
      if (presetNames[k.industry]) return;
      list.push({ icon: (k.industry || '自').slice(0, 1), name: k.industry, include_kw: k.include_kw, exclude_kw: k.exclude_kw || '', enabled: !!k.enabled, hasKw: true, leadCount: counts[k.industry] || 0, preset: false });
    });
    return { ok: true, industries: list, packs: (SNAP.industries && SNAP.industries.packs) || [] };
  }

  /* ---------- 路由 ---------- */
  function route(p, method, q, b) {
    var st, m;
    if (p === '/api/auth/check') return { ok: true, authed: true, offline: true };
    if (p === '/api/auth/login') return { ok: true, token: 'offline-snapshot', offline: true };
    if (p === '/api/auth/logout') return { ok: true };

    if (p === '/api/status' && method === 'GET') {
      st = readStore();
      var base = SNAP.status || {};
      return {
        ok: true, version: base.version || '2.0', offline: true, snapshotAt: SNAP.generated_at || '',
        cliReady: false,
        loggedIn: (base.loggedIn || []).map(function (x) { return { platform: x.platform, logged: false, searchable: !!x.searchable }; }),
        platforms: base.platforms || [], autoScan: st.autoScan, rules: st.rules, weights: st.weights,
        formEnabled: st.form.enabled !== false, lastAutoScanDate: st.lastAutoScanDate,
      };
    }
    if (p === '/api/stats' && method === 'GET') return stats();

    if (p === '/api/leads' && method === 'GET') {
      var rows = filterLeads(q, false);
      return { ok: true, total: rows.length, leads: rows };
    }
    if (p.indexOf('/api/leads/') === 0 && method === 'DELETE') {
      st = readStore();
      var did = num(p.split('/').pop());
      var idx = st.leads.findIndex(function (x) { return num(x.id) === did; });
      if (idx < 0) throw err('线索不存在', 404);
      st.leads.splice(idx, 1); save();
      return { ok: true };
    }
    if (p.indexOf('/api/leads/') === 0 && method === 'PATCH') {
      st = readStore();
      var lead = findLead(p.split('/').pop());
      var fields = 0;
      if (b.status !== undefined) {
        if (STATUSES.indexOf(b.status) < 0) throw err('无效状态');
        if (b.status === '待触达') lead.touched_at = null;
        else if (lead.status === '待触达' && b.status !== '已放弃' && !lead.touched_at) lead.touched_at = nowLocal();
        lead.status = b.status; fields++;
      }
      if (b.channel !== undefined) { if (CHANNELS.indexOf(b.channel) < 0) throw err('无效通道'); lead.channel = b.channel; fields++; }
      if (b.message !== undefined) { lead.message = clean(b.message, 2000); fields++; }
      if (!fields) throw err('没有可更新字段');
      save();
      return { ok: true };
    }

    if (p === '/api/draft/templates' && method === 'GET') return { ok: true, templates: [{ id: 'friendly', name: '亲切请方案' }, { id: 'direct', name: '直接报价' }, { id: 'expert', name: '专业方案' }] };
    if (p === '/api/draft' && method === 'POST') {
      var l = findLead(b.id);
      if (l.status === '已放弃') throw err('该线索已放弃，不能生成话术', 409);
      var ch = CHANNELS.indexOf(b.channel) >= 0 ? b.channel : '站内私信';
      var msg = buildDraft(l, b.template, ch);
      l.message = msg; l.channel = ch; save();
      return { ok: true, message: msg, channel: ch };
    }
    if (p === '/api/drafts/batch' && method === 'POST') {
      st = readStore();
      var template = TPL_IDS.indexOf(b.template) >= 0 ? b.template : 'friendly';
      var channel = CHANNELS.indexOf(b.channel) >= 0 ? b.channel : '站内私信';
      var list;
      if (Array.isArray(b.ids) && b.ids.length) {
        list = st.leads.filter(function (x) { return b.ids.map(Number).indexOf(num(x.id)) >= 0 && x.status === '待触达'; });
      } else {
        var ms = Number(b.minScore); ms = isFinite(ms) ? Math.min(100, Math.max(0, ms)) : 80;
        list = st.leads.filter(function (x) { return x.status === '待触达' && !x.message && num(x.score) >= ms; })
          .sort(function (a, c) { return num(c.score) - num(a.score); }).slice(0, 50);
      }
      list.forEach(function (x) { x.message = buildDraft(x, template, channel); x.channel = channel; });
      save();
      return { ok: true, count: list.length };
    }

    if (p === '/api/industries' && method === 'GET') return industriesPayload();
    if (p === '/api/industries/apply' && method === 'POST') {
      st = readStore();
      var presets = ((SNAP.industries && SNAP.industries.industries) || []).filter(function (x) { return x.preset; });
      var names = Array.isArray(b.names) ? b.names : [b.name];
      var applied = 0;
      names.slice(0, 25).forEach(function (raw) {
        var name = clean(raw, 30);
        var ps = presets.find(function (x) { return x.name === name; });
        if (!ps) return;
        var ex = st.kws.find(function (x) { return x.industry === ps.name; });
        if (ex) ex.enabled = 1;
        else st.kws.push({ id: st.seq.kw++, industry: ps.name, include_kw: ps.include_kw, exclude_kw: ps.exclude_kw || '', enabled: 1 });
        applied++;
      });
      if (!applied) throw err('没有匹配的行业预设');
      save();
      return { ok: true, applied: applied };
    }
    if (p === '/api/industries/disable' && method === 'POST') {
      st = readStore();
      var nm = clean(b.name, 30);
      if (!nm) throw err('缺少行业名称');
      st.kws.forEach(function (x) { if (x.industry === nm) x.enabled = 0; });
      save();
      return { ok: true };
    }

    if (p === '/api/platforms/auth' && method === 'GET') {
      return { ok: true, local: false, home: '（GitHub 静态版无本机凭证）', platforms: [] };
    }
    if (p === '/api/platforms/auth/clear' && method === 'POST') {
      return { ok: true, removed: 0, local: false, note: '静态版不涉及本机凭证，请在 Mac 终端运行 ./logout-accounts.sh' };
    }
    if (p === '/api/platforms/auth/lock' && method === 'POST') {
      return { ok: true, files: 0, local: false, note: '静态版不涉及本机凭证' };
    }
    if (p === '/api/platforms' && method === 'GET') {
      var plats = ((SNAP.platforms && SNAP.platforms.platforms) || []).map(function (x) {
        return Object.assign({}, x, { logged: false, state: 'demo', cliReady: false });
      });
      return { ok: true, cliReady: false, platforms: plats };
    }

    if (p === '/api/keywords' && method === 'GET') return { ok: true, keywords: readStore().kws };
    if (p === '/api/keywords' && method === 'POST') {
      st = readStore();
      var ind = clean(b.industry, 30), inc = clean(b.include_kw, 300), exc = clean(b.exclude_kw, 200);
      if (!ind || !inc) throw err('行业和包含关键词不能为空');
      var en = b.enabled ? 1 : 0;
      if (b.id) {
        var ke = st.kws.find(function (x) { return num(x.id) === num(b.id); });
        if (!ke) throw err('词库不存在', 404);
        ke.industry = ind; ke.include_kw = inc; ke.exclude_kw = exc; ke.enabled = en;
      } else {
        st.kws.push({ id: st.seq.kw++, industry: ind, include_kw: inc, exclude_kw: exc, enabled: en });
      }
      save();
      return { ok: true };
    }
    if (p === '/api/keywords/toggle' && method === 'POST') {
      var kt = readStore().kws.find(function (x) { return num(x.id) === num(b.id); });
      if (!kt) throw err('词库不存在', 404);
      kt.enabled = b.enabled ? 1 : 0; save();
      return { ok: true };
    }
    if (p.indexOf('/api/keywords/') === 0 && method === 'DELETE') {
      st = readStore();
      st.kws = st.kws.filter(function (x) { return num(x.id) !== num(p.split('/').pop()); });
      save();
      return { ok: true };
    }

    if (p === '/api/scoring' && method === 'GET') {
      st = readStore();
      return { ok: true, weights: st.weights, defaults: SNAP.scoring.defaults || { kw: 35, intent: 30, time: 20, contact: 15 }, rules: st.rules };
    }
    if (p === '/api/scoring' && method === 'PUT') {
      st = readStore();
      var sw = b.weights;
      if (!sw || typeof sw !== 'object') throw err('缺少 weights 配置');
      var w = {};
      ['kw', 'intent', 'time', 'contact'].forEach(function (k) {
        var n = Number(sw[k]);
        if (!isFinite(n) || n < 0 || n > 100) throw err('权重需为 0-100 的数字');
        w[k] = Math.round(n);
      });
      if (w.kw + w.intent + w.time + w.contact !== 100) throw err('四项权重之和必须等于 100');
      st.weights = w; save();
      return { ok: true, weights: w };
    }
    if (p === '/api/scoring/rescore' && method === 'POST') {
      st = readStore();
      var ow = st.weights, n = 0;
      st.leads.forEach(function (l) {
        if (l.platform === '留资表单') return;
        ['kw', 'intent', 'time', 'contact'].forEach(function (k) {
          var oldMax = num(ow[k]) || 1, val = num(l['score_' + k]);
          l['score_' + k] = Math.max(0, Math.min(st.weights[k], Math.round(val / oldMax * st.weights[k])));
        });
        l.score = Math.max(0, Math.min(100, num(l.score_kw) + num(l.score_intent) + num(l.score_time) + num(l.score_contact)));
        n++;
      });
      save();
      return { ok: true, rescored: n, offline: true };
    }

    if (p === '/api/settings' && method === 'GET') {
      st = readStore();
      return { ok: true, autoScan: st.autoScan, rules: st.rules, lastAutoScanDate: st.lastAutoScanDate, platforms: (SNAP.settings && SNAP.settings.platforms) || (SNAP.status && SNAP.status.platforms) || [] };
    }
    if (p === '/api/settings' && method === 'PUT') {
      st = readStore();
      var out = {};
      if (b.rules !== undefined) {
        if (!b.rules || typeof b.rules !== 'object') throw err('rules 配置格式错误');
        st.rules = { excludeAds: b.rules.excludeAds !== false }; out.rules = st.rules;
      }
      if (b.autoScan !== undefined) {
        var a = b.autoScan;
        if (!a || typeof a !== 'object') throw err('缺少 autoScan 配置');
        var cur = st.autoScan, times = cur.times || [cur.time || '09:00'];
        if (a.times !== undefined || a.time !== undefined) {
          var rawTimes = a.times !== undefined ? a.times : [a.time];
          if (!Array.isArray(rawTimes) || !rawTimes.length || rawTimes.length > 4) throw err('时间格式应为 HH:MM，最多 4 个时段');
          times = [];
          rawTimes.forEach(function (t) {
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(t))) throw err('时间格式应为 HH:MM');
            if (times.indexOf(String(t)) < 0) times.push(String(t));
          });
          times.sort();
          if (!times.length) throw err('时间格式应为 HH:MM');
        }
        var allp = (SNAP.status && SNAP.status.platforms) || [];
        var pf = (Array.isArray(a.platforms) ? a.platforms : []).filter(function (x) { return allp.indexOf(x) >= 0; });
        if (a.enabled && !pf.length) throw err('开启自动任务需至少选择一个平台');
        var mi = cur.maxItems;
        if (a.maxItems !== undefined) {
          var mv = Number(a.maxItems);
          if (!isFinite(mv) || mv < 1 || mv > 100) throw err('单平台采集条数需在 1-100 之间');
          mi = Math.round(mv);
        }
        st.autoScan = { enabled: !!a.enabled, time: times[0], times: times, maxItems: mi, platforms: pf.length ? pf : cur.platforms, keyword: clean(a.keyword, 100) };
        out.autoScan = st.autoScan;
      }
      if (!out.autoScan && !out.rules) throw err('缺少 autoScan 或 rules 配置');
      save();
      return { ok: true, autoScan: out.autoScan || st.autoScan, rules: out.rules || st.rules };
    }

    if (p === '/api/form' && method === 'GET') {
      st = readStore();
      var subs = st.leads.filter(function (x) { return x.platform === '留资表单'; })
        .sort(function (a, c) { return num(c.id) - num(a.id); }).slice(0, 20)
        .map(function (x) { return { id: x.id, author: x.author, contact: x.contact, industry: x.industry, content: x.content, score: x.score, status: x.status, channel: x.channel, message: x.message, collected_at: x.collected_at }; });
      return { ok: true, form: st.form, total: subs.length, submissions: subs, publicPath: '/f' };
    }
    if (p === '/api/form' && method === 'PUT') {
      st = readStore();
      var f = Object.assign({}, st.form);
      if (b.title !== undefined) f.title = clean(b.title, 40);
      if (b.subtitle !== undefined) f.subtitle = clean(b.subtitle, 80);
      if (b.industries !== undefined) {
        var arr = Array.isArray(b.industries) ? b.industries : String(b.industries || '').split(/[,，\n]/);
        var cl = [];
        arr.forEach(function (x) { var s = clean(x, 20); if (s && cl.indexOf(s) < 0) cl.push(s); });
        if (!cl.length || cl.length > 12) throw err('行业选项需为 1-12 个');
        f.industries = cl;
      }
      if (!f.title || !f.subtitle) throw err('标题和说明不能为空');
      if (b.enabled !== undefined) f.enabled = !!b.enabled;
      st.form = f; save();
      return { ok: true, form: f };
    }
    if (p === '/api/public/form' && method === 'GET') {
      var fm = readStore().form;
      return { ok: true, enabled: fm.enabled !== false, title: fm.title, subtitle: fm.subtitle, industries: fm.industries };
    }
    if (p === '/api/public/lead' && method === 'POST') {
      if (clean(b.website)) return { ok: true };
      st = readStore();
      var name = clean(b.name, 20), phone = clean(b.phone, 20), demand = clean(b.demand, 500), industry = clean(b.industry, 20) || '其他', pref = clean(b.pref, 10), region = clean(b.region, 30);
      if (!name || !phone || !demand) throw err('请填写姓名、手机号和需求描述');
      if (!/^1[3-9]\d{9}$/.test(phone)) throw err('请填写正确的 11 位手机号');
      var dup = st.leads.some(function (x) { return x.platform === '留资表单' && x.contact === phone.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2'); });
      if (dup) return { ok: true, duplicate: true };
      var id = st.seq.lead++;
      var lead = {
        id: id, platform: '留资表单', author: name.slice(0, 1) + '*', content: '【留资表单】' + industry + '｜' + demand + (pref ? '（偏好' + pref + '）' : ''),
        industry: industry, region: region, keywords: '', contact: phone.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2'),
        score: 72, score_kw: 0, score_intent: 25, score_time: 20, score_contact: 15, confidence: 0.9,
        source_url: formUrl(), published_at: null, collected_at: nowLocal(), touched_at: null, channel: '留资表单', status: '待触达', message: '', keywords_hit: '',
      };
      // 若词库覆盖该行业，给关键词分留出空间
      if (st.kws.some(function (k) { return k.industry === industry && k.enabled; })) { lead.score_kw = 12; lead.score = 72 + 12; }
      lead.keywords = ''; lead.dedup_key = '';
      st.leads.push(lead); save();
      return { ok: true };
    }

    if (p === '/api/regions' && method === 'GET') {
      var rg = (SNAP.regions && SNAP.regions.options) || [];
      return { ok: true, options: rg, regions: (SNAP.regions && SNAP.regions.regions) || {} };
    }
    if (p === '/api/export/preview' && method === 'GET') {
      var rows2 = filterLeads(q, true);
      var inds = [], plats = [], regs = [];
      readStore().leads.forEach(function (x) {
        if (inds.indexOf(x.industry) < 0) inds.push(x.industry);
        if (plats.indexOf(x.platform) < 0) plats.push(x.platform);
        if (x.region && regs.indexOf(x.region) < 0) regs.push(x.region);
      });
      inds.sort(); plats.sort(); regs.sort();
      return { ok: true, count: rows2.length, industries: inds, platforms: plats, regions: regs };
    }

    if (p === '/api/runs' && method === 'GET') return { ok: true, runs: readStore().runs.slice().sort(function (a, c) { return num(c.id) - num(a.id); }).slice(0, 50) };

    if (p === '/api/scan' && method === 'POST') {
      var r = clean(b.region, 30);
      return { ok: true, mode: 'demo', scanned: 0, matched: 0, added: 0, offline: true, region: r, details: ['当前是 GitHub Pages 静态版：数据来自快照，不支持在线采集。真实采集需在本机运行 node server.js 后再扫描' + (r && r !== '全国' ? '（已选地区：' + r + '）' : '')] };
    }
    if (p === '/api/reset-demo' && method === 'POST') {
      st = readStore();
      var before = st.leads.length;
      st.leads = st.leads.filter(function (x) { return String(x.source_url || '').indexOf('/demo') < 0; });
      st.runs = st.runs.filter(function (r) { return String(r.note || '').indexOf('演示') < 0; });
      save();
      return { ok: true, removedLeads: before - st.leads.length, removedRuns: 0 };
    }

    throw err('静态版不支持该操作：' + p, 404);
  }

  function handle(p, opt) {
    if (!SNAP) throw err('缺少静态快照数据', 500);
    var o = opt || {};
    var method = String(o.method || 'GET').toUpperCase();
    var u = new URL(p, location.origin);
    var b = {};
    if (o.body) {
      try { b = typeof o.body === 'string' ? JSON.parse(o.body) : o.body; } catch (e) { b = {}; }
    }
    var data = route(u.pathname, method, u.searchParams, b || {});
    // app.js 会 await 结果；返回深拷贝避免调用方改到内存状态
    return Promise.resolve(JSON.parse(JSON.stringify(data)));
  }

  window.LR_OFFLINE = {
    handle: handle,
    download: exportData,
    formUrl: formUrl,
    reset: function () { mem = null; readStore(); },
    snapshotAt: function () { return SNAP ? (SNAP.generated_at || '') : ''; },
  };
})();
