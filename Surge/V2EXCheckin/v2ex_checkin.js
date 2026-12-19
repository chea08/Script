/**
 * @name         V2EX 签到（多账号）
 * @author       凉心
 * @version      2.2.0
 * @description  访问 V2EX 页面触发自动签到，支持多账号；直接抓取请求 Cookie，适配 iOS / 新版 V2EX
 * @timestamp    2026-12-20
 */

const STORE_KEY = "v2ex_accounts";
const LEGACY_KEY = "v2ex_cookie";
const SCRIPT_VERSION = 2;
const SITE_URLS = ["https://edge.v2ex.com", "https://www.v2ex.com"];
const BASE_URL = "https://www.v2ex.com";
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function log(message) {
    try {
        console.log(String(message));
    } catch (_) {}
}

function notify(subtitle, body) {
    try {
        $notification.post("V2EX", subtitle || "", body || "");
    } catch (e) {
        log("通知失败: " + errorMessage(e));
    }
}

function errorMessage(error) {
    if (!error) return "未知错误";
    if (typeof error === "string") return error;
    return error.message || String(error);
}

function decodeSafe(value) {
    try {
        return decodeURIComponent(value);
    } catch (_) {
        return value;
    }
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

function firstHeader(headers, name) {
    const values = headerValues(headers, name);
    return values.length ? values[0] : "";
}

function getRequestCookie(headers) {
    const values = headerValues(headers, "cookie");
    return values.map(function (value) {
        return value.trim().replace(/;+$/, "");
    }).filter(Boolean).join("; ");
}

function splitCombinedSetCookie(value) {
    const result = [];
    String(value || "").split(/\r?\n/).forEach(function (line) {
        if (!line.trim()) return;
        line.split(/,\s*(?=[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/).forEach(function (part) {
            if (part.trim()) result.push(part.trim());
        });
    });
    return result;
}

function getSetCookies(headers) {
    const result = [];
    headerValues(headers, "set-cookie").forEach(function (value) {
        splitCombinedSetCookie(value).forEach(function (cookie) {
            result.push(cookie);
        });
    });
    return result;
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

function parseSetCookie(setCookie) {
    const text = String(setCookie || "").trim();
    const parts = text.split(";");
    const first = parts[0] || "";
    const eq = first.indexOf("=");
    if (eq <= 0) return null;

    const name = first.slice(0, eq).trim();
    if (!COOKIE_NAME_RE.test(name)) return null;

    let expired = false;
    parts.slice(1).forEach(function (attribute) {
        const attr = attribute.trim();
        const attrEq = attr.indexOf("=");
        const attrName = (attrEq < 0 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
        const attrValue = attrEq < 0 ? "" : attr.slice(attrEq + 1).trim();

        if (attrName === "max-age") {
            const seconds = parseInt(attrValue, 10);
            if (!isNaN(seconds) && seconds <= 0) expired = true;
        } else if (attrName === "expires") {
            const expiresAt = Date.parse(attrValue);
            if (!isNaN(expiresAt) && expiresAt <= Date.now()) expired = true;
        }
    });

    return {
        name: name,
        value: first.slice(eq + 1).trim(),
        expired: expired
    };
}

function mergeCookie(cookieHeader, setCookieHeaders) {
    const pairs = parseCookiePairs(cookieHeader);

    (setCookieHeaders || []).forEach(function (rawCookie) {
        const parsed = parseSetCookie(rawCookie);
        if (!parsed) return;

        let existingIndex = -1;
        for (let i = 0; i < pairs.length; i++) {
            if (pairs[i].name === parsed.name) {
                existingIndex = i;
                break;
            }
        }

        if (parsed.expired) {
            if (existingIndex >= 0) pairs.splice(existingIndex, 1);
            return;
        }

        if (existingIndex >= 0) {
            pairs[existingIndex].value = parsed.value;
        } else {
            pairs.push({ name: parsed.name, value: parsed.value });
        }
    });

    return stringifyCookiePairs(pairs);
}

function getCookieValue(cookieHeader, name) {
    const pairs = parseCookiePairs(cookieHeader);
    for (let i = 0; i < pairs.length; i++) {
        if (pairs[i].name === name) return pairs[i].value;
    }
    return "";
}

function authFingerprint(cookieHeader) {
    const a2 = getCookieValue(cookieHeader, "A2");
    if (a2) return "A2:" + a2;
    const pb3 = getCookieValue(cookieHeader, "PB3_SESSION");
    if (pb3) return "PB3_SESSION:" + pb3;
    return "RAW:" + String(cookieHeader || "");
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

function makeAccountId(uid, username, cookie) {
    if (uid) return "uid:" + String(uid);
    if (username) return "user:" + String(username).toLowerCase();
    const auth = getCookieValue(cookie, "A2") || String(cookie || "");
    return "cookie:" + fnv1a(auth);
}

function normalizeAccount(raw) {
    if (!raw) return null;
    const cookie = String(raw.cookie || raw.cookies || "").trim();
    if (!cookie) return null;
    const uid = raw.uid === undefined || raw.uid === null ? "" : String(raw.uid).trim();
    const username = raw.username === undefined || raw.username === null ? "" : String(raw.username).trim();
    return {
        id: String(raw.id || makeAccountId(uid, username, cookie)),
        uid: uid,
        username: username,
        cookie: cookie,
        updatedAt: Number(raw.updatedAt) || 0
    };
}

function saveAccounts(accounts) {
    $persistentStore.write(JSON.stringify({
        version: SCRIPT_VERSION,
        accounts: accounts
    }), STORE_KEY);
}

function loadAccountsFromStore() {
    const stored = $persistentStore.read(STORE_KEY);
    if (stored) {
        try {
            const parsed = JSON.parse(stored);
            const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.accounts) ? parsed.accounts : []);
            const accounts = [];
            list.forEach(function (item) {
                const account = normalizeAccount(item);
                if (account) accounts.push(account);
            });
            return deduplicateAccounts(accounts);
        } catch (e) {
            log("账号存储解析失败: " + errorMessage(e));
        }
    }

    const legacyCookie = $persistentStore.read(LEGACY_KEY);
    if (legacyCookie) {
        return [normalizeAccount({
            id: makeAccountId("", "", legacyCookie),
            uid: "",
            username: "",
            cookie: legacyCookie,
            updatedAt: Date.now()
        })];
    }
    return [];
}

function candidateMatches(account, candidate) {
    if (candidate.id && account.id === candidate.id) return true;
    if (candidate.uid && account.uid && String(candidate.uid) === String(account.uid)) return true;
    if (candidate.username && account.username && String(candidate.username).toLowerCase() === String(account.username).toLowerCase()) return true;

    const accountAuth = authFingerprint(account.cookie);
    const candidateCookies = [candidate.cookie].concat(candidate.previousCookies || []);
    for (let i = 0; i < candidateCookies.length; i++) {
        if (!candidateCookies[i]) continue;
        if (authFingerprint(candidateCookies[i]) === accountAuth) return true;
    }
    return false;
}

function deduplicateAccounts(accounts) {
    const result = [];
    (accounts || []).forEach(function (account) {
        let duplicateIndex = -1;
        for (let i = 0; i < result.length; i++) {
            if (candidateMatches(result[i], {
                id: account.id,
                uid: account.uid,
                username: account.username,
                cookie: account.cookie
            })) {
                duplicateIndex = i;
                break;
            }
        }

        if (duplicateIndex < 0) {
            result.push(account);
            return;
        }

        const kept = result[duplicateIndex];
        kept.uid = kept.uid || account.uid;
        kept.username = kept.username || account.username;
        kept.cookie = account.cookie || kept.cookie;
        kept.updatedAt = Math.max(kept.updatedAt || 0, account.updatedAt || 0);
        kept.id = makeAccountId(kept.uid, kept.username, kept.cookie);
    });
    return result;
}

function upsertAccount(candidate) {
    const accounts = loadAccountsFromStore();
    const matchIndexes = [];

    for (let i = 0; i < accounts.length; i++) {
        if (candidateMatches(accounts[i], candidate)) matchIndexes.push(i);
    }

    if (!matchIndexes.length) {
        const created = normalizeAccount({
            id: candidate.id,
            uid: candidate.uid,
            username: candidate.username,
            cookie: candidate.cookie,
            updatedAt: Date.now()
        });
        accounts.push(created);
        saveAccounts(accounts);
        return {
            account: created,
            isNew: true,
            changed: true,
            authChanged: true,
            total: accounts.length
        };
    }

    const primaryIndex = matchIndexes[0];
    const existing = accounts[primaryIndex];
    const previousCookie = existing.cookie;
    const previousAuth = authFingerprint(previousCookie);

    existing.uid = candidate.uid || existing.uid;
    existing.username = candidate.username || existing.username;
    existing.cookie = candidate.cookie || existing.cookie;
    existing.updatedAt = Date.now();
    existing.id = makeAccountId(existing.uid, existing.username, existing.cookie);

    for (let i = matchIndexes.length - 1; i >= 0; i--) {
        if (matchIndexes[i] !== primaryIndex) accounts.splice(matchIndexes[i], 1);
    }

    accounts[primaryIndex] = existing;
    saveAccounts(accounts);

    return {
        account: existing,
        isNew: false,
        changed: existing.cookie !== previousCookie,
        authChanged: previousAuth !== authFingerprint(existing.cookie),
        total: accounts.length
    };
}

function extractTargetUsername(url) {
    const match = String(url || "").match(/\/member\/([^\/?#]+)/i);
    return match ? decodeSafe(match[1]) : "";
}

function extractHeaderArea(html) {
    const text = String(html || "");
    const legacyHeader = text.match(/<header\b[\s\S]*?<\/header>/i);
    if (legacyHeader) return legacyHeader[0];

    const topMatch = text.match(/<div\b[^>]*\bid=["']Top["'][^>]*>/i);
    if (topMatch && typeof topMatch.index === "number") {
        const afterTop = text.slice(topMatch.index);
        const wrapperMatch = afterTop.match(/<div\b[^>]*\bid=["']Wrapper["'][^>]*>/i);
        if (wrapperMatch && typeof wrapperMatch.index === "number" && wrapperMatch.index > 0) {
            return afterTop.slice(0, wrapperMatch.index);
        }
        return afterTop.slice(0, 20000);
    }

    return text.slice(0, 30000);
}

function lastMemberLink(text) {
    const re = /href\s*=\s*["'](?:https?:\/\/(?:(?:www|edge)\.)?v2ex\.com)?\/member\/([^"'\/?#]+)/ig;
    let match;
    let username = "";
    while ((match = re.exec(text)) !== null) {
        username = decodeSafe(match[1]);
    }
    return username;
}

function extractLoginUsername(html) {
    const area = extractHeaderArea(html);
    const signoutMatch = area.match(/\/signout\b|(?:Sign\s*out|Log\s*out|退出登录|登出)/i);
    const hasAccountNav = /\/(?:notifications|settings|balance|mission\/daily)\b/i.test(area);
    const hasSignin = /\/signin\b|(?:Sign\s*in|Log\s*in|登录)/i.test(area);

    if (signoutMatch && typeof signoutMatch.index === "number") {
        const beforeSignout = area.slice(0, signoutMatch.index);
        return lastMemberLink(beforeSignout) || lastMemberLink(area);
    }

    // 新版 V2EX 顶部导航不一定包含 /signout，但登录后会显示通知/设置等入口。
    if (hasAccountNav && !hasSignin) {
        return lastMemberLink(area);
    }

    return "";
}

function extractProfileUid(html) {
    const text = String(html || "");
    const patterns = [
        /<img\b[^>]*\bclass=["'][^"']*\bavatar\b[^"']*["'][^>]*\bdata-uid=["'](\d+)["'][^>]*>/i,
        /<img\b[^>]*\bdata-uid=["'](\d+)["'][^>]*\bclass=["'][^"']*\bavatar\b[^"']*["'][^>]*>/i,
        /\bclass=["'][^"']*\bavatar\b[^"']*["'][^>]*\bdata-uid=["'](\d+)["']/i,
        /\bdata-uid=["'](\d+)["'][^>]*\bclass=["'][^"']*\bavatar\b/i,
        /\bdata-uid=["'](\d+)["']/i,
        /"identifier"\s*:\s*"(\d+)"/i
    ];
    for (let i = 0; i < patterns.length; i++) {
        const match = text.match(patterns[i]);
        if (match) return match[1];
    }
    return "";
}

function isSigninLocation(location) {
    return /^(?:https?:\/\/(?:(?:www|edge)\.)?v2ex\.com)?\/(?:signin|login)(?:[\/?#]|$)/i.test(String(location || "").trim());
}

function pageNeedsLogin(response) {
    const status = Number(response && response.status || 0);
    const headers = response && response.headers || {};
    const html = String(response && response.body || "");

    if (status === 401) return true;
    if (status >= 300 && status < 400 && isSigninLocation(firstHeader(headers, "location"))) return true;
    if (!html) return false;
    if (extractLoginUsername(html)) return false;

    if (/需要先登录|请先登录|You\s+need\s+to\s+sign\s+in|Sign\s+in\s+to\s+continue|Please\s+sign\s+in/i.test(html)) return true;
    if (/<form\b[^>]*\baction=["']\/signin\b/i.test(html)) return true;
    if (/<title>[^<]*(?:登录|Sign\s*In|Log\s*In)[^<]*<\/title>/i.test(html)) return true;

    const header = extractHeaderArea(html);
    const hasSigninLink = /href=["'](?:https?:\/\/(?:(?:www|edge)\.)?v2ex\.com)?\/(?:signin|login)(?:[?"'?#])/i.test(header);
    if (hasSigninLink && !/(?:\/signout\b|Sign\s*out|Log\s*out|退出登录|登出)/i.test(header)) return true;
    return false;
}

function normalizeCookieHeader(cookieHeader) {
    return stringifyCookiePairs(parseCookiePairs(cookieHeader));
}

function saveCapturedCookie(cookieHeader, extra) {
    const cookie = normalizeCookieHeader(cookieHeader);
    if (!cookie) return null;

    const a2 = getCookieValue(cookie, "A2");
    if (!a2) {
        log("未检测到 A2 登录 Cookie，跳过保存");
        return null;
    }

    const meta = extra || {};
    const result = upsertAccount({
        id: makeAccountId(meta.uid || "", meta.username || "", cookie),
        uid: meta.uid || "",
        username: meta.username || "",
        cookie: cookie,
        previousCookies: meta.previousCookies || []
    });
    $persistentStore.write(cookie, LEGACY_KEY);

    const username = result.account && result.account.username ? result.account.username : "";
    const label = username || ("账号 " + result.total);
    if (result.isNew) {
        notify("Cookie 已保存", (username ? "已添加账号 " + username : "已添加账号") + "（共 " + result.total + " 个）");
        log("新增账号: " + label);
    } else if (result.authChanged) {
        notify("Cookie 已更新", label + "（共 " + result.total + " 个）");
        log("已更新登录 Cookie: " + label);
    } else if (result.changed) {
        log("已更新账号 Cookie: " + label);
    }
    return result;
}

function isCapturePage(url) {
    return /^https?:\/\/(?:(?:www|edge)\.)?v2ex\.com\/(?:$|[?#]|(?:member|mission|balance|notifications|settings|t|go|recent|changes|all)(?:\/|[?#]|$))/i.test(String(url || ""));
}

function handleRequestCapture() {
    const cookie = normalizeCookieHeader(getRequestCookie($request && $request.headers || {}));
    if (!cookie) return;

    if (!getCookieValue(cookie, "A2")) {
        if (isCapturePage($request && $request.url)) {
            log("未检测到 A2 登录 Cookie，请确认已在 V2EX 登录");
        }
        return;
    }

    // 避免页面静态资源请求反复写入同一份 Cookie。
    const lastCookie = normalizeCookieHeader($persistentStore.read(LEGACY_KEY) || "");
    const hasAccountStore = !!$persistentStore.read(STORE_KEY);
    if (hasAccountStore && lastCookie && lastCookie === cookie) return;

    saveCapturedCookie(cookie);
}

// 兼容旧版 http-response 模块；新版模块应使用 http-request。
function handleResponseCapture() {
    const requestHeaders = $request && $request.headers || {};
    const responseHeaders = $response && $response.headers || {};
    const requestCookie = getRequestCookie(requestHeaders);
    const mergedCookie = mergeCookie(requestCookie, getSetCookies(responseHeaders));
    const body = $response && typeof $response.body === "string" ? $response.body : "";

    if (!getCookieValue(mergedCookie, "A2")) return;

    let uid = "";
    let username = "";
    if (body && !pageNeedsLogin({
        status: $response && $response.status,
        headers: responseHeaders,
        body: body
    })) {
        const loginUsername = extractLoginUsername(body);
        const targetUsername = extractTargetUsername($request && $request.url);
        if (loginUsername && targetUsername && loginUsername.toLowerCase() === targetUsername.toLowerCase()) {
            username = loginUsername;
            uid = extractProfileUid(body);
        }
    }

    saveCapturedCookie(mergedCookie, {
        uid: uid,
        username: username,
        previousCookies: requestCookie ? [requestCookie] : []
    });
}

function originOf(url) {
    const match = String(url || "").match(/^https?:\/\/[^\/?#]+/i);
    return match ? match[0] : BASE_URL;
}

function resolveUrl(baseUrl, location) {
    const target = String(location || "").trim();
    if (/^https?:\/\//i.test(target)) return target;
    if (target.indexOf("//") === 0) return "https:" + target;
    if (target.charAt(0) === "/") return originOf(baseUrl) + target;
    const cleanBase = baseUrl.replace(/[?#].*$/, "");
    return cleanBase.replace(/\/[^\/]*$/, "/") + target;
}

function isV2exUrl(url) {
    return /^https?:\/\/(?:(?:www|edge)\.)?v2ex\.com(?:\/|$)/i.test(String(url || ""));
}

function rawGet(url, cookie, referer) {
    return new Promise(function (resolve, reject) {
        const options = {
            url: url,
            headers: {
                "Cookie": cookie,
                "User-Agent": USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
                "Referer": referer || originOf(url) + "/"
            },
            timeout: 12,
            "auto-cookie": false,
            "auto-redirect": false,
            "full-header-mode": true
        };

        $httpClient.get(options, function (error, response, body) {
            if (error) {
                reject(new Error(errorMessage(error)));
                return;
            }
            const headers = response && response.headers || {};
            resolve({
                status: Number(response && response.status || 0),
                headers: headers,
                body: typeof body === "string" ? body : "",
                setCookies: getSetCookies(headers)
            });
        });
    });
}

async function sessionGet(session, url, referer) {
    let currentUrl = url;
    let currentReferer = referer || originOf(url) + "/";

    for (let hop = 0; hop < 6; hop++) {
        const response = await rawGet(currentUrl, session.cookie, currentReferer);
        session.cookie = mergeCookie(session.cookie, response.setCookies);
        if (session.onUpdate) {
            try {
                session.onUpdate(session.cookie);
            } catch (e) {
                log("保存续期 Cookie 失败: " + errorMessage(e));
            }
        }

        if (response.status >= 300 && response.status < 400) {
            const location = firstHeader(response.headers, "location");
            if (!location || isSigninLocation(location)) return response;
            currentReferer = currentUrl;
            currentUrl = resolveUrl(currentUrl, location);
            if (!isV2exUrl(currentUrl)) {
                throw new Error("重定向到了非 V2EX 地址");
            }
            continue;
        }
        return response;
    }

    throw new Error("重定向次数过多");
}

function accountLabel(account, index) {
    if (account && account.username) return account.username;
    if (account && account.uid) return "UID " + account.uid;
    return "账号 " + (index + 1);
}

function persistSessionState(state, cookie) {
    if (!getCookieValue(cookie, "A2")) {
        log("续期后的 Cookie 不含 A2，跳过保存");
        return;
    }
    state.cookie = cookie;
    const result = upsertAccount({
        id: state.id,
        uid: state.uid,
        username: state.username,
        cookie: sessionCookieWithPrevious(state, cookie),
        previousCookies: state.previousCookies
    });
    if (result && result.account) {
        state.id = result.account.id;
        state.uid = result.account.uid;
        state.username = result.account.username;
    }
}

function sessionCookieWithPrevious(state, cookie) {
    return cookie;
}

function parseDays(html) {
    const text = String(html || "");
    const patterns = [
        /已连续登录\s*(\d+)\s*天/,
        /连续登录\s*(\d+)\s*天/,
        /(\d+)\s*days?\s+in\s+a\s+row/i,
        /consecutive(?:ly)?[^<]{0,40}?(\d+)\s+days?/i,
        /logged\s+in\s+(?:for\s+)?(\d+)\s+days?/i
    ];
    for (let i = 0; i < patterns.length; i++) {
        const match = text.match(patterns[i]);
        if (match) return match[1];
    }
    return "";
}

function parseOnce(html) {
    const text = String(html || "");
    const match = text.match(/\/mission\/daily\/redeem\?once=([^"'&<>\s]+)/i)
        || text.match(/redeem\?once=([^"'&<>\s]+)/i);
    return match ? decodeSafe(match[1]) : "";
}

function isAlreadyClaimed(html) {
    const text = String(html || "");
    return /每日登录奖励已领取/.test(text)
        || /每日登录奖励[\s\S]{0,120}(?:已经|已)[\s\S]{0,12}领取/.test(text)
        || /已领取每日登录奖励/.test(text)
        || /今日.{0,12}已.{0,6}(?:签到|领取)/.test(text)
        || /今天.{0,12}已.{0,6}(?:签到|领取)/.test(text)
        || /(?:每日登录奖励|登录奖励)[\s\S]{0,120}?(?:已签到|已领取|已经领取)/.test(text)
        || /Daily\s+login\s+reward[\s\S]{0,120}?(?:claimed|received)/i.test(text)
        || /already\s+(?:claimed|received)[^<]{0,80}daily\s+login\s+reward/i.test(text);
}

function extractReward(html) {
    const text = String(html || "");
    const patterns = [
        /已?成功领取每日登录奖励[\s\S]{0,500}?([+-]?\s*\d+)\s*(?:枚|个)?\s*铜币/,
        /每日登录奖励[\s\S]{0,500}?([+-]\s*\d+)\s*(?:枚|个)?\s*铜币/,
        /领取[^<]{0,200}?([+-]?\s*\d+)\s*(?:枚|个)?\s*铜币/,
        /Daily\s+login\s+reward[\s\S]{0,500}?([+-]?\s*\d+)\s*(?:bronze|copper)/i,
        /([+-]\s*\d+)\s*(?:枚|个)?\s*铜币[\s\S]{0,200}?每日登录奖励/
    ];
    for (let i = 0; i < patterns.length; i++) {
        const match = text.match(patterns[i]);
        if (match) return match[1].replace(/\s+/g, "");
    }
    return "";
}

function formatBalance(html) {
    const text = String(html || "");
    const areaIndex = text.search(/class=["'][^"']*\bbalance_area\b/i);
    const area = areaIndex >= 0 ? text.slice(areaIndex, areaIndex + 4000) : text;

    function getAmount(symbol) {
        const before = new RegExp("([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*<img[^>]*alt=[\"']?" + symbol + "[\"']?", "i");
        const after = new RegExp("<img[^>]*alt=[\"']?" + symbol + "[\"']?[^>]*>\\s*([0-9][0-9,]*(?:\\.[0-9]+)?)", "i");
        const match = area.match(before) || area.match(after);
        return match ? match[1].replace(/,/g, "") : "";
    }

    let result = "";
    const gold = getAmount("G");
    const silver = getAmount("S");
    const bronze = getAmount("B");
    if (gold) result += gold + "金";
    if (silver) result += silver + "银";
    if (bronze) result += bronze + "铜";
    return result;
}

function responseSucceeded(response) {
    const status = Number(response && response.status || 0);
    return status >= 200 && status < 400;
}

function looksLikeLoggedInPage(html) {
    const text = String(html || "");
    if (extractLoginUsername(text)) return true;

    const header = extractHeaderArea(text);
    if (/\/(?:signout|logout)\b|(?:Sign\s*out|Log\s*out|退出登录|登出)/i.test(header)) return true;

    const hasAccountNav = /\/(?:notifications|settings|balance|mission\/daily)\b/i.test(header);
    const hasSignin = /href\s*=\s*["'][^"']*\/(?:signin|login)(?:[?"'#])/i.test(header)
        || /(?:Sign\s*in|Log\s*in|登录)/i.test(header);
    return hasAccountNav && !hasSignin;
}

async function fetchBalance(session, referer) {
    try {
        const baseUrl = session.baseUrl || BASE_URL;
        const response = await sessionGet(
            session,
            baseUrl + "/balance",
            referer || baseUrl + "/"
        );
        if (pageNeedsLogin(response) || !responseSucceeded(response)) {
            return "";
        }
        return response.body || "";
    } catch (e) {
        log("获取余额失败: " + errorMessage(e));
        return "";
    }
}

function expiredMessage() {
    return "Cookie 已失效，请重新登录并打开 V2EX 页面";
}

function signedInMessage(label, days, reward, balance, claimed) {
    if (claimed) {
        return {
            label: label,
            message: "今日已签到 | 已访问 V2EX"
                + (days ? " | 连续 " + days + " 天" : "")
                + (balance ? " | 余额 " + balance : "")
        };
    }
    if (reward) {
        return {
            label: label,
            message: "签到成功 | 已访问 V2EX 自动签到"
                + (days ? " | 连续 " + days + " 天" : "")
                + " | 奖励 " + reward + " 铜币"
                + (balance ? " | 余额 " + balance : "")
        };
    }
    return {
        label: label,
        message: "已访问 V2EX | 自动签到已触发"
            + (days ? " | 连续 " + days + " 天" : "")
            + (balance ? " | 余额 " + balance : "")
    };
}

async function checkAccount(account, index) {
    const state = {
        id: account.id,
        uid: account.uid,
        username: account.username,
        cookie: account.cookie,
        previousCookies: [account.cookie]
    };
    let label = accountLabel(account, index);
    let home = null;
    let session = null;
    let lastFailure = "";
    let sawLoginPage = false;

    // 访问 V2EX 页面本身会触发自动签到；同时用首页登录态验证 Cookie。
    // 兼容 www / edge 两个域名，优先使用当前 V2EX 登录入口 edge.v2ex.com。
    for (let i = 0; i < SITE_URLS.length; i++) {
        const baseUrl = SITE_URLS[i];
        const probe = { cookie: account.cookie };
        try {
            const response = await sessionGet(probe, baseUrl + "/", baseUrl + "/");
            if (pageNeedsLogin(response)) {
                sawLoginPage = true;
                continue;
            }
            if (!responseSucceeded(response)) {
                lastFailure = "HTTP " + (response.status || "?");
                continue;
            }
            if (!looksLikeLoggedInPage(response.body || "")) {
                lastFailure = "未检测到登录状态";
                continue;
            }
            home = response;
            session = {
                baseUrl: baseUrl,
                cookie: probe.cookie,
                onUpdate: null
            };
            break;
        } catch (e) {
            lastFailure = errorMessage(e);
            log("尝试 " + baseUrl + " 失败: " + lastFailure);
        }
    }

    if (!session || !home) {
        if (sawLoginPage) {
            return { label: label, message: expiredMessage() };
        }
        return { label: label, message: "签到失败 | " + (lastFailure || "无法访问 V2EX") };
    }

    session.onUpdate = function (cookie) {
        try {
            persistSessionState(state, cookie);
        } catch (e) {
            log("保存账号状态失败: " + errorMessage(e));
        }
        if (state.username) label = state.username;
    };
    persistSessionState(state, session.cookie);

    const homeHtml = home.body || "";
    const loginUsername = extractLoginUsername(homeHtml);
    if (loginUsername) {
        state.username = loginUsername;
        label = loginUsername;
        state.id = makeAccountId(state.uid, state.username, session.cookie);
        persistSessionState(state, session.cookie);
    }

    try {
        let days = parseDays(homeHtml);
        let reward = extractReward(homeHtml);
        let claimed = isAlreadyClaimed(homeHtml);

        // 旧版 /mission/daily + once 兑换流程仅在站点仍提供时作为兼容回退。
        if (!reward && !claimed) {
            try {
                const daily = await sessionGet(
                    session,
                    session.baseUrl + "/mission/daily",
                    session.baseUrl + "/"
                );
                if (pageNeedsLogin(daily)) {
                    return { label: label, message: expiredMessage() };
                }
                if (responseSucceeded(daily)) {
                    const dailyHtml = daily.body || "";
                    days = parseDays(dailyHtml) || days;
                    reward = extractReward(dailyHtml) || reward;
                    claimed = isAlreadyClaimed(dailyHtml) || claimed;
                    const once = parseOnce(dailyHtml);

                    if (once) {
                        const redeem = await sessionGet(
                            session,
                            session.baseUrl + "/mission/daily/redeem?once=" + encodeURIComponent(once),
                            session.baseUrl + "/mission/daily"
                        );
                        if (pageNeedsLogin(redeem)) {
                            return { label: label, message: expiredMessage() };
                        }
                        if (!responseSucceeded(redeem)) {
                            lastFailure = "领取接口 HTTP " + (redeem.status || "?");
                            log("旧签到兑换失败，继续确认访问签到结果: " + lastFailure);
                        } else {
                            const after = await sessionGet(
                                session,
                                session.baseUrl + "/mission/daily",
                                session.baseUrl + "/mission/daily"
                            );
                            if (pageNeedsLogin(after)) {
                                return { label: label, message: expiredMessage() };
                            }
                            if (responseSucceeded(after)) {
                                days = parseDays(after.body || "") || days;
                                reward = extractReward(redeem.body || "")
                                    || extractReward(after.body || "")
                                    || reward;
                                claimed = isAlreadyClaimed(after.body || "") || claimed;
                            } else {
                                reward = extractReward(redeem.body || "") || reward;
                            }

                            let balance = "";
                            if (!reward) {
                                const balanceHtml = await fetchBalance(session, session.baseUrl + "/");
                                balance = formatBalance(balanceHtml);
                                reward = extractReward(balanceHtml);
                                if (!days) days = parseDays(balanceHtml);
                            }
                            return {
                                label: label,
                                message: "签到成功 | 连续 " + (days || "?") + " 天"
                                    + (reward ? " | 奖励 " + reward + " 铜币" : "")
                                    + (balance ? " | 余额 " + balance : "")
                            };
                        }
                    }
                } else {
                    log("旧签到页不可用: HTTP " + (daily.status || "?"));
                }
            } catch (e) {
                log("旧签到页兼容检查失败: " + errorMessage(e));
            }
        }

        // 首页访问已触发自动签到；再查余额和奖励记录确认结果。
        const balanceHtml = await fetchBalance(session, session.baseUrl + "/");
        const balance = formatBalance(balanceHtml);
        if (!reward) reward = extractReward(balanceHtml);
        if (!days) days = parseDays(balanceHtml);
        if (isAlreadyClaimed(balanceHtml)) claimed = true;

        return signedInMessage(label, days, reward, balance, claimed);
    } catch (e) {
        return { label: label, message: "脚本异常 | " + errorMessage(e) };
    }
}

async function handleCron() {
    const storedRaw = $persistentStore.read(STORE_KEY);
    const hasNewStore = storedRaw !== null && storedRaw !== undefined && String(storedRaw).trim().length > 0;
    const accounts = loadAccountsFromStore();

    if (!hasNewStore && accounts.length) {
        saveAccounts(accounts);
    }

    if (!accounts.length) {
        notify("未获取到 Cookie", "请先登录 V2EX，并分别打开每个账号的 V2EX 页面");
        return;
    }

    for (let i = 0; i < accounts.length; i++) {
        const result = await checkAccount(accounts[i], i);
        notify(result.label, result.message);
    }
}

if (typeof $response !== "undefined") {
    try {
        handleResponseCapture();
    } catch (e) {
        log("Cookie 抓取异常: " + errorMessage(e));
    }
    $done({});
} else if (typeof $request !== "undefined") {
    try {
        handleRequestCapture();
    } catch (e) {
        log("Cookie 抓取异常: " + errorMessage(e));
    }
    $done({});
} else {
    (async function () {
        try {
            await handleCron();
        } catch (e) {
            log("签到任务异常: " + errorMessage(e));
            notify("脚本异常", errorMessage(e));
        }
        $done();
    })();
}
