# 线索雷达 LeadRadar v2.0

多平台公开需求采集 → 去重 → 四维意向评分 → 脱敏线索池 → 跟进看板 → 人工审核触达（站内私信 / 留资表单 / 导出）。全行业可配置词库，支持每日多时段自动任务，适配手机与电脑。

## 在线工作台（GitHub Pages）

- 地址：https://hollandly.github.io/leadradar/ （永久可访问，不依赖任何隧道）
- **静态版模式（默认）**：`docs/` 是纯静态页面，`meta[name="lr-api"]` 留空。页面在 GitHub Pages 上直接进入离线数据层（`docs/static/offline.js` + `snapshot.js`）：
  - 数据来自 `node build-snapshot.js` 生成的快照（本机后端导出，联系方式已脱敏）；
  - 所有操作（状态推进、生成话术、词库/权重/规则/表单配置、留资提交、CSV/JSON 导出）都可用，改动保存在**本机浏览器 localStorage**，每台设备互不影响，可随时清站点数据重置；
  - 不支持：实时扫描（`/api/scan` 会提示需本机后端）、XLSX（自动降级为 CSV）。
- **在线版模式**：本机 `node server.js` 起后端后，`./build-docs.sh <公网后端URL>` 把 `lr-api` 指向一个可用后端，前端即走真实接口（登录/采集/跨端共享 SQLite）。无参调用 `./build-docs.sh` 会回到静态版。

## 功能总览（13 个视图，对齐原型）

| 视图 | 能做什么 | 后端接口 |
| --- | --- | --- |
| 数据总览 | 4 项 KPI、近 7 天发现/触达趋势、转化漏斗、最新高意向线索、平台与行业分布 | `/api/stats` |
| 线索池 | 搜索 + 平台/行业/意向筛选；批量生成话术；详情弹窗含四维分数拆解、删除；CSV/JSON/XLSX 导出 | `/api/leads` `/api/leads/:id` `/api/export` |
| 跟进看板 | 待触达 → 已触达 → 已回复 → 已成交 四列看板，卡片一键推进/放弃，点击看详情 | `/api/leads` `PATCH /api/leads/:id` |
| 扫描任务 | 多选平台、关键词、条数；真实/演示模式提示；平台登录态检测 | `POST /api/scan` `/api/status` |
| 触达中心 | 话术风格（亲切/直接报价/专业）× 触达通道；待审核可编辑后确认发送，支持放弃/恢复/标记回复/成交；不自动群发 | `/api/draft` `/api/drafts/batch` `/api/draft/templates` |
| 行业与关键词 | 20 个预设行业卡片一键启停、4 个快捷行业包、自定义行业包、关键词库增删改/启停 | `/api/industries` `/api/industries/apply` `/api/industries/disable` `/api/keywords` |
| 平台接入 | 8 个平台能力与登录态卡片、登录命令、检查连通性（诚实标注无搜索能力的平台） | `/api/platforms` |
| 意向模型 | 四维权重滑块自动配平到 100、保存权重、重算存量线索、真实线索评分拆解 | `/api/scoring` `/api/scoring/rescore` |
| 自动化规则 | 每天最多 4 个扫描时段、单平台条数上限、平台多选、关键词；排除广告/招聘/加盟开关；脱敏与人工审核红线说明 | `/api/settings` |
| 留资表单 | 自定义标题/说明/行业选项、发布开关、实时预览、复制公开链接、提交记录；公开页 `/f` 提交自动入库并评分 | `/api/form` `/api/public/form` `/api/public/lead` |
| 导出线索 | 行业/平台/意向分/状态/时间范围筛选 + 条数预览；CSV / JSON / XLSX（19 列） | `/api/export` `/api/export/preview` |
| 运行日志 | 累计扫描/命中/入库统计、每次运行明细（自动任务高亮）、导出日志 CSV | `/api/runs` `/api/runs/export` |
| 开源技术栈 | 真实架构链路与所用技术说明 | 静态 |

## 本地运行

```bash
node server.js          # 默认 http://127.0.0.1:3210，首次启动生成 data/access-key.txt
node selftest.js        # 端到端自测（109 项断言）
./build-docs.sh         # 重建 GitHub Pages 静态前端（写入当前隧道地址）
./login.sh xhs          # 可选：扫码登录采集引擎（xhs|douyin|kuaishou|bilibili），未登录时用演示数据
```

## 目录

```
server.js                 后端服务：鉴权、限流、安全头、全部 API
src/db.js                 SQLite 数据层、列迁移、PII 脱敏（手机号/姓名/微信）、去重、settings/sessions
src/scorer.js             四维评分引擎（权重可调，总和 100；含排除词与时效衰减）
src/industries.js         20 个行业预设 + 快捷行业包
src/xlsx.js               零依赖 XLSX 生成器（最小 OOXML + store-only ZIP）
src/collector.js          OpenMediaCrawl 采集封装（真实 / 演示双模式）
public/                   工作台前端（严格 CSP，无内联脚本）+ 公开留资表单页 form.html/form.js/form.css
docs/                     GitHub Pages 静态前端（由 build-docs.sh 从 public/ 构建）
selftest.js               端到端自测
```

## 安全基线

- 访问密钥登录 + 服务端会话表 + HMAC 签名令牌（Cookie HttpOnly/SameSite=Lax/Secure，或 `Authorization: Bearer`），退出即吊销
- 严格 CSP（`script-src 'self'`）、防点击劫持、nosniff、Referrer-Policy；CORS 仅白名单来源
- 登录 / API / 扫描 / 公开留资多层限流（留资提交 8 次 / 10 分钟 / IP + 蜜罐字段）；请求体上限；参数白名单；路径穿越拦截；CSV 防公式注入
- 手机号、姓名、微信号在入库前脱敏，导出同样只含脱敏数据；留资表单不参与重算以免降级真实客户

## 说明

- 采集只针对公开可见内容，请控制频率、遵守平台条款与数据保护法规；系统不会自动群发私信。
- 真正支持关键词搜索的平台：抖音、小红书、快手、B站、TikTok、X（需本机扫码登录）；知乎、微博等未开放搜索，使用演示数据并在日志/页面明确标注。
