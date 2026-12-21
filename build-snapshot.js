#!/usr/bin/env node
/* 生成本机后端的数据快照 → public/snapshot.js
 * 供 GitHub Pages 静态版（offline.js）在后端不可达时只读展示 + 本机浏览器内操作。
 * 用法：node build-snapshot.js [后端地址，默认 http://127.0.0.1:3210] */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const BASE = (process.argv[2] || process.env.LR_BASE || 'http://127.0.0.1:3210').replace(/\/+$/, '');
const KEY = process.env.LEADRADAR_KEY || (() => {
  try { return fs.readFileSync(path.join(ROOT, 'data', 'access-key.txt'), 'utf8').trim(); } catch { return ''; }
})();

async function req(p, opt = {}) {
  const r = await fetch(BASE + p, opt);
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(`${p} → ${r.status} ${typeof data === 'string' ? data.slice(0, 80) : JSON.stringify(data).slice(0, 80)}`);
  return data;
}

(async () => {
  const auth = await req('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: KEY }),
  });
  const H = { Authorization: 'Bearer ' + auth.token };
  const get = p => req(p, { headers: H });
  const [status, stats, leads, runs, industries, keywords, platforms, scoring, settings, form, regions] = await Promise.all([
    get('/api/status'), get('/api/stats'), get('/api/leads'), get('/api/runs'), get('/api/industries'),
    get('/api/keywords'), get('/api/platforms'), get('/api/scoring'), get('/api/settings'), get('/api/form'), get('/api/regions'),
  ]);
  const snap = {
    build: String(Date.now()),
    generated_at: new Date().toLocaleString('zh-CN', { hour12: false }),
    status, stats, leads, runs, industries, keywords, platforms, scoring, settings, form, regions,
  };
  const js = '/* 自动生成：node build-snapshot.js（数据来自本机 LeadRadar 后端） */\nwindow.LR_SNAPSHOT = ' + JSON.stringify(snap) + ';\n';
  for (const out of [path.join(ROOT, 'public', 'snapshot.js'), path.join(ROOT, 'docs', 'static', 'snapshot.js')]) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, js);
  }
  console.log(`快照已生成：${(js.length / 1024).toFixed(1)}KB · 线索 ${leads.total || (leads.leads || []).length} 条 · 运行记录 ${(runs.runs || []).length} 条 · 生成于 ${snap.generated_at}`);
})().catch(e => {
  console.error('生成快照失败：' + e.message);
  process.exit(1);
});
