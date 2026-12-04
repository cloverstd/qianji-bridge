# Cloudflare Workers 部署

单人部署使用同一个 HTTPS 域名提供网页、API 和 `/mcp`。静态资源由 Workers Static Assets 提供，账本、会话和授权记录保存在 SQLite Durable Object 中，OAuth 协议状态存入 Workers KV。首次登录会从钱迹同步。原有 Docker 数据库中的会话和写入验证记录不自动迁移。

## 本地运行和验证

使用项目 `.node-version` 指定的 Node.js 版本，运行 `npm ci`。本地开发在忽略提交的 `.dev.vars` 中设置以下值，然后运行 `npm run worker:dev`。

|变量|用途|
|---|---|
|APP_ORIGIN|本地为 `http://localhost:8787`，生产填写实际 HTTPS origin，末尾不带斜杠|
|OWNER_EMAIL|允许登录真实账本并管理 MCP 的钱迹账号邮箱|
|SESSION_KEY|64 位十六进制密钥；可用 `openssl rand -hex 32` 独立生成并安全备份|

运行 `npm run worker:build` 生成 `.cloudflare/output/`。运行 `npm run test:worker` 在本地 workerd 验证 OAuth、API Key、解绑撤销、持久化和大账本分页。Node 后端回归使用 `npm test`，网页测试使用 `npm run test:e2e`。

## 发布和自动构建

在自己的 Cloudflare 账号中使用 `npx cf auth login --device --no-browser` 完成授权。首次发布用 `npx cf deploy --prebuilt --secrets-file <本机私有 JSON 文件>` 安装上表三项生产值，后续执行 `npm run worker:deploy`。复用生产密钥和资源绑定，以继续读取加密凭据。部署后的健康检查为 `GET /api/health`，匿名访问 `/mcp` 应返回 401。

Workers Builds 连接 GitHub 仓库，生产分支为 `main`，根目录为仓库根目录。构建命令为 `npm run worker:build && npm run test:worker`，发布命令为 `npm run worker:deploy`。部署凭据由 Cloudflare Builds 保存。每次推送后可在 Cloudflare 的构建历史中核对 Git 提交、构建日志和部署结果。

## 使用公网 MCP

在网页用所有者账号登录，打开「设置 → ChatGPT / MCP」并连接当前账号。将设置页的 HTTPS MCP 地址填入客户端。ChatGPT 等客户端可选择 OAuth 并动态注册，浏览器授权页显示客户端名称、回调地址和权限。脚本可在设置页创建 API Key，并在每次请求中设置 `Authorization: Bearer <API Key>`。密钥仅在创建时显示一次。

两种授权默认只读。同步和账单写入需另行授权；写操作还需通过网页的测试账本验证。设置页可以单独撤销授权，断开账号会撤销所有外部授权。演示账号可体验网页，无法对外授权。

## 账单定时同步

Cloudflare Cron Trigger（`*/5 * * * *`）每五分钟触发一次。首次同步建立快照，随后按游标增量拉取。所有者登录后，Worker 加密保存后台同步所需的钱迹凭据，关闭网页、退出网页或断开 MCP 后仍会同步。升级时会自动沿用现有的有效登录会话或所有者的 MCP 凭据；如果没有可用凭据，或钱迹令牌已失效，请重新登录一次。网页每五分钟刷新已同步的数据，也可以点击同步立即拉取。
