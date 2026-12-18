/* 公开留资表单页：读取表单配置 → 校验 → 提交到 /api/public/lead（无登录态） */
'use strict';
(function () {
  var $ = function (id) { return document.getElementById(id); };
  // 同源部署（隧道 /f）时为空；GitHub Pages 静态页通过 meta lr-api 指向后端
  var meta = document.querySelector('meta[name="lr-api"]');
  var API_BASE = ((meta && meta.content) || '').replace(/\/+$/, '');
  var busy = false;

  function showError(msg) {
    $('fErr').textContent = msg || '';
  }

  function renderForm(d) {
    if (!d || !d.ok) throw new Error('加载失败');
    if (!d.enabled) {
      $('leadForm').hidden = true;
      var off = document.createElement('div');
      off.className = 'fdisabled';
      off.textContent = '表单暂未开放收集，请稍后再试或直接联系我们。';
      $('leadForm').parentNode.appendChild(off);
      return;
    }
    document.title = d.title || '需求登记';
    $('fTitle').textContent = d.title || '';
    $('fSub').textContent = d.subtitle || '';
    var sel = $('fInd');
    sel.innerHTML = '';
    (d.industries || ['其他']).forEach(function (name) {
      var o = document.createElement('option');
      o.value = name;
      o.textContent = name;
      sel.appendChild(o);
    });
  }
  function offline() { return window.LR_OFFLINE && window.LR_SNAPSHOT ? window.LR_OFFLINE : null; }

  function load() {
    if (offline() && /\.github\.io$/i.test(location.hostname)) {
      offline().handle('/api/public/form').then(renderForm).catch(function () { showError('表单加载失败，请刷新重试'); });
      return;
    }
    fetch(API_BASE + '/api/public/form', { headers: { 'Accept': 'application/json' } })
      .then(function (r) {
        var ct = r.headers.get('content-type') || '';
        if (!r.ok || !ct.includes('json')) throw new Error('offline');
        return r.json();
      })
      .then(function (d) { renderForm(d); })
      .catch(function () {
        if (offline()) { offline().handle('/api/public/form').then(renderForm).catch(function () { showError('表单加载失败，请刷新重试'); }); return; }
        showError('表单加载失败，请刷新重试');
      });
  }

  function submit(ev) {
    ev.preventDefault();
    if (busy) return;
    showError('');
    var name = $('fName').value.trim();
    var phone = $('fPhone').value.replace(/[\s-]/g, '');
    var industry = $('fInd').value;
    var demand = $('fDemand').value.trim();
    var pref = $('fPref').value;
    var web = $('fWeb').value;
    if (!name) { showError('请填写您的称呼'); $('fName').focus(); return; }
    if (!/^1[3-9]\d{9}$/.test(phone)) { showError('请填写正确的 11 位手机号'); $('fPhone').focus(); return; }
    if (demand.length < 2) { showError('请简单描述您的需求'); $('fDemand').focus(); return; }
    busy = true;
    var btn = $('fBtn');
    btn.disabled = true;
    btn.textContent = '提交中…';
    var payload = { name: name, phone: phone, industry: industry, demand: demand, pref: pref, website: web };
    function done() {
      $('leadForm').hidden = true;
      $('fDone').hidden = false;
      busy = false;
      btn.disabled = false;
      btn.textContent = '提交需求';
    }
    function fail(e) {
      showError(e.message || '网络异常，请稍后再试');
      busy = false;
      btn.disabled = false;
      btn.textContent = '提交需求';
    }
    function sendOffline() {
      offline().handle('/api/public/lead', { method: 'POST', body: JSON.stringify(payload) })
        .then(done)
        .catch(function (err2) { fail(err2); });
    }
    if (offline() && /\.github\.io$/i.test(location.hostname)) { sendOffline(); return; }
    fetch(API_BASE + '/api/public/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (r) {
        var ct = r.headers.get('content-type') || '';
        if (!ct.includes('json')) throw new Error('offline');
        return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
      })
      .then(function (res) {
        if (!res.ok || !res.d.ok) throw new Error((res.d && res.d.error) || '提交失败，请稍后再试');
        done();
      })
      .catch(function (e) {
        if (offline() && (e.message === 'offline' || e.message === 'Failed to fetch' || e instanceof TypeError)) { sendOffline(); return; }
        fail(e);
      });
  }

  $('leadForm').addEventListener('submit', submit);
  $('fAgain').addEventListener('click', function () {
    $('fDone').hidden = true;
    $('leadForm').hidden = false;
    $('leadForm').reset();
    showError('');
  });
  load();
})();
