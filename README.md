# Fridge AI｜自托管冰箱食材管理

家庭冰箱库存管理 Web 应用。拍照后由视觉模型识别食材，人工确认后入库；也可以手动登记、记录消耗和查看历史。项目不包含保质期管理或临期提醒。

- Next.js、TypeScript、SQLite（WAL），支持 Docker Compose 自托管。
- 可配置 OpenAI 兼容的视觉模型。库存保存在本地 SQLite 中；使用 AI 识别时，图片会发往你配置的模型服务。无需 AI 时可手动录入。
- 持久化食材、历史与备份；支持为同一食材管理常用别名。

## 获取源码

```bash
git clone https://github.com/leewithbass/fridge-ai.git
cd fridge-ai
```

## Docker Compose（NAS / Linux）

1. 执行 `cp .env.example .env`。用 `openssl rand -base64 32` 生成 `SETTINGS_SECRET`，另用 `openssl rand -base64 24` 生成登录口令 `APP_ACCESS_TOKEN`，填入 `.env`。妥善保存这两个值；更换前者会使已保存的模型密钥无法解密。
2. 执行 `mkdir -p ./data`，让容器 UID/GID `1001:1001` 可写该目录，例如在 Linux 上执行 `sudo chown 1001:1001 ./data`。极空间 NAS 也可通过目录权限管理处理。
3. 构建并启动：
   ```bash
   docker compose up -d --build
   docker compose ps
   docker compose logs --tail=100 fridge-ai
   ```
4. 在宿主机访问 `http://127.0.0.1:3080`，用 `APP_ACCESS_TOKEN` 登录。默认端口只绑定到宿主机回环地址，其他设备不能直接通过 NAS IP 访问。需要远程访问时优先使用 HTTPS 反向代理或私有网络，不要将默认 HTTP 端口直接暴露到公网。

当前 v2.2.1 源码版的生产构建仍需验收；照片识别路由的额外导出可能导致 Next.js 构建失败。测试通过不代表 Docker 已部署验证。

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
