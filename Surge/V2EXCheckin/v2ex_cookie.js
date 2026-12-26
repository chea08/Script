/**
 * @name         V2EX 获取 Cookie（多账号）
 * @author       凉心
 * @version      2.4.1
 * @description  仅在本机保存 V2EX 登录信息，供独立的定时签到脚本使用
 * @timestamp    2026-12-26
 */

const STORE_KEY = "v2ex_accounts";
const LEGACY_KEY = "v2ex_cookie";
const SCRIPT_VERSION = 2;

function notify(subtitle, body) {
    try {
        $notification.post("V2EX", subtitle, body);
    } catch (_) {}
}

function headerValues(headers, targetName) {
    const wanted = String(targetName || "").toLowerCase();
    const values = [];
    if (!headers) return values;

    function append(value) {
        if (Array.isArray(value)) {
            value.forEach(append);
        } else if (value !== undefined && value !== null) {
            values.push(String(value));
        }
    }

    if (Array.isArray(headers)) {
        headers.forEach(function (header) {
            if (!header) return;
            const field = String(header.field || header.name || "").toLowerCase();
            if (field === wanted) append(header.value);
        });
        return values;
    }

    Object.keys(headers).forEach(function (field) {
        if (field.toLowerCase() === wanted) append(headers[field]);
    });
    return values;
}

function getRequestCookie(headers) {
    const values = headerValues(headers, "cookie");
    return values.map(function (value) {
        return value.trim().replace(/;+$/, "");
    }).filter(Boolean).join("; ");
}

const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function parseCookiePairs(cookieHeader) {
    const pairs = [];
    const positions = Object.create(null);
    String(cookieHeader || "").split(";").forEach(function (part) {
        const eq = part.indexOf("=");
        if (eq <= 0) return;
        const name = part.slice(0, eq).trim();
        const value = part.slice(eq + 1).trim();
        if (!COOKIE_NAME_RE.test(name)) return;
        if (Object.prototype.hasOwnProperty.call(positions, name)) {
            pairs[positions[name]].value = value;
        } else {
            positions[name] = pairs.length;
            pairs.push({ name: name, value: value });
        }
    });
    return pairs;
}

function stringifyCookiePairs(pairs) {
    return pairs.map(function (pair) {
        return pair.name + "=" + pair.value;
    }).join("; ");
}

function getCookieValue(cookieHeader, name) {
    const pairs = parseCookiePairs(cookieHeader);
    for (let i = 0; i < pairs.length; i++) {
        if (pairs[i].name === name) return pairs[i].value;
    }
    return "";
}

function fnv1a(text) {
    let hash = 2166136261;
    const value = String(text || "");
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
}

// 账号字段与 v2ex_checkin.js 保持一致。用户名和 UID 由签到脚本补全。
function newAccount(cookie) {
    return {
        id: "cookie:" + fnv1a(getCookieValue(cookie, "A2") || cookie),
        uid: "", username: "", cookie: cookie, updatedAt: Date.now()
    };
}

function loadAccounts(stored) {
    if (!stored) {
        const legacy = $persistentStore.read(LEGACY_KEY);
        return legacy ? [newAccount(legacy)] : [];
    }
    const parsed = JSON.parse(stored);
    const accounts = Array.isArray(parsed) ? parsed : parsed && parsed.accounts;
    if (!Array.isArray(accounts)) throw new Error("账号存储格式无效");
    return accounts;
}

function handleRequestCapture() {
    const cookie = stringifyCookiePairs(parseCookiePairs(getRequestCookie($request.headers)));
    const a2 = getCookieValue(cookie, "A2");
    if (!a2) return;

    const stored = $persistentStore.read(STORE_KEY);
    const accounts = loadAccounts(stored);
    const existing = accounts.find(function (account) {
        return account && getCookieValue(account.cookie || account.cookies, "A2") === a2;
    });
    if (existing) {
        if (stored && existing.cookie === cookie) return;
        existing.cookie = cookie;
        existing.updatedAt = Date.now();
    } else {
        accounts.push(newAccount(cookie));
    }

    const saved = $persistentStore.write(JSON.stringify({
        version: SCRIPT_VERSION,
        accounts: accounts
    }), STORE_KEY);
    if (saved === false) throw new Error("账号存储写入失败");
    $persistentStore.write(cookie, LEGACY_KEY);
    if (!existing) notify("Cookie 已保存", "已添加账号（共 " + accounts.length + " 个）");
}

try {
    // 旧模块未传参数时沿用原行为。显式关闭时不读取请求或本地账号。
    const enabled = typeof $argument === "undefined" || $argument === "true";
    if (enabled && typeof $request !== "undefined" && $request && typeof $response === "undefined"
        && /^https:\/\/(?:(?:www|edge)\.)?v2ex\.com\//i.test($request.url || "")) {
        handleRequestCapture();
    }
} catch (_) {
    notify("Cookie 保存失败", "请检查 Surge 的本地账号存储");
} finally {
    $done({});
}
