#!/usr/bin/env bash
# 一键公网分享：确保本地服务在线 → 建立 HTTPS 公网隧道 → 输出访问地址
# 用法：./share.sh   （保持终端运行即可持续访问；Ctrl+C 停止）
# 隧道优先级：Cloudflare 临时隧道 → Tunnelmole（无拦截页）→ Serveo（备用，有提醒页，断线自动重连）
set -uo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-3210}"
HOST="127.0.0.1"
URL_FILE="data/url.txt"
TUNNEL_LOG="data/tunnel.log"
mkdir -p data

# 1) 本地服务
if ! curl -s --max-time 2 "http://$HOST:$PORT/api/auth/check" >/dev/null 2>&1; then
  echo "启动本地服务 http://$HOST:$PORT ..."
  nohup node server.js >> data/server.log 2>&1 &
  for i in $(seq 1 30); do
    sleep 0.4
    curl -s --max-time 2 "http://$HOST:$PORT/api/auth/check" >/dev/null 2>&1 && break
  done
fi
if ! curl -s --max-time 2 "http://$HOST:$PORT/api/auth/check" >/dev/null 2>&1; then
  echo "本地服务启动失败，查看 data/server.log"; exit 1
fi

banner() {
  local url="$1"
  echo "$url" > "$URL_FILE"
  echo
  echo "=============================================================="
  echo "  公网访问地址：$url"
  echo "  访问密钥文件：$(pwd)/data/access-key.txt"
  echo "  当前访问密钥：$(cat data/access-key.txt 2>/dev/null)"
  echo "=============================================================="
  echo "  保持本窗口运行即可持续访问；按 Ctrl+C 停止。"
  echo "  提示：真实采集需在本机终端执行 ./login.sh xhs|douyin|kuaishou|bilibili 扫码登录。"
  echo
}

# 2) 已有可用隧道则直接复用
if [ -f "$URL_FILE" ]; then
  OLD_URL="$(cat "$URL_FILE" 2>/dev/null)"
  if [ -n "$OLD_URL" ] && curl -s --max-time 6 -o /dev/null -w '%{http_code}' "$OLD_URL/api/auth/check" 2>/dev/null | grep -q '^200$'; then
    echo "隧道已在运行：$OLD_URL"; exit 0
  fi
fi

CF_PID=""
TM_PID=""
SSH_PID=""
cleanup() {
  [ -n "$CF_PID" ] && kill "$CF_PID" >/dev/null 2>&1 || true
  [ -n "$TM_PID" ] && kill "$TM_PID" >/dev/null 2>&1 || true
  [ -n "$SSH_PID" ] && kill "$SSH_PID" >/dev/null 2>&1 || true
}
trap cleanup INT TERM

# 3) 优先 Cloudflare 临时隧道（免账号 HTTPS，trycloudflare.com）
if [ -x bin/cloudflared ]; then
  echo "尝试 Cloudflare 隧道 ..."
  : > "$TUNNEL_LOG"
  bin/cloudflared tunnel --no-autoupdate --url "http://$HOST:$PORT" >> "$TUNNEL_LOG" 2>&1 &
  CF_PID=$!
  CF_URL=""
  for i in $(seq 1 16); do
    sleep 0.5
    CF_URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -n 1 || true)"
    [ -n "$CF_URL" ] && break
    kill -0 "$CF_PID" >/dev/null 2>&1 || break
  done
  if [ -n "$CF_URL" ]; then
    banner "$CF_URL"
    wait "$CF_PID"
    exit 0
  fi
  echo "Cloudflare 隧道暂不可用（可能被限流），切换备用隧道 ..."
  kill "$CF_PID" >/dev/null 2>&1 || true
  CF_PID=""
fi

# 4) 次选 Tunnelmole（免账号 HTTPS、无拦截页；首次会自动下载）
TM_ENTRY="$(ls "$HOME"/.npm/_npx/*/node_modules/tunnelmole/dist/bin/tunnelmole.js 2>/dev/null | head -n 1 || true)"
if [ -n "$TM_ENTRY" ] || command -v npx >/dev/null 2>&1; then
  echo "尝试 Tunnelmole 隧道 ..."
  : > "$TUNNEL_LOG"
  # 必须绕开本机代理直连隧道服务，否则公网会 502
  if [ -n "$TM_ENTRY" ]; then
    env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy -u ALL_PROXY -u all_proxy \
      node "$TM_ENTRY" "$PORT" >> "$TUNNEL_LOG" 2>&1 &
  else
    env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy -u ALL_PROXY -u all_proxy \
      npx -y tunnelmole "$PORT" >> "$TUNNEL_LOG" 2>&1 &
  fi
  TM_PID=$!
  TM_URL=""
  for i in $(seq 1 180); do
    sleep 0.5
    TM_URL="$(grep -Eo 'https://[a-z0-9-]+\.tunnelmole\.net' "$TUNNEL_LOG" | head -n 1 || true)"
    [ -n "$TM_URL" ] && break
    kill -0 "$TM_PID" >/dev/null 2>&1 || break
  done
  if [ -n "$TM_URL" ]; then
    banner "$TM_URL"
    wait "$TM_PID"
    exit 0
  fi
  echo "Tunnelmole 隧道暂不可用，切换备用隧道 ..."
  kill "$TM_PID" >/dev/null 2>&1 || true
  TM_PID=""
fi

# 5) 最后备用：Serveo SSH 隧道（免账号 HTTPS，但浏览器首次访问有 Serveo 提醒页；断线自动重连）
while true; do
  : > "$TUNNEL_LOG"
  ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
      -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ConnectTimeout=10 \
      -o ExitOnForwardFailure=yes -T serveo.net -R "80:$HOST:$PORT" >> "$TUNNEL_LOG" 2>&1 &
  SSH_PID=$!
  SV_URL=""
  for i in $(seq 1 30); do
    sleep 0.5
    SV_URL="$(grep -Eo 'https://[a-z0-9-]+\.serveousercontent\.com' "$TUNNEL_LOG" | head -n 1 || true)"
    [ -n "$SV_URL" ] && break
    kill -0 "$SSH_PID" >/dev/null 2>&1 || break
  done
  if [ -n "$SV_URL" ]; then
    banner "$SV_URL"
  else
    echo "备用隧道连接失败，5 秒后重试 ..."
  fi
  wait "$SSH_PID"
  SSH_PID=""
  echo "[$(date '+%H:%M:%S')] 隧道断开，3 秒后重连 ..."
  sleep 3
done
