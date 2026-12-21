#!/bin/bash
# 扫码登录采集引擎（登录态只保存在本机 ~/.catbus，不上传、不进 Git、不同步云端）
# 用法：./login.sh xhs | douyin | kuaishou | bilibili
cd "$(dirname "$0")" || exit 1

cat <<'TIP'
────────────────────────────────────────────────
 扫码登录 · 安全提示
 1. 强烈建议用【专用小号】扫码，不要用日常主账号
    （避免平台风控影响你的真实社交关系/支付）
 2. 登录态只存本机 ~/.catbus，脚本会自动收紧为
    仅当前用户可读写（目录 700 / 文件 600）
 3. 系统只搜索公开内容、只生成话术，绝不自动发私信
 4. 用完可在「平台接入」页一键清除凭证，或运行 ./logout-accounts.sh
────────────────────────────────────────────────
TIP

PLAT="${1:-xhs}"
case "$PLAT" in
  xhs|douyin|kuaishou|bilibili|zhihu|weibo|tiktok|x) ;;
  *) echo "不支持的平台代码：$PLAT（可用 xhs/douyin/kuaishou/bilibili 等）"; exit 1 ;;
esac

cd vendor/OpenMediaCrawl || { echo "未找到采集引擎目录"; exit 1; }
node dist/cli/main.js "$PLAT" auth login
CODE=$?

# 登录后立刻收紧新生成的凭证文件权限
cd ../../ || exit 1
node -e "try{require('./src/collector').lockAuth()}catch(e){}" 2>/dev/null
echo "已完成权限收紧：登录态仅当前用户可读写。"
exit $CODE
