#!/usr/bin/env bash
# 构建 GitHub Pages 静态版前端：public/ → docs/
# 默认「静态版」：lr-api 留空，页面同源 /api 拿不到后端时自动切到 offline.js（快照数据 + 本机浏览器存储），
# 不依赖任何隧道，GitHub Pages 永久可访问。
# 用法：./build-docs.sh            静态版（lr-api 为空）
#       ./build-docs.sh <后端URL>  在线版（lr-api 指向可用的公网后端）
set -euo pipefail
cd "$(dirname "$0")"

URL="${1:-}"
URL="${URL%/}"

mkdir -p docs/static
cp public/app.css docs/static/app.css
cp public/app.js docs/static/app.js
cp public/offline.js docs/static/offline.js
cp public/form.js docs/static/form.js
cp public/form.css docs/static/form.css
cp public/logo.png public/logo.svg public/apple-touch-icon.png public/favicon.ico public/favicon-32.png public/favicon-16.png docs/static/
: > docs/.nojekyll
# 快照：优先从本机后端重新生成；后端未启动时沿用已有的 public/snapshot.js
if node build-snapshot.js >/dev/null 2>&1; then
  echo "快照已刷新（来自本机后端）"
fi
cp public/snapshot.js docs/static/snapshot.js

URL="$URL" node -e '
const fs = require("fs");
const url = process.env.URL || "";
let h = fs.readFileSync("public/index.html", "utf8");
h = h.replace(/(<meta name="lr-api" content=")[^"]*(")/, (m, a, b) => a + url + b);
fs.writeFileSync("docs/index.html", h);
// form.html 的静态资源在 ./static/，并注入后端地址（静态版为空 → 走 offline.js）
let f = fs.readFileSync("public/form.html", "utf8");
f = f.replace(/(<meta name="lr-api" content=")[^"]*(")/, (m, a, b) => a + url + b);
f = f.replace(/(href|src)="\/static\//g, "$1=\"./static/");
fs.writeFileSync("docs/form.html", f);
'
if [ -z "$URL" ]; then echo "docs/ 已更新：静态版（lr-api 为空，GitHub Pages 独立可用）"; else echo "docs/ 已更新：lr-api = $URL"; fi
