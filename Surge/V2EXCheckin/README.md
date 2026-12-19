# V2EX 自动签到（Surge）

V2EX 多账号每日签到 Surge 模块与脚本，支持自动保存多个账号的 Cookie，并在每日定时任务中逐个账号签到。适配 iOS Surge 与新版 V2EX 页面。

## 功能

- 支持多个 V2EX 账号，自动合并和去重账号记录
- 直接读取 V2EX 请求中的 Cookie，不再依赖页面用户名解析，登录后访问任意 V2EX 页面即可保存
- 仅保存包含 `A2` 的登录 Cookie，忽略匿名访问产生的 `PB3_SESSION`
- 兼容旧版 `v2ex_cookie` 单账号数据，首次运行自动迁移
- Cookie 自动续期，重定向仅允许 V2EX 域名
- 优先访问 `edge.v2ex.com`，失败时自动回退到 `www.v2ex.com`
- 逐个账号顺序签到，单个账号失效不影响其他账号
- 每个账号单独发送签到结果通知，包含连续签到天数、奖励或余额
- Cron 默认每天 00:10 执行，可通过模块参数 `CronExp` 修改

## 文件

- [v2ex_checkin.js](./v2ex_checkin.js)：Surge 脚本
- [v2ex_checkin.sgmodule](./v2ex_checkin.sgmodule)：Surge 模块

## 安装

在 Surge 的「模块」页面选择安装新模块，填入以下地址：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/V2EXCheckin/v2ex_checkin.sgmodule
```

模块内的抓取脚本和定时脚本地址都已经指向本仓库，无需另外下载或放置 JavaScript 文件。

如果之前安装过旧版模块，请先删除或停用旧版模块，再安装本模块。

## 添加账号

1. 在 Safari 中登录第一个 V2EX 账号。
2. 打开 `https://www.v2ex.com/` 或任意 V2EX 页面（也可以打开个人主页）。
3. 看到 Surge 通知「Cookie 已保存」后，退出当前账号并登录下一个账号。
4. 重复以上步骤，直到所有账号都添加完成。

模块只保存包含 `A2` 的登录 Cookie，因此未登录状态访问 V2EX 不会覆盖已保存账号。全部账号添加完成后，可以在 Surge 中手动运行一次 `v2ex_checkin` 脚本确认结果；首次签到时脚本也会自动补全账号用户名。之后 Cron 会按顺序为所有已保存账号签到，并为每个账号分别发送通知。

## 兼容旧版

如果之前使用过单账号版本，旧的 `v2ex_cookie` 会自动迁移为多账号存储 `v2ex_accounts`，无需重新抓取第一个账号。

## 注意事项

- Cookie 保存在 Surge 持久化存储的 `v2ex_accounts` 键中，请勿导出或分享包含 Cookie 的数据。
- 如果某个账号的 Cookie 失效，请重新登录该账号并打开 V2EX 页面；其他账号仍会正常签到。
- 原单账号脚本与模块来自 52Lxcloud，本项目在其基础上增加多账号支持并适配新版 V2EX。
