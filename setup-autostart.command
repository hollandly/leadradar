#!/bin/bash
# 双击本文件即可把 LeadRadar 后端登记为「开机自启 + 崩溃自动拉起」。
# 首次运行可能需要在系统设置里允许「终端」访问辅助功能，按提示允许即可。
PLIST="$HOME/Library/LaunchAgents/com.hollandly.leadradar.plist"
UID_N=$(id -u)

if launchctl list | grep -q 'com.hollandly.leadradar'; then
  echo "LeadRadar 自启服务已经在运行，无需重复操作。"
else
  launchctl bootstrap "gui/$UID_N" "$PLIST" 2>/dev/null || launchctl load -w "$PLIST" 2>/dev/null
  if launchctl list | grep -q 'com.hollandly.leadradar'; then
    echo "✅ 已加载：LeadRadar 后端会开机自启，并在退出后自动拉起。"
  else
    echo "⚠️ 加载失败，请在终端手动执行："
    echo "launchctl load -w $PLIST"
  fi
fi

curl -s -m 5 -o /dev/null http://127.0.0.1:3210/api/status && echo "本机后端：运行中（http://127.0.0.1:3210）" || echo "本机后端：未启动，稍后会自动拉起"
echo
echo "关闭本窗口即可。"
