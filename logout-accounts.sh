#!/bin/bash
# 一键清除本机所有平台登录态（凭证）。保留 guest.json 游客凭证。
# 用法：./logout-accounts.sh         清除全部平台
#       ./logout-accounts.sh xhs     只清除小红书
cd "$(dirname "$0")" || exit 1

echo "当前凭证状态："
node - <<'NODE'
const c = require('./src/collector');
const s = c.authStatus();
console.log('  凭证目录：' + s.home);
for (const p of s.platforms) if (p.logged) console.log('  ' + p.platform + '：' + p.count + ' 个登录态');
if (!s.platforms.some(p => p.logged)) console.log('  （当前无登录态）');
NODE

PLAT="${1:-}"
if [ -n "$PLAT" ]; then
  echo "将清除平台 [$PLAT] 的登录态，此操作不可恢复。"
else
  echo "将清除【全部平台】的登录态，此操作不可恢复。"
fi
read -r -p "确认继续？输入 yes 回车：" ANSWER
if [ "$ANSWER" != "yes" ]; then echo "已取消。"; exit 0; fi

node - "$PLAT" <<'NODE'
const c = require('./src/collector');
const plat = process.argv[2] || '';
const n = c.clearAuth(plat);
console.log('已清除 ' + n + ' 个登录态文件。');
const s = c.authStatus();
console.log('剩余登录态：' + (s.platforms.filter(p => p.logged).map(p => p.platform).join('、') || '无'));
NODE
