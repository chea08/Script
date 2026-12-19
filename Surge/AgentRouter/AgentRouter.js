// AgentRouter 自动签到（Surge 通用/定时脚本）
// 手动运行：模块中的“AgentRouter 手动签到”（type=generic）
// 定时运行：模块中的“AgentRouter 每日签到”（type=cron，每日 08:05）

var VERSION = "v1.0.2-surge";
var DEFAULT_BASE_URL = "https://agentrouter.org";
var QUOTA_PER_DOLLAR = 500000;
var UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";

function pad(n) {
  return String(n).padStart(2, "0");
}

function day() {
  var d = new Date();
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

function stamp() {
  var d = new Date();
  return day() + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

function bool(v, d) {
  if (d === undefined) d = true;
  if (v === undefined || v === null || v === "") return d;
  return String(v).toLowerCase() === "true";
}

function positiveNumber(v, fallback) {
  var n = Number(v);
  return isFinite(n) && n > 0 ? n : fallback;
}

function dollars(q) {
  return isFinite(Number(q)) ? Math.round(Number(q) / QUOTA_PER_DOLLAR * 100) / 100 : null;
}

function money(v) {
  return v === null || v === undefined ? "未知" : "$" + Number(v).toFixed(2);
}

function errorText(e) {
  return String(e && e.message ? e.message : e || "未知错误");
}

function parseModuleArgument(text) {
  // Surge 模块参数：ACCOUNT_1=...|PASSWORD_1=...|...
  // 按固定字段顺序切分，兼容密码里的引号、反斜杠、逗号、&、% 和 +。
  var keys = [
    "ACCOUNT_1", "PASSWORD_1", "ALIAS_1",
    "ACCOUNT_2", "PASSWORD_2", "ALIAS_2",
    "BASE_URL", "REQUEST_TIMEOUT", "VERIFY", "NOTIFY", "SHOW_COOKIE"
  ];
  if (text.indexOf(keys[0] + "=") !== 0) return null;
  var out = {};
  var pos = keys[0].length + 1;
  for (var i = 0; i < keys.length; i++) {
    if (i === keys.length - 1) {
      out[keys[i]] = text.slice(pos);
      return out;
    }
    var marker = "|" + keys[i + 1] + "=";
    var idx = text.indexOf(marker, pos);
    if (idx < 0) return null;
    out[keys[i]] = text.slice(pos, idx);
    pos = idx + marker.length;
  }
  return null;
}

function parseArgument(raw) {
  if (raw === undefined || raw === null) return {};
  var text = String(raw).trim();
  if (!text) return {};

  try {
    var parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch (e) {}

  // Surge 模块按固定顺序传入原始文本，无需 JSON 转义，直接按字段读取。
  var moduleValues = parseModuleArgument(text);
  if (moduleValues) return moduleValues;

  if (text.charAt(0) === "{") {
    console.log("参数 JSON 解析失败，请检查模块参数格式");
    return {};
  }

  // 兼容直接以 key=value&key2=value2 形式传入的参数（URL 编码）。
  var out = {};
  text.split(/[&\n]+/).forEach(function(pair) {
    var idx = pair.indexOf("=");
    if (idx <= 0) return;
    var k = pair.slice(0, idx).trim();
    var v = pair.slice(idx + 1);
    try {
      v = decodeURIComponent(v.replace(/\+/g, " "));
    } catch (e) {}
    if (k) out[k] = v;
  });
  return out;
}

function isUnresolvedPlaceholder(value) {
  return /^\{\{\{[A-Za-z0-9_]+\}\}\}$/.test(String(value || "").trim());
}

function isOptionalAccountDefault(value) {
  return String(value || "").trim() === "可选";
}

function accounts(env) {
  var out = [];
  for (var i = 1; i <= 2; i++) {
    var rawUser = env["ACCOUNT_" + i];
    var rawPass = env["PASSWORD_" + i];
    if (i > 1 && isOptionalAccountDefault(rawUser) && isOptionalAccountDefault(rawPass)) continue;
    var username = isUnresolvedPlaceholder(rawUser) ? "" : String(rawUser || "").trim();
    var password = isUnresolvedPlaceholder(rawPass) ? "" : String(rawPass || "");
    var alias = env["ALIAS_" + i];
    var name = isUnresolvedPlaceholder(alias) || !alias ? (username || ("账号" + i)) : String(alias);
    if (username && password) {
      out.push({ username: username, password: password, name: name });
    }
  }
  return out;
}

function headerValues(headers, wanted) {
  var result = [];
  if (!headers) return result;
  var lower = String(wanted).toLowerCase();

  if (Array.isArray(headers)) {
    headers.forEach(function(item) {
      if (!item) return;
      var field = item.field !== undefined ? item.field : item.name;
      if (String(field || "").toLowerCase() === lower) {
        result.push(String(item.value === undefined ? "" : item.value));
      }
    });
    return result;
  }

  if (typeof headers === "object") {
    Object.keys(headers).forEach(function(key) {
      if (key.toLowerCase() !== lower) return;
      var value = headers[key];
      if (Array.isArray(value)) {
        value.forEach(function(item) { result.push(String(item)); });
      } else if (value !== undefined && value !== null) {
        result.push(String(value));
      }
    });
  }
  return result;
}

function cookieHeader(headers) {
  var jar = {};
  headerValues(headers, "set-cookie").forEach(function(value) {
    String(value).split(/,(?=[^;,=]+=[^;]*)/).forEach(function(part) {
      var first = part.split(";")[0].trim();
      var eq = first.indexOf("=");
      if (eq > 0) {
        var key = first.slice(0, eq).trim();
        if (key) jar[key] = first.slice(eq + 1);
      }
    });
  });
  return Object.keys(jar).map(function(key) { return key + "=" + jar[key]; }).join("; ");
}

function httpRequest(method, options) {
  return new Promise(function(resolve, reject) {
    var fn = $httpClient[method];
    if (typeof fn !== "function") {
      reject(new Error("当前 Surge 不支持 $httpClient." + method));
      return;
    }
    fn.call($httpClient, options, function(error, response, data) {
      if (error) {
        reject(new Error(String(error)));
        return;
      }
      resolve({
        response: response || {},
        text: data === undefined || data === null ? "" : String(data)
      });
    });
  });
}

async function api(method, url, options, label) {
  console.log("→ " + label + ": " + method.toUpperCase() + " " + url);
  var requestOptions = Object.assign({}, options, {
    url: url,
    "auto-redirect": true,
    "auto-cookie": false,
    "full-header-mode": true
  });
  var result = await httpRequest(method, requestOptions);
  var status = Number(result.response.status || result.response.statusCode || 0);
  var text = result.text;
  console.log("← " + label + ": HTTP " + status);

  if (/^\s*</.test(text)) {
    throw new Error(label + " 返回 HTML（HTTP " + status + "）");
  }
  try {
    return { res: result.response, data: JSON.parse(text.replace(/^\uFEFF/, "")) };
  } catch (e) {
    throw new Error(label + " 返回非 JSON（HTTP " + status + "）");
  }
}

async function runOne(cfg, account) {
  var result = {
    name: account.name,
    status: "fail",
    message: "",
    remaining: null,
    used: null,
    cookie: ""
  };

  try {
    var loginHeaders = {
      "User-Agent": UA,
      "Content-Type": "application/json",
      "Accept": "application/json",
      "Origin": cfg.base,
      "Referer": cfg.base + "/login"
    };
    var login = await api(
      "post",
      cfg.base + "/api/user/login",
      { headers: loginHeaders, body: { username: account.username, password: account.password }, timeout: cfg.timeout },
      "登录"
    );
    if (!login.data.success) throw new Error(login.data.message || "登录失败");

    var user = login.data.data || {};
    var ck = cookieHeader(login.res.headers);
    result.cookie = ck;
    result.name = user.username || user.display_name || account.name;
    result.remaining = dollars(user.quota);
    result.used = dollars(user.used_quota);

    try {
      var selfHeaders = { "User-Agent": UA, "Accept": "application/json" };
      if (ck) selfHeaders.Cookie = ck;
      if (user.id) selfHeaders["New-API-User"] = String(user.id);
      var selfInfo = await api(
        "get",
        cfg.base + "/api/user/self",
        { headers: selfHeaders, timeout: cfg.timeout },
        "额度"
      );
      if (selfInfo.data.success && selfInfo.data.data) {
        result.remaining = dollars(selfInfo.data.data.quota);
        result.used = dollars(selfInfo.data.data.used_quota);
      }
    } catch (e) {
      console.log("额度查询失败：" + errorText(e));
    }

    if (user.checked_in) {
      result.status = "success";
      result.message = "签到成功，额度已到账";
      if (cfg.verify && ck) {
        var start = Math.floor(new Date(day() + "T00:00:00").getTime() / 1000);
        var logHeaders = { "User-Agent": UA, "Accept": "application/json", "Cookie": ck };
        if (user.id) logHeaders["New-API-User"] = String(user.id);
        try {
          var end = Math.floor(Date.now() / 1000);
          var logUrl = cfg.base + "/api/log/self/?p=1&page_size=20&type=4&start_timestamp=" + start + "&end_timestamp=" + end;
          var logs = await api("get", logUrl, { headers: logHeaders, timeout: cfg.timeout }, "日志核验");
          var payload = logs.data && logs.data.data;
          var items = payload && Array.isArray(payload.items) ? payload.items : (payload || []);
          var confirmed = Array.isArray(items) && items.some(function(item) {
            return Number(item && (item.created_at || item.timestamp) || 0) >= start;
          });
          result.message += confirmed ? "（日志已确认）" : "（未查到今日日志）";
        } catch (e) {
          result.message += "（核验失败：" + errorText(e) + "）";
        }
      }
    } else {
      result.status = "already";
      result.message = "今日已签到，无需重复操作";
    }

    if (ck) {
      var stored = $persistentStore.write(
        JSON.stringify({ cookie: ck, userId: user.id, date: day() }),
        "agentrouter_" + account.username
      );
      if (!stored) console.log("Cookie 持久化失败：" + account.name);
    }
  } catch (e) {
    result.message = errorText(e);
  }

  return result;
}

async function main() {
  var injected = parseArgument(typeof $argument !== "undefined" ? $argument : "");
  var keys = Object.keys(injected);
  console.log("参数来源：" + (keys.length ? "$argument（Surge 模块参数）" : "空"));
  console.log("AgentRouter " + VERSION + "；参数键：" + (keys.join(",") || "空"));
  /* 若需要排查参数是否传入，可查看上面日志。密码与 Cookie 不会写入日志。 */

  var list = accounts(injected);
  if (!list.length) {
    $notification.post(
      "AgentRouter 签到",
      "账号参数缺失",
      "脚本收到的参数：" + (keys.join(", ") || "无") +
      "\n请在 Surge 模块的编辑参数中填写 ACCOUNT_1 和 PASSWORD_1。"
    );
    return;
  }

  var cfg = {
    base: String(injected.BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    timeout: Math.max(1, positiveNumber(injected.REQUEST_TIMEOUT, 20)),
    verify: bool(injected.VERIFY, true),
    notify: String(injected.NOTIFY || "always").toLowerCase(),
    showCookie: bool(injected.SHOW_COOKIE, false)
  };

  var results = [];
  for (var i = 0; i < list.length; i++) {
    results.push(await runOne(cfg, list[i]));
  }

  var icons = { success: "✅", already: "🟡", fail: "❌" };
  var ok = 0, already = 0, fail = 0;
  results.forEach(function(item) {
    if (item.status === "success") ok++;
    else if (item.status === "already") already++;
    else fail++;
  });

  var body = results.map(function(item) {
    var block = (icons[item.status] || "❌") + " " + item.name + "\n" +
      item.message + "\n剩余 " + money(item.remaining) + "｜已用 " + money(item.used);
    if (cfg.showCookie && item.cookie) block += "\nCookie: " + item.cookie;
    return block;
  }).join("\n\n") + "\n\n🕐 " + stamp() + "　" + VERSION;

  var shouldNotify = cfg.notify === "always" ||
    (cfg.notify === "fail" && fail > 0) ||
    (cfg.notify === "change" && (ok > 0 || fail > 0));

  if (shouldNotify) {
    $notification.post(
      "AgentRouter 签到",
      "成功 " + ok + "｜已签 " + already + "｜失败 " + fail,
      body,
      { action: "open-url", url: cfg.base }
    );
  }

  console.log("签到结果：成功 " + ok + "｜已签 " + already + "｜失败 " + fail);
}

(async function() {
  try {
    await main();
  } catch (e) {
    var message = errorText(e);
    console.log("AgentRouter 执行异常：" + message);
    try {
      $notification.post("AgentRouter 签到", "执行异常", message);
    } catch (_) {}
  }
  $done();
})();
