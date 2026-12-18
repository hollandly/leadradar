#!/usr/bin/env bash
# 构建 GitHub Pages 静态前端：public/ → docs/，并把当前公网隧道地址写入 meta lr-api
# 用法：./build-docs.sh [后端地址]   缺省读取 data/url.txt
set -euo pipefail
cd "$(dirname "$0")"

URL="${1:-$(cat data/url.txt 2>/dev/null | tr -d '[:space:]')}"
if [ -z "$URL" ]; then
  echo "缺少后端地址：请先运行 share.sh 生成 data/url.txt，或传入参数 ./build-docs.sh https://xxx"; exit 1
fi
URL="${URL%/}"

mkdir -p docs/static
cp public/app.css docs/static/app.css
cp public/app.js docs/static/app.js
cp public/form.html docs/form.html
cp public/form.js docs/static/form.js
cp public/form.css docs/static/form.css
: > docs/.nojekyll

URL="$URL" node -e '
const fs = require("fs");
const url = process.env.URL || "";
let h = fs.readFileSync("public/index.html", "utf8");
h = h.replace(/(<meta name="lr-api" content=")[^"]*(")/, (m, a, b) => a + url + b);
fs.writeFileSync("docs/index.html", h);
// Pages 上直接访问 /leadradar/form.html 时静态资源在 /leadradar/static/，改写相对路径，并注入后端地址
let f = fs.readFileSync("public/form.html", "utf8");
f = f.replace(/(<meta name="lr-api" content=")[^"]*(")/, (m, a, b) => a + url + b);
f = f.replace(/(href|src)="\/static\//g, "$1=\"./static/");
fs.writeFileSync("docs/form.html", f);
'
echo "docs/ 已更新：lr-api = $URL"
