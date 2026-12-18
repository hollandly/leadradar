#!/bin/bash
# 线索雷达 v1.1 本地一键启动
cd "$(dirname "$0")"

NODE_VER=$(node -v 2>/dev/null | sed 's/v//')
if [ -z "$NODE_VER" ]; then
  echo "错误：未检测到 Node.js，请先安装 Node 22+"
  exit 1
fi

mkdir -p data
if lsof -nP -iTCP:3210 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "服务已在运行：http://localhost:3210"
else
  echo "启动服务中..."
  nohup node server.js >> data/server.log 2>&1 &
  for i in $(seq 1 30); do
    sleep 0.4
    curl -s --max-time 2 http://127.0.0.1:3210/api/auth/check >/dev/null 2>&1 && break
  done
fi

echo ""
echo "=========================================="
echo "  线索雷达 LeadRadar v1.1"
echo "  本地地址:   http://localhost:3210"
echo "  访问密钥:   $(cat data/access-key.txt 2>/dev/null)"
echo "  密钥文件:   $(pwd)/data/access-key.txt"
echo "  公网分享:   ./share.sh  （生成随时可访问的 HTTPS 网址）"
echo "=========================================="
