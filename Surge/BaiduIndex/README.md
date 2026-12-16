# 百度首页纯净搜索（Surge Mock）

HTML 来源于 Keywos/rule 的 `script/baidu_index/html/index.html`，于 2026-12-16 从本地 Surge 缓存恢复。原链接已返回 404。本模块使用 HTTP Mock（配置节名为 `[Map Local]`）直接返回 HTML，无需 JavaScript 响应脚本。

## 安装

在 Surge 的模块页面添加以下 URL：

```text
https://raw.githubusercontent.com/chea08/Script/main/Surge/BaiduIndex/BaiduIndex.sgmodule
```

开启模块、HTTP Mock/本地映射和 HTTPS 解密，并确保 Surge 的 MITM 证书已经安装且受信任。

如果主配置已经有 Keywos 旧地址对应的 `[Map Local]` 规则，删除旧规则，避免重复。安装此模块后不需要再添加相同的 Mock 规则。

## 直接复制规则

也可不安装模块，直接把以下规则合并到已有配置的相应节：

```ini
[Map Local]
^https?:\/\/(?:www|m)\.baidu\.com(?:\/|\/\?(tn=&)?from=\w+)?$ data-type=file data=https://raw.githubusercontent.com/chea08/Script/main/Surge/BaiduIndex/index.html status-code=200 header="Content-Type: text/html; charset=utf-8"

[MITM]
hostname = www.baidu.com, m.baidu.com
```

已有 `[MITM] hostname` 时，将这两个域名追加到原列表。

## 文件与行为

- `index.html`：静态百度首页，保留 GET `/s` 搜索表单和输入参数 `word`。
- `BaiduIndex.sgmodule`：Surge 模块，匹配 `www.baidu.com` / `m.baidu.com` 的首页以及原规则支持的 `from` 参数；不匹配 `/s` 搜索结果页。
- HTML 移除了缓存中包含固定标识及过期地址的 `<noscript>` 跳转，避免禁用脚本时重定向。
- 本模块仅替换首页；搜索结果页广告处理由其他规则负责。

原作者：Keywos。HTML 从缓存恢复并仅做上述兼容性调整。
