# Fridge AI｜自托管冰箱食材管理

轻量、单容器自托管的家庭冰箱库存管理 Web 应用（移动端优先布局）。拍照、上传小票或订单截图后，由视觉模型识别出食材草稿，人工确认后再入库；无需 AI 时也可以手动登记、搜索库存、一键标记用完并随时撤销/恢复。

项目刻意保持克制：**专注于「冰箱里现在有什么」和「快速录入/消耗」**，不包含保质期预测或临期提醒。

## 功能介绍

- **库存清单（`/`）**：展示在库食材、包装规格与购买日期；支持按名称、规格或别名实时搜索；点击左侧圆圈一键标记「用完」，底部提示支持立即撤销；右上角 `+` 可手动快速添加食材。
- **拍照 / 小票入库（`/capture`）**：一次最多上传 5 张 JPEG / PNG / WebP 图片（食材照片、纸质小票、订单截图），调用你配置的 OpenAI 兼容视觉模型进行识别；若存在未完成的待确认批次，可从页面下方继续处理。
- **草稿校对（`/ingest/[batchId]`）**：识别结果先保存为可自动保存的草稿，不会直接写入库存。支持勾选/取消、修改标准名称、手动补录或删除行、勾选「记住别名」，遇到疑似重复入库时会给出二次确认提示，确认后一键批量入库。
- **操作历史与恢复（`/history`）**：按时间记录入库、编辑、扣减、用完、丢弃与恢复等变更，支持分页加载更多；最新且未被后续操作覆盖的记录可点击「恢复」回退。
- **设置与别名管理（`/settings`）**：支持配置自定义 OpenAI 兼容接口（Base URL、加密保存的 API Key、视觉模型名称）并在线测试连接；可控制「识别后自动删除原图」与「保留历史别名映射」；集中查看/删除已记住的别名并显示最近备份日期。
- **本地存储与安全**：库存、保留图片与自动备份均持久化在本地 SQLite（WAL），API Key 使用 `SETTINGS_SECRET` 加密存于后端，不向前端暴露；支持 `AI_PRIVATE_ALLOWLIST` 访问受信任的局域网模型服务；容器启动迁移前会自动备份，默认每 24 小时检查一次每日备份。

## 技术栈

- Next.js 16（App Router、standalone 部署）· TypeScript · Tailwind CSS v4
- Drizzle ORM · SQLite（`better-sqlite3`，WAL 模式）· `sharp` · Zod
- Docker Compose 单容器自托管（支持 `amd64` / `arm64`）

## 界面截图

> 以下为本地演示数据截图（移动端 `390×844` 视口）。

<table>
  <tr>
    <th align="center">库存清单</th>
    <th align="center">拍照入库</th>
    <th align="center">草稿校对</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/inventory.png" alt="库存清单" width="240" /></td>
    <td align="center"><img src="docs/screenshots/capture.png" alt="拍照入库" width="240" /></td>
    <td align="center"><img src="docs/screenshots/review.png" alt="草稿校对" width="240" /></td>
  </tr>
  <tr>
    <th align="center">操作历史</th>
    <th align="center">系统设置</th>
    <th align="center"></th>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/history.png" alt="操作历史" width="240" /></td>
    <td align="center"><img src="docs/screenshots/settings.png" alt="系统设置" width="240" /></td>
    <td align="center"></td>
  </tr>
</table>

## 获取源码

```bash
git clone https://github.com/leewithbass/fridge-ai.git
cd fridge-ai
```

## Docker Compose（NAS / Linux）

1. 执行 `cp .env.example .env`。用 `openssl rand -base64 32` 生成 `SETTINGS_SECRET` 并填入 `.env`。妥善保存该密钥，更换后将无法解密已保存的模型 API Key。
2. 执行 `mkdir -p ./data`，让容器 UID/GID `1001:1001` 可写该目录，例如在 Linux 上执行 `sudo chown 1001:1001 ./data`。极空间 NAS 也可通过目录权限管理处理。
3. 构建并启动：
   ```bash
   docker compose up -d --build
   docker compose ps
   docker compose logs --tail=100 fridge-ai
   ```
4. 在宿主机访问 `http://127.0.0.1:3080`，或在同一局域网内的其他设备访问 `http://<宿主机局域网IP>:3080` 即可使用。应用仅供受信任的内网使用，能访问服务的设备均可修改库存和设置。如仅需本机访问，可将 Compose 端口改为 `127.0.0.1:3080:3000`。

## 可选 AI 配置

在应用设置中填写服务的 Base URL、API Key 和可接收图片的模型，先测试连接再上传。也可以通过 `.env` 的 `AI_BASE_URL`、`AI_API_KEY`、`AI_MODEL` 配置回退。只有访问受信任的局域网模型服务时才设置 `AI_PRIVATE_ALLOWLIST`，填写精确的 origin，不要添加不认识的服务。请勿将真实 `.env`、数据目录或备份提交到仓库。

## 备份与恢复

SQLite 文件、保留图片及备份都在宿主机的 `./data`。请定期将备份目录复制到另一处安全位置，并单独保管原来的 `SETTINGS_SECRET`。自动备份默认每 24 小时检查一次。恢复前请停止应用写入，并将下例中的快照路径换成实际存在的文件：

```bash
docker compose stop fridge-ai
docker compose run --rm --no-deps --entrypoint node fridge-ai \
  scripts/restore.mjs /data/backups/daily/实际快照.db --confirm-stopped
docker compose start fridge-ai
```

只有恢复成功后再启动服务。恢复脚本会校验数据库；还原图片时会覆盖同名文件，但不会自动清理现有目录中的其他图片。

## 本地开发与检查

建议使用 Node.js 22。开发环境可将 `.env.example` 复制为 `.env.local`，填好两个必填密钥，把 `DATABASE_PATH` 改成项目内可写路径（例如 `./data/fridge.db`），另执行 `mkdir -p data`。

```bash
npm ci
node --env-file=.env.local scripts/migrate.mjs
npm run dev
npm test
```

开发入口默认为 `http://localhost:3000`。`npm test` 运行项目现有测试；不覆盖生产容器和真实视觉接口。

## PWA 支持（待完善）

目前仅提供基础 Web App Manifest（`src/app/manifest.ts` → `/manifest.webmanifest`、`public/icon.svg`）和底部安全区样式，尚未实现完整 PWA，暂缓处理。后期完善时需处理以下事项：

### 代码侧补齐
- 生成 PNG 图标：`192×192`、`512×512`（含 `maskable`）写入 `manifest.ts`，以及 `180×180` `apple-touch-icon`。
- 在 `src/app/layout.tsx` 补充 `appleWebApp`、`icons.apple` 和 `viewportFit: 'cover'`，并统一 `layout.tsx`（`#f7f9f7`）与 `manifest.ts`（`#4e8c62`）的 `themeColor`。
- 增加轻量 Service Worker，且仅在 `window.isSecureContext` 为 `true` 时注册，避免 HTTP 环境下报错。

### 部署侧要求（局域网 HTTP 限制）
- 现代浏览器在纯局域网 HTTP（`http://<局域网IP>:3080`）下会禁用 Service Worker 和 Chrome / Edge 原生 PWA 安装弹窗；代码补齐后，iOS Safari 可通过「分享 → 添加到主屏幕」实现独立图标和全屏打开，但仍无离线缓存。
- 如需完整 PWA，需通过 HTTPS 访问，可选方案：
  1. **域名 + DNS-01 证书 + 内网反代**（如 NAS 自带反代、Lucky 或 Caddy；不暴露公网端口，若 `443` 被占用可改用其他端口，并注意路由器 DNS 重绑定保护）。
  2. **Tailscale HTTPS**（`tailscale serve`）。
  3. **自建内网 CA**（`mkcert` / Caddy `tls internal`，需在每台手机手动信任根证书）。
- 如改用公网 VPS 反代（如宝塔 Nginx + frp / Tailscale）：因本应用**无内置登录鉴权**，务必配置访问控制（如 Basic Auth，并留意静态 manifest/图标路径的放行），同时按需调大 `client_max_body_size` 以支持上传图片。

