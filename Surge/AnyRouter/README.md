# AnyRouter 自动抓取凭据与签到（Surge）

这套脚本在 Surge 中完成两件事：

1. 浏览器打开 AnyRouter 时，自动从 HTTPS 请求和刷新响应中抓取登录凭据。
2. 每天定时使用保存的 Cookie 刷新短期访问令牌，查询当天签到状态，未签到时自动签到。

凭据只保存在本机 Surge 的 `persistentStore` 中（键名 `anyrouter_auth_v1`）。脚本不会把 Token、Cookie 或 Session ID 写入日志或通知，也不会把凭据发送到 AnyRouter 以外的站点。

## 安装

在 Surge 的「模块」页面选择安装新模块，填入以下地址：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/AnyRouter/AnyRouter.sgmodule
```

模块中的脚本地址已经指向本仓库的 raw 文件，安装后不需要另外下载或放置 JavaScript 文件：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/AnyRouter/anyrouter_capture_surge.js
https://raw.githubusercontent.com/chea08/Script/main/Surge/AnyRouter/anyrouter_checkin_surge.js
```

安装并启用 **AnyRouter 自动签到** 后，确认 Surge 已开启 `MITM` 和 `Scripting`，并已安装、信任 Surge 的 MITM 根证书；否则 HTTPS 请求不会被脚本读取。模块会向 MITM 域名列表追加 `anyrouter.top`。

启用模块后，在浏览器打开或完整刷新 `https://anyrouter.top/profile`，并确认已登录。

## 模块内容

- `AnyRouter_Capture_Request`：从 `/api/` 请求中读取 `Authorization`、Cookie、`X-Auth-Session`、`New-Api-User` 和浏览器 User-Agent。
- `AnyRouter_Capture_Refresh`：从 `/api/user/auth/refresh` 的成功响应中读取新的访问令牌、Session ID、用户信息及轮换后的 Cookie。失败的刷新响应不会覆盖已有凭据。
- `AnyRouter_Daily_Checkin`：每天 09:00（按设备本地时区）运行签到脚本，总超时 120 秒，并设置了 `wake-system=true` 以改善 iOS 后台唤醒。

## 确认抓取成功

刷新个人资料页后，在 Surge 的脚本日志中搜索 `[AnyRouter]`。第一次成功保存登录凭据（包括登录 Cookie）时会看到类似日志：

```text
[AnyRouter] 登录凭据已抓取（含登录 Cookie）（账号：你的用户名）
```

同时会收到一次「AnyRouter 登录 Cookie 已抓取」的本机通知。若只抓到令牌、没有抓到登录 Cookie，脚本会明确提示并要求完整刷新已登录页面；这时自动签到尚未就绪。日志不会显示凭据内容。

抓取脚本兼容两种页面状态：

- 页面加载时调用 `/api/user/auth/refresh`：保存刷新响应返回的新令牌、Session ID 和轮换后的 Cookie。
- 页面已有登录状态并发出带 `Authorization: Bearer ...` 的 API 请求：从请求头保存令牌和 Cookie。

只带 WAF Cookie、尚未登录的请求会被忽略，不会把无效 Cookie 当成登录凭据。

## 签到流程

可以等待每天 09:00 的定时任务，也可以在 Surge 的脚本列表中手动运行一次 `AnyRouter_Daily_Checkin`。脚本会：

1. 读取本机保存的 Cookie 和 Session ID，调用刷新接口获取新的短期 Bearer Token，并保存刷新后的 Cookie 和 Session ID。
2. 按北京时间计算当月月份，调用 `GET /api/user/checkin?month=YYYY-MM` 查询状态。
3. 当天未签到时调用 `POST /api/user/checkin` 提交签到；当天已签到则不重复提交。
4. 若旧接口路径返回 404，则兼容尝试 `/api/user/sign_in`。

完成后会根据结果发送本机通知：签到成功、今日已签到、签到未开启、需要重新登录或自动签到失败。

## 什么时候需要重新登录

AnyRouter 的访问令牌只保存在页面内存中，长期登录态来自浏览器 Cookie。以下情况脚本会发送「AnyRouter 需要重新登录」：

- 刷新接口在去掉旧 Session ID 后仍返回 HTTP 401，表示登录会话已经失效。
- 发起签到请求时令牌被拒绝，并且自动刷新重试一次后仍失败。
- 本地只有已过期的访问令牌，且没有可用于刷新的登录 Cookie。

收到通知后，在浏览器重新打开 `https://anyrouter.top/profile` 并完成登录，保持 Surge 和本模块开启即可。页面加载时的新请求会自动覆盖旧凭据。

如果站点要求 Turnstile 人机验证，脚本不会绕过验证，并会提醒你到网页上手动签到一次。

## 凭据与排障

- 自动抓取依赖 Surge 的 HTTPS MITM。若完全没有 `[AnyRouter]` 日志，请先检查 Surge 的 MITM 是否开启、根证书是否受信任、模块是否启用，以及浏览器流量是否确实经过 Surge。
- 只在登录成功并且页面发出了 AnyRouter 的 API 请求后才会保存凭据。启用模块后需要完整刷新一次页面，或点击会触发 API 请求的页面。
- `anyrouter_auth_v1` 中保存的是可访问账号的本地登录凭据。不要把 Surge 持久存储或包含真实凭据的调试输出分享给他人。
- 可在模块的 `AnyRouter_Daily_Checkin` 条目中使用 Surge 的 `argument=token=...` 或 `argument=cookie=...` 临时覆盖已抓取凭据；正常使用不需要填写。

## 文件

- `AnyRouter.sgmodule`：Surge 模块，包含 MITM 域名、自动抓取与每日签到任务。
- `anyrouter_capture_surge.js`：自动抓取脚本，同时处理 `http-request` 与刷新接口的 `http-response`。
- `anyrouter_checkin_surge.js`：签到脚本，刷新令牌、检查状态并提交签到。
- `tests/test_anyrouter.js`：本地离线测试，不访问真实站点。

## 本地验证

在 `Surge/AnyRouter` 目录运行：

```sh
node --check anyrouter_capture_surge.js
node --check anyrouter_checkin_surge.js
node tests/test_anyrouter.js
```

当前共 18 项离线测试，覆盖请求抓取、数组格式请求头、刷新响应抓取、失败不覆盖已有凭据、完整签到、已签到跳过、并发刷新与会话不匹配重试、401 去掉旧 Session ID 后重试、旧接口兼容、Turnstile、429 和敏感信息脱敏。

这些测试使用模拟的 Surge 环境，不会向真实 AnyRouter 站点发送签到请求。实网签到效果需要在 Surge 中安装模块并刷新网页确认抓取成功后，再观察定时任务或手动运行结果。
