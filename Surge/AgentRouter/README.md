# AgentRouter 自动签到与 Cookie 抓取（Surge）

由 Egern 版 `AgentRouter.yaml` 和 `AgentRouter.js` 移植的 Surge 模块与脚本，支持：

- 一个或两个账号的登录签到、额度查询和今日签到日志核验（第二个账号可留空）
- 抓取浏览器经过 Surge 访问 AgentRouter 时请求头中的 Cookie（需启用 MITM）
- 通过通知一键复制最近抓取的 Cookie，也可手动运行脚本查看
- 签到 Cookie 通过 `$persistentStore` 持久化，键名为 `agentrouter_<账号>`
- 通知策略 `always`、`change`、`fail`
- 手动运行和每日 `08:05` 定时运行
- `agentrouter.org` 与备用域名 `air-outer.com` 的分流规则

仓库中不包含原脚本里硬编码的账号和密码。

## 安装

在 Surge 的「模块」页面选择安装新模块，填入以下地址：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/AgentRouter/AgentRouter.sgmodule
```

安装后启用 **AgentRouter 自动签到**，再打开该模块的「编辑参数」，只需填写 `ACCOUNT_1` 和 `PASSWORD_1` 即可使用。`ACCOUNT_2` 和 `PASSWORD_2` 默认值为“可选”，保持默认值即可跳过第二个账号；如需双账号，再同时填写这两项。通知方式和策略等参数可按需调整。

模块内的脚本地址已经指向本仓库的 raw 文件，安装模块后无需另外下载或放置 JavaScript 文件：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/AgentRouter/AgentRouter.js
https://raw.githubusercontent.com/chea08/Script/main/Surge/AgentRouter/AgentRouter.cookie.js
```

## 抓取浏览器 Cookie

模块新增了两个 Cookie 抓取脚本：

- **AgentRouter Cookie 抓取**：`type=http-request` 脚本，匹配 `agentrouter.org`、`*.agentrouter.org`、`air-outer.com`、`*.air-outer.com`。浏览器或 App 通过 Surge 访问这些域名时，脚本读取请求头里的 `Cookie`；有变化就保存，并立即按原样放行请求，不修改、不阻断流量。
- **AgentRouter 查看抓取 Cookie**：`type=generic` 脚本，手动运行后读取最近一次保存的 Cookie；点按通知即可复制到剪贴板。

要抓到 HTTPS 请求中的 Cookie，请先完成以下准备：

1. 安装并启用本模块。
2. 在 Surge 中打开 **HTTPS 解密（MITM）** 总开关。模块会把上述四个域名追加到 MITM hostname 列表。
3. 安装 Surge 的 CA 证书并在系统中信任：
   - iOS：按 Surge 提示安装 CA 证书，再到「设置 → 通用 → 关于本机 → 证书信任设置」开启完全信任。
   - macOS：按 Surge 提示安装并信任 CA 证书，在钥匙串中设为「始终信任」。

完成后，在浏览器中打开并登录 `https://agentrouter.org`，正常使用页面即可：

- 首次抓取：推送「已抓取 Cookie」通知，点按通知可复制 Cookie。
- 同一账号 Cookie 变化或续期：静默更新，不重复通知。
- `New-API-User` 请求头变化（切换账号）：推送「已更新账号 Cookie」通知，点按可复制新的 Cookie。
- 游客请求或不带 Cookie 的请求：直接放行，不会覆盖已保存的 Cookie。
- 手动查看：在 Surge 的脚本列表中运行「AgentRouter 查看抓取 Cookie」，点按通知即可复制。若尚未抓取到，会提示检查模块和 MITM 设置。

抓取的是请求头中的完整 Cookie，因此也包括网页脚本无法读取的 `HttpOnly` Cookie。保存位置为 `$persistentStore` 的 `agentrouter_captured_cookie_v1` 键，内容为 JSON：

```json
{
  "cookie": "抓取到的 Cookie 字符串",
  "userId": "从 New-API-User 请求头识别到的用户 ID",
  "date": "YYYY-MM-DD",
  "updatedAt": 1700000000000,
  "source": "http-request"
}
```

通知的剪贴板动作需要 Surge iOS 5.11+ 或 Surge Mac 5.7+。

`SHOW_COOKIE` 默认为 `false`，通知正文不会显示 Cookie。只有在排查问题时才把它设为 `true`；此时通知正文会包含 Cookie，请不要截图或转发。

## 自动签到

- **手动运行**：在 Surge Mac 的「脚本」中运行「AgentRouter 手动签到」；Surge iOS 可长按该脚本运行，或通过快捷指令调用。
- **定时运行**：模块中的「AgentRouter 每日签到」每天 `08:05` 自动执行，已设置 `wake-system=true` 以改善 iOS 后台唤醒。
- 每个账号最多依次发起登录、额度查询、日志核验三次请求。单次请求默认超时 20 秒，脚本总超时 180 秒。

首次填写账号并保存模块参数后，可手动运行一次脚本确认登录、签到和通知是否正常。

登录成功后，签到脚本会把登录接口返回的 Cookie 保存到 `agentrouter_<账号>`，用于后续额度查询和日志核验。这个键与浏览器 Cookie 抓取使用的 `agentrouter_captured_cookie_v1` 相互独立。

## 模块参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `ACCOUNT_1` | 空 | 第一个账号，必填 |
| `PASSWORD_1` | 空 | 第一个账号的密码，必填 |
| `ALIAS_1` | `主号` | 第一个账号在通知中的显示名 |
| `ACCOUNT_2` | `可选` | 第二个账号，可选；保持默认值跳过 |
| `PASSWORD_2` | `可选` | 第二个账号的密码，可选；保持默认值跳过 |
| `ALIAS_2` | `备用号` | 第二个账号在通知中的显示名 |
| `BASE_URL` | `https://agentrouter.org` | 站点地址，末尾不要带 `/api` |
| `REQUEST_TIMEOUT` | `20` | 单次请求超时，单位：秒 |
| `VERIFY` | `true` | 签到成功后是否核验今日日志 |
| `NOTIFY` | `always` | `always` 每次通知；`change` 有新签到成功或失败时通知；`fail` 仅失败时通知 |
| `SHOW_COOKIE` | `false` | 是否在通知正文中显示 Cookie（签到通知与 Cookie 抓取通知均受此控制），仅排查问题时开启 |
| `MAIN_POLICY` | `Proxy` | `agentrouter.org` 使用的策略或策略组 |
| `BACKUP_POLICY` | `DIRECT` | `air-outer.com` 使用的策略或策略组 |

`MAIN_POLICY` 和 `BACKUP_POLICY` 必须填写当前 Surge 配置中已经存在的策略或策略组。模块不能新建策略；如果你的配置没有 `Proxy`，请在模块参数中改成已有的代理策略名称或 `DIRECT`。

模块参数使用固定顺序的文本格式传递，密码中可以包含引号、反斜杠、逗号、`&`、`%` 和 `+`。请保持模块中的参数顺序不变。

## 文件

- `AgentRouter.js`：Surge 通用/定时脚本，负责登录、签到、额度查询和日志核验。
- `AgentRouter.cookie.js`：Surge `http-request`/通用脚本，负责抓取、保存、查看和复制浏览器 Cookie。
- `AgentRouter.sgmodule`：Surge 模块，内含 MITM 配置、规则、签到脚本、Cookie 抓取脚本和参数表。
- `README.md`：安装和参数说明。

## 安全注意事项

- 账号和密码保存在你的 Surge 模块参数中，不会写入仓库或脚本日志。
- 签到 Cookie 保存在 Surge 持久化存储的 `agentrouter_<账号>` 键下。
- 浏览器抓取的 Cookie 保存在 `agentrouter_captured_cookie_v1` 键下，并可通过通知复制到剪贴板。
- 开启 `SHOW_COOKIE` 后，通知正文会包含登录或会话凭据。请不要截图或转发此类通知。
- 导出或分享模块时，请检查并清除自己的账号、密码等参数。

原 Egern 脚本与模块作者：𝗽𝗮𝗻𝗱𝗮𝕏。Surge 移植：chea08。
