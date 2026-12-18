#!/bin/bash
# 扫码登录采集引擎（登录态保存在本机 ~/.catbus，不上传）
# 用法：./login.sh xhs | douyin | kuaishou | bilibili
cd "$(dirname "$0")/vendor/OpenMediaCrawl" || { echo "未找到采集引擎目录"; exit 1; }
PLAT="${1:-xhs}"
node dist/cli/main.js "$PLAT" auth login
