# AgentRouter 自动签到（Surge）

由 Egern 版 `AgentRouter.yaml` 和 `AgentRouter.js` 移植的 Surge 模块与脚本，支持：

- 两个账号的登录签到、额度查询和今日签到日志核验
- Cookie 通过 `$persistentStore` 持久化，键名为 `agentrouter_<账号>`
- 通知策略 `always`、`change`、`fail`
- 手动运行和每日 `08:05` 定时运行
- `agentrouter.org` 与备用域名 `air-outer.com` 的分流规则

仓库中不包含原脚本里硬编码的账号和密码。

## 安装

在 Surge 的「模块」页面选择安装新模块，填入以下地址：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/AgentRouter/AgentRouter.sgmodule
```

安装后启用 **AgentRouter 自动签到**，再打开该模块的「编辑参数」，填写 `ACCOUNT_1` 和 `PASSWORD_1`。第二个账号、通知方式和策略等参数可按需调整。

模块内的两处脚本地址已经指向本仓库的 raw 文件，安装模块后无需另外下载或放置 JavaScript 文件：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/AgentRouter/AgentRouter.js
```

## 运行

- **手动运行**：在 Surge Mac 的「脚本」中运行「AgentRouter 手动签到」；Surge iOS 可长按该脚本运行，或通过快捷指令调用。
- **定时运行**：模块中的「AgentRouter 每日签到」每天 `08:05` 自动执行，已设置 `wake-system=true` 以改善 iOS 后台唤醒。
- 每个账号最多依次发起登录、额度查询、日志核验三次请求。单次请求默认超时 20 秒，脚本总超时 180 秒。

首次填写账号并保存模块参数后，可手动运行一次脚本确认登录、签到和通知是否正常。

## 模块参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `ACCOUNT_1` | 空 | 第一个账号，必填 |
| `PASSWORD_1` | 空 | 第一个账号的密码，必填 |
| `ALIAS_1` | `主号` | 第一个账号在通知中的显示名 |
| `ACCOUNT_2` | 空 | 第二个账号，可选 |
| `PASSWORD_2` | 空 | 第二个账号的密码，可选 |
| `ALIAS_2` | `备用号` | 第二个账号在通知中的显示名 |
| `BASE_URL` | `https://agentrouter.org` | 站点地址，末尾不要带 `/api` |
| `REQUEST_TIMEOUT` | `20` | 单次请求超时，单位：秒 |
| `VERIFY` | `true` | 签到成功后是否核验今日日志 |
| `NOTIFY` | `always` | `always` 每次通知；`change` 有新签到成功或失败时通知；`fail` 仅失败时通知 |
| `SHOW_COOKIE` | `false` | 是否在通知正文中显示 Cookie，仅排查问题时开启 |
| `MAIN_POLICY` | `♥️网速超快` | `agentrouter.org` 使用的策略或策略组 |
| `BACKUP_POLICY` | `DIRECT` | `air-outer.com` 使用的策略或策略组 |

`MAIN_POLICY` 和 `BACKUP_POLICY` 必须填写当前 Surge 配置中已经存在的策略或策略组。模块不能新建策略；如果配置里没有默认的 `♥️网速超快`，请把它改成自己的代理策略名称或 `DIRECT`，否则模块可能无法加载。

模块参数使用固定顺序的文本格式传递，密码中可以包含引号、反斜杠、逗号、`&`、`%` 和 `+`。请保持模块中的参数顺序不变。

## 文件

- `AgentRouter.js`：Surge 通用/定时脚本，使用 `$httpClient`、`$notification`、`$persistentStore` 和 `$done`。
- `AgentRouter.sgmodule`：Surge 模块，内含规则、手动脚本、定时脚本和参数表。
- `README.md`：安装和参数说明。

## 安全注意事项

- 账号和密码保存在你的 Surge 模块参数中，不会写入仓库或脚本日志。
- Cookie 保存在 Surge 持久化存储的 `agentrouter_<账号>` 键下。
- 开启 `SHOW_COOKIE` 后，通知正文会包含登录凭据。请不要截图或转发此类通知。
- 导出或分享模块时，请检查并清除自己的账号、密码等参数。

原 Egern 脚本与模块作者：𝗽𝗮𝗻𝗱𝗮𝕏。Surge 移植：chea08。
