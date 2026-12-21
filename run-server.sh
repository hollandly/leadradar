#!/usr/bin/env bash
# LeadRadar 后端启动器：给 LaunchAgent / 手工启动共用，自动定位可用的 Node 22
set -euo pipefail
cd "$(dirname "$0")"

NODE=""
for candidate in "$HOME"/.workbuddy/binaries/node/versions/*/bin/node "$HOME"/.workbuddy/binaries/node/platforms/*/versions/*/bin/node /usr/local/bin/node /opt/homebrew/bin/node; do
  if [ -x "$candidate" ]; then NODE="$candidate"; fi
done
if [ -z "$NODE" ]; then NODE="$(command -v node || true)"; fi
if [ -z "$NODE" ]; then echo "未找到 Node 可执行文件" >&2; exit 1; fi

exec "$NODE" server.js
