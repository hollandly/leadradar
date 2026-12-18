# 线索雷达 LeadRadar

多平台公开需求采集 → 四维意向评分 → 脱敏去重入库 → 人工审核触达 → 导出。全行业可配置关键词库，支持每日自动任务，适配手机与电脑。

## 在线工作台（GitHub Pages）

- 地址：https://hollandly.github.io/leadradar/
- 前端为 `docs/` 下的纯静态页面，接口请求 `docs/index.html` 中 `meta[name="lr-api"]` 指定的后端地址（Bearer 会话令牌鉴权，CORS 仅白名单 `https://hollandly.github.io`）。
- 后端为 Node 22 单端口服务，零第三方依赖（内置 `http` + `sqlite`），在本机或任意服务器运行 `node server.js` 即可；公网暴露建议通过 HTTPS 隧道（`./share.sh`）。

## 本地运行

```bash
node server.js          # 默认 http://127.0.0.1:3210，首次启动生成 data/access-key.txt
node selftest.js        # 端到端自测（57 项断言）
./login.sh xhs          # 可选：扫码登录采集引擎（xhs|douyin|kuaishou|bilibili），未登录时用演示数据
```

## 目录

```
server.js                 后端服务、鉴权、限流、安全头、全部 API
src/db.js                 SQLite 数据层、PII 脱敏、去重、settings/sessions
src/scorer.js             四维意向评分（关键词35 + 需求30 + 时效20 + 联系方式15）
src/collector.js          OpenMediaCrawl 采集封装（真实 / 演示双模式）
public/                   工作台前端（严格 CSP，无内联脚本）
docs/                     GitHub Pages 静态前端（构建自 public/）
selftest.js               端到端自测
```

## 安全基线

- 访问密钥登录 + 服务端会话表 + HMAC 签名令牌（Cookie HttpOnly/SameSite=Lax/Secure，或 `Authorization: Bearer`），退出即吊销
- 严格 CSP、防点击劫持、nosniff、Referrer-Policy 等安全头；CORS 仅允许白名单来源
- 登录/API/扫描/全局多层限流；请求体上限；参数白名单；路径穿越拦截；CSV 防公式注入
- 手机号/微信号入库前脱敏，导出同样只含脱敏数据

## 说明

- 采集只针对公开可见内容，请控制频率、遵守平台条款与数据保护法规；系统默认不做批量自动私信。
- 前端与后端分离部署时，Pages 端使用的后端地址变化后需同步更新 `docs/index.html` 的 `lr-api` 并重新部署。
