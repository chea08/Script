# 南梁 API（api.llm.pm）自动抓取凭据与签到（Surge）

这套脚本在 Surge 中完成两件事：

1. 浏览器打开南梁 API（`https://api.llm.pm`）时，自动从 HTTPS 请求与认证响应中抓取登录凭据（含长期刷新 Cookie `new_api_refresh`）。
2. 每天定时自动使用刷新 Cookie 换取短期访问令牌并持久保存轮换后的 Cookie，查询当天签到状态，未签到时自动签到（兼容阿里云 ESA WAF 挑战与新版 New API 认证轮换机制）。

凭据只保存在本机 Surge 的 `persistentStore` 中（键名 `llmpm_auth_v1`），与 AnyRouter 等其他站点完全隔离。脚本不会把 Token、Cookie 或 Session ID 写入日志或通知，也不会把凭据发送到 `api.llm.pm` 以外的站点。

## 安装

在 Surge 的「模块」页面选择安装新模块，填入以下地址：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/LLMPM/LLMPM.sgmodule
```

模块中的脚本地址已经指向本仓库的 raw 文件，安装后不需要另外下载或放置 JavaScript 文件：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/LLMPM/llmpm_capture_surge.js
https://raw.githubusercontent.com/chea08/Script/main/Surge/LLMPM/llmpm_checkin_surge.js
```

安装并启用 **南梁 API 自动签到** 后，确认 Surge 已开启 `MITM` 和 `Scripting`，并已安装、信任 Surge 的 MITM 根证书；否则 HTTPS 请求不会被脚本读取。模块会自动向 MITM 域名列表追加 `api.llm.pm`。

## 模块内容

- `LLMPM_Capture_Request`：从 `/api/` 请求中读取 `Authorization`、Cookie、`X-Auth-Session`、`New-Api-User` 和浏览器 User-Agent。
- `LLMPM_Capture_Refresh`：从 `/api/user/auth/refresh`、`/api/user/login*`、`/api/user/passkey/login*`、`/api/oauth/*` 的成功响应中读取新的访问令牌、Session ID、用户信息及 `Set-Cookie`（含 `new_api_refresh`）。失败响应或验证页 HTML 不会覆盖已有凭据。
- `LLMPM_Daily_Checkin`：每天 09:00（按设备本地时区）运行签到脚本，总超时 120 秒，并设置了 `wake-system=true` 以改善 iOS 后台唤醒。

## 确认抓取成功

启用模块后，在浏览器打开 `https://api.llm.pm/profile` 并执行一次 **完整刷新（或重新登录）**。

- 抓到真正的长期刷新 Cookie（`new_api_refresh`）时，会收到 Surge 通知 **`南梁 API 登录凭据已就绪（已抓到长期刷新 Cookie）`**，并在脚本日志中看到：

  ```text
  [LLMPM] 登录凭据已抓取（含刷新 Cookie）（账号：你的用户名）
  ```

- 若只拦截到普通 API 请求（浏览器仅在 `/api/user/auth/*` 路径发送 `new_api_refresh`，普通接口只带 `new_api_has_session=1`），脚本会明确提示 **`南梁 API 尚未抓到刷新 Cookie`**，请完整刷新个人资料页或重新登录一次即可。

## 签到流程

可以等待每天 09:00 的定时任务，也可以在 Surge 的脚本列表中手动运行一次 `LLMPM_Daily_Checkin`。脚本会：

1. 所有 `$httpClient` 请求显式设置 `'auto-cookie': false`，完整捕获并持久化响应 `Set-Cookie`（包括每次刷新轮换的新 `new_api_refresh`）。
2. 仅在请求 `/api/user/auth/refresh` 时携带 `new_api_refresh` 与合法 `Origin`/`Referer`，换取新的短期 Bearer Token 并写回持久存储。
3. 若站点开启阿里云 ESA / Tengine WAF 验证页（HTTP 200 HTML `arg1`），自动静态计算 `acw_sc__v2` 并透明重试（最多 2 次）。
4. 按北京时间计算当月月份，调用 `GET /api/user/checkin?month=YYYY-MM` 查询状态。
5. 当天未签到时调用 `POST /api/user/checkin` 提交签到并按站点币种（CNY `¥`）换算展示获得额度；当天已签到则不重复提交。若接口路径返回 404，兼容尝试 `/api/user/sign_in`。

## 可选手动参数（调试用）

可在 Surge Cron 脚本参数（`argument=`）中临时指定凭据（不会覆盖已持久化的登录凭据）：

- `token=YOUR_BEARER_TOKEN`
- `cookie=new_api_refresh=...; new_api_has_session=1`

## 运行本地测试

```bash
node --check llmpm_capture_surge.js
node --check llmpm_checkin_surge.js
node tests/test_llmpm.js
```
