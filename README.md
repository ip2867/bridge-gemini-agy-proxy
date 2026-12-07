# Gemini AGY 反代 (`gemini-agy-proxy`)

适用于 **[The Bridge](https://github.com/Wode44398/bridge)**（`https://github.com/Wode44398/bridge`）的第三方插件：将 `gemini.google.com` 网页版订阅额度转换为 Antigravity（AGY）/ Claude / dimensio 可用的本地反代服务。

## 主要特性

- **专为 Antigravity (AGY) 优化**：默认挂载到 `Antigravity` 模型列表，支持「标准 / 深度思考」两档推理强度切换。
- **内置本机代理 SSRF 误报修复**：运行时修补 `curl_cffi` 的 `CurlFollow.SAFE`，在本机代理（如 `http://127.0.0.1:7890`）302 跳转时不再误报 SSRF 拦截。
- **完整会话 Cookie 保留与域名注入**：粘贴整段 Cookie 时完整保留 `__Secure-OSID`、`__Secure-1PSIDCC`、`SID`、`NID` 等全部字段并按 `.google.com` 写入 CookieJar，解决 Google 强校验导致的登录页重定向。
- **防死锁快速报错**：自动识别被重定向到 Google 登录页（`boq_identityfrontendauthuiserver`）的失效 Cookie，避免 `gemini-webapi` 重试锁死锁。
- **多账号轮询与自动续期**：支持添加多个 Google 账号自动轮询、出错自动冷却与 Cookie 续期。

## 环境要求

- [The Bridge](https://github.com/Wode44398/bridge) `>= 7.05`（`pluginApi: 3`）
- 服务端机器已安装 Python `3.10+`（首次启动自动创建虚拟环境并安装 `fastapi`、`uvicorn`、`gemini-webapi`、`browser-cookie3`）
- 可访问 `gemini.google.com` 的网络或本地代理（如 `http://127.0.0.1:7890`，留空自动跟随 Bridge 出站代理）

## 在 The Bridge 中安装

1. 打开 **设置 › 扩展 › 功能扩展 › 已安装的插件 › GitHub 地址**；
2. 输入本仓库地址：`ip2867/bridge-gemini-agy-proxy`，确认安装并启用；
3. 打开 **Gemini AGY 反代** 控制面板，点击 **添加**，按下面步骤填入 Cookie 并点 **添加并测试**：
   - 用 Chrome / Edge 打开 `https://gemini.google.com/app` 并确认已登录；
   - 按 `F12` → 切到 **Network（网络）** → 按 `F5` 刷新；
   - 点第一条 `app` 请求 → 在右侧 **Request Headers** 里复制整段 `cookie:` 粘贴进面板；
4. 测试通过后点击 **刷新模型清单**，即可在 Antigravity 输入框左下角模型菜单末尾选用你的 Gemini 网页版模型。

## 注意事项

- 仅限个人自用，请遵守 Google 服务条款。
- Cookie 凭证仅保存在你本机 Bridge 插件数据目录，页面仅展示脱敏片段，不会上传到任何第三方服务器。
