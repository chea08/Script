// AgentRouter Cookie 抓取（Surge HTTP 请求/通用脚本）
// http-request：从经过 Surge 的 AgentRouter 请求中提取浏览器 Cookie 请求头
// generic：手动运行以查看并复制最近抓取到的 Cookie

(function () {
  "use strict";

  var VERSION = "v1.0.0-surge";
  var STORE_KEY = "agentrouter_captured_cookie_v1";
  var TITLE = "AgentRouter Cookie";
  var finished = false;

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function stamp(value) {
    var d = value ? new Date(value) : new Date();
    if (!isFinite(d.getTime())) d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }

  function finish() {
    if (finished) return;
    finished = true;
    $done({});
  }

  function headerValue(headers, name) {
    if (!headers) return "";
    var wanted = String(name).toLowerCase();

    if (Array.isArray(headers)) {
      var values = [];
      headers.forEach(function (item) {
        if (!item) return;
        var field = item.field !== undefined ? item.field : item.name;
        if (String(field || "").toLowerCase() !== wanted) return;
        values.push(String(item.value === undefined ? "" : item.value));
      });
      return values.join("; ");
    }

    if (typeof headers === "object") {
      var keys = Object.keys(headers);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i].toLowerCase() !== wanted) continue;
        var value = headers[keys[i]];
        if (Array.isArray(value)) return value.map(String).join("; ");
        if (value !== undefined && value !== null) return String(value);
      }
    }
    return "";
  }

  function isAgentRouterURL(url) {
    return /^https?:\/\/(?:[^/]+\.)?(?:agentrouter\.org|air-outer\.com)(?::\d+)?(?:\/|$)/i.test(String(url || ""));
  }

  function parseArgument(raw) {
    if (raw === undefined || raw === null) return {};
    var text = String(raw).trim();
    if (!text) return {};
    try {
      var parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch (e) {}
    var out = {};
    text.split(/[&\n]+/).forEach(function (pair) {
      var idx = pair.indexOf("=");
      if (idx <= 0) return;
      var key = pair.slice(0, idx).trim();
      var value = pair.slice(idx + 1);
      try {
        value = decodeURIComponent(value.replace(/\+/g, " "));
      } catch (e) {}
      if (key) out[key] = value;
    });
    return out;
  }

  function bool(value, fallback) {
    if (value === undefined || value === null || value === "") return fallback;
    return String(value).toLowerCase() === "true";
  }

  function readRecord() {
    var raw = $persistentStore.read(STORE_KEY);
    if (!raw) return {};
    raw = String(raw);
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch (e) {}
    return raw.indexOf("=") > 0 ? { cookie: raw } : {};
  }

  function safeNotify(subtitle, body, options) {
    try {
      if (options) $notification.post(TITLE, subtitle, body || "", options);
      else $notification.post(TITLE, subtitle, body || "");
    } catch (e) {
      console.log(TITLE + "：通知发送失败");
    }
  }

  function captureRequest(showCookie) {
    var req = typeof $request !== "undefined" ? $request : {};
    if (!isAgentRouterURL(req.url)) return;

    var cookie = headerValue(req.headers, "Cookie").trim();
    if (!cookie) return;

    var userIdHeader = headerValue(req.headers, "New-API-User").trim();
    var previous = readRecord();
    var previousCookie = String(previous.cookie || "");
    var previousUserId = String(previous.userId || "");
    var nextUserId = userIdHeader || previousUserId;
    var cookieChanged = cookie !== previousCookie;
    var userChanged = !!userIdHeader && userIdHeader !== previousUserId;
    if (!cookieChanged && !userChanged) return;

    var now = Date.now();
    var record = {
      cookie: cookie,
      userId: nextUserId,
      date: stamp(now).slice(0, 10),
      updatedAt: now,
      source: "http-request"
    };

    var saved = false;
    try {
      saved = $persistentStore.write(JSON.stringify(record), STORE_KEY);
    } catch (e) {
      console.log(TITLE + "：Cookie 保存失败");
    }
    if (!saved) {
      console.log(TITLE + "：Cookie 写入持久化存储失败");
      safeNotify("Cookie 保存失败", "请检查 Surge 脚本存储后重试。");
      return;
    }

    var firstCapture = !previousCookie;
    var switchedUser = !!previousUserId && !!userIdHeader && previousUserId !== userIdHeader;
    if (firstCapture || switchedUser) {
      var body = "用户 ID：" + (record.userId || "未识别") + "\n" +
        "来源：经过 Surge 的 AgentRouter 请求\n" +
        "时间：" + stamp(now) + "\n" +
        "点按此通知可复制 Cookie。";
      if (showCookie) body += "\n\nCookie: " + record.cookie;
      safeNotify(switchedUser && !firstCapture ? "已更新账号 Cookie" : "已抓取 Cookie", body, {
        action: "clipboard",
        text: record.cookie
      });
    } else {
      console.log(TITLE + "：Cookie 已更新（" + record.cookie.length + " 字符）");
    }
  }

  function showCaptured(showCookie) {
    var record = readRecord();
    if (!record.cookie) {
      safeNotify("尚未抓取到 Cookie", "请确认已启用模块和 HTTPS 解密（MITM），然后在浏览器中登录或访问 AgentRouter。");
      return;
    }

    var body = "用户 ID：" + (record.userId || "未识别") + "\n" +
      "更新时间：" + stamp(record.updatedAt) + "\n" +
      "长度：" + String(record.cookie).length + " 字符\n" +
      "点按此通知可复制 Cookie。";
    if (showCookie) body += "\n\nCookie: " + record.cookie;
    safeNotify("最近抓取的 Cookie", body, {
      action: "clipboard",
      text: String(record.cookie)
    });
  }

  try {
    var injected = parseArgument(typeof $argument !== "undefined" ? $argument : "");
    var showCookie = bool(injected.SHOW_COOKIE, false);
    if (typeof $request !== "undefined") captureRequest(showCookie);
    else showCaptured(showCookie);
  } catch (e) {
    console.log(TITLE + " 执行异常：" + String(e && e.message ? e.message : e || "未知错误"));
  } finally {
    finish();
  }
})();
