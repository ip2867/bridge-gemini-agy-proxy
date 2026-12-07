# Gemini AGY 反代 (`gemini-agy-proxy`)

将 `gemini.google.com` 网页版订阅额度转换为 Antigravity（AGY）/ Claude / dimensio 可用的本地反代插件（The Bridge 第三方插件）。

## 主要特性

- **专为 Antigravity (AGY) 优化**：默认挂载到 `Antigravity` 模型列表，支持标准 / 深度思考两档推理强度切换。
- **内置本机代理 SSRF 误报修复**：运行时修补 `curl_cffi` 的 `CurlFollow.SAFE`，在本机代理（如 `http://127.0.0.1:7890`）302 跳转时不再误报 SSRF 拦截。
- **完整会话 Cookie 保留与域名注入**：粘贴整段 Cookie 时完整保留 `__Secure-OSID`、`__Secure-1PSIDCC`、`SID`、`NID` 等全部字段并按 `.google.com` 写入 CookieJar，解决 Google 强校验导致的登录页重定向。
- **防死锁快速报错**：自动识别被重定向到 Google 登录页（`boq_identityfrontendauthuiserver`）的失效 Cookie，避免 `gemini-webapi` 重试锁死锁。
- **多账号轮询与自动续期**：支持添加多个 Google 账号自动轮询、出错自动冷却与 Cookie 续期。

## 在 The Bridge 中安装

1. 打开 **设置 › 扩展 › 功能扩展 › 已安装的插件 › GitHub 地址**；
2. 输入本仓库地址（`ip2867/bridge-gemini-agy-proxy`）并确认安装；
3. 打开 **Gemini AGY 反代** 控制面板，添加你在浏览器登录 `gemini.google.com/app` 后复制的整段 `Cookie` 请求头并点击 **测试**；
4. 测试通过后点击 **刷新模型清单**，即可在 Antigravity 输入框左下角模型菜单末尾选用你的 Gemini 网页版模型。

> 仅限个人自用。Cookie 凭证仅保存在你本机 Bridge 插件数据目录，不会上传到任何第三方服务器。
