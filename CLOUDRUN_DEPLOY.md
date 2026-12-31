# openGym — Google Antigravity Remote (Cloud Run Starter Tier) 部署指南

本项目已在根目录适配为 **单容器 Cloud Run + Cloud Firestore 持久化** 架构，可直接通过 **Google Antigravity Remote** 免绑卡免费部署（个人 Google AI Pro / Ultra 账号）。

## 已完成的改造内容

- **单容器整合（[Dockerfile](./Dockerfile)）**：合并 React 前端构建产物、`catalogue/media` 动作动画、Node.js API 与单源反向代理，统一监听 `0.0.0.0:$PORT`（默认 `8080`）。
- **Cloud Firestore 持久化（[cloudrun/firestore-sync.mjs](./cloudrun/firestore-sync.mjs)）**：
  - 容器冷启动时自动从 Firestore 集合 `opengym_files` 拉取账号、Passkey、会话密钥和训练记录到 `/tmp/opengym-data`。
  - 每次写操作（注册、登录、保存训练记录等）在返回 `200` 前同步写回 Firestore，Cloud Run 缩容到 0 或重启**不丢数据**。
  - 同时支持默认库与命名库（通过 `FIRESTORE_DATABASE_ID` 环境变量指定）。
- **开箱即用鉴权（[cloudrun/server.mjs](./cloudrun/server.mjs)）**：
  - 默认开启 `FIRST_USER_ADMIN=1`（首个注册账号为管理员）、`PASSWORD_LOGIN=1`（账号密码登录 + Passkey 双支持）、`DEFAULT_LANG=zh-CN`。
  - 若部署时未提前指定 `ORIGIN` / `RP_ID`，首次访问时会自动根据请求 `Host` 推导 HTTPS 域名和 `RP_ID`；也支持后续通过环境变量显式固定。

## 环境变量说明

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8080` | Cloud Run 自动注入的监听端口 |
| `FIRESTORE_ENABLED` | Cloud Run 上自动开启 | 设为 `1` 开启 Firestore 同步，`0` 关闭 |
| `FIRESTORE_DATABASE_ID` | 空（默认库） | 若 Starter Tier 使用命名 Firestore 数据库，填入数据库名 |
| `FIRESTORE_COLLECTION` | `opengym_files` | Firestore 集合名 |
| `ORIGIN` | 首次请求自动识别 | 建议部署拿到域名后显式设为 `https://<你的域名>.cloud.run` |
| `RP_ID` | 首次请求自动识别 | 建议显式设为 `<你的域名>.cloud.run`（Passkey 域名绑定） |
| `FIRST_USER_ADMIN` | `1` | 首个注册用户自动成为管理员 |
| `PASSWORD_LOGIN` | `1` | 允许用户名+密码登录（方便移动端/无 Passkey 环境） |
| `DEFAULT_LANG` | `zh-CN` | 默认中文界面 |

> **重要**：Cloud Run 必须保持 **单实例（`--max-instances=1`）**，避免多实例并发写本地文件缓存冲突（Cloud Run Starter Tier 默认即为单实例）。

## 在 Antigravity Remote 一键部署步骤

1. 将本目录推送到你的 GitHub 仓库（注意 `.gitignore` 已自动排除本地 `data/` 和 `.env`，不会泄露隐私）。
2. 在 Antigravity 客户端切换环境为 **Remote**（或访问 `https://antigravity.google`）。
3. 把下面这段提示词直接发给 Remote Agent：

```text
请从我的 GitHub 仓库 <你的仓库地址> 拉取 openGym 代码，使用根目录的 Dockerfile 部署到 Google Cloud Run（Starter Tier 免费托管，单实例 max-instances=1，内存至少 512Mi）：
1. 在当前 Google Cloud 项目中启用 Cloud Firestore，如果使用命名数据库请把数据库名通过环境变量 FIRESTORE_DATABASE_ID 传给 Cloud Run，并设置 FIRESTORE_ENABLED=1。
2. 允许公开访问，部署完成后拿到分配的 https://*.cloud.run 域名，再把 ORIGIN=https://<域名> 和 RP_ID=<域名> 更新到 Cloud Run 环境变量中，确保 Passkey 和密码登录都正常。
3. 验证 /healthz 和 /api/health 返回 200 后把访问链接发给我。
```
