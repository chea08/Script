/**
 * @name         V2EX 签到（多账号）
 * @author       凉心
 * @version      2.0.1
 * @description  每日自动签到，支持多账号
 * @timestamp    2026-12-19
 */

const STORE_KEY = "v2ex_accounts";
const LEGACY_KEY = "v2ex_cookie";
const SCRIPT_VERSION = 2;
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
            total: accounts.length
        };
    }

    const primaryIndex = matchIndexes[0];
    const existing = accounts[primaryIndex];
    const previousCookie = existing.cookie;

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
        total: accounts.length
    };
}

function extractTargetUsername(url) {
    const match = String(url || "").match(/\/member\/([^\/?#]+)/i);
    return match ? decodeSafe(match[1]) : "";
}

function extractHeaderArea(html) {
    const text = String(html || "");
    const match = text.match(/<header\b[\s\S]*?<\/header>/i);
    return match ? match[0] : text.slice(0, 30000);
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
    const signoutIndex = area.search(/\/signout\b/i);
    const hasSignoutText = /(?:登出|退出登录|Sign\s*out|Log\s*out)/i.test(area);
    if (signoutIndex < 0 && !hasSignoutText) return "";

    const beforeSignout = signoutIndex >= 0 ? area.slice(0, signoutIndex) : area;
    return lastMemberLink(beforeSignout) || lastMemberLink(area);
}

function extractProfileUid(html) {
    const text = String(html || "");
    const patterns = [
        /<img\b[^>]*\bclass=["'][^"']*\bavatar\b[^"']*["'][^>]*\bdata-uid=["'](\d+)["'][^>]*>/i,
        /<img\b[^>]*\bdata-uid=["'](\d+)["'][^>]*\bclass=["'][^"']*\bavatar\b[^"']*["'][^>]*>/i,
        /\bclass=["'][^"']*\bavatar\b[^"']*["'][^>]*\bdata-uid=["'](\d+)["']/i,
        /\bdata-uid=["'](\d+)["'][^>]*\bclass=["'][^"']*\bavatar\b/i,
        /\bdata-uid=["'](\d+)["']/i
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

    if (/需要先登录|请先登录|Sign\s+in\s+to\s+continue|Please\s+sign\s+in/i.test(html)) return true;
    if (/<form\b[^>]*\baction=["']\/signin\b/i.test(html)) return true;
    if (/<title>[^<]*(?:登录|Sign\s*In|Log\s*In)[^<]*<\/title>/i.test(html)) return true;

    const header = extractHeaderArea(html);
    if (/href=["']\/(?:signin|login)(?:[?"'])/i.test(header) && !/\/signout\b/i.test(header)) return true;
    return false;
}

function handleResponseCapture() {
    const requestHeaders = $request && $request.headers || {};
    const responseHeaders = $response && $response.headers || {};
    const requestCookie = getRequestCookie(requestHeaders);
    if (!requestCookie) return;

    const mergedCookie = mergeCookie(requestCookie, getSetCookies(responseHeaders));
    const body = $response && typeof $response.body === "string" ? $response.body : "";
    if (!body) return;

    if (pageNeedsLogin({
        status: $response && $response.status,
        headers: responseHeaders,
        body: body
    })) {
        return;
    }

    const loginUsername = extractLoginUsername(body);
    const targetUsername = extractTargetUsername($request && $request.url);
    if (!loginUsername || !targetUsername) return;

    if (loginUsername.toLowerCase() !== targetUsername.toLowerCase()) {
        log("跳过非当前账号的个人主页: " + targetUsername);
        return;
    }

    const uid = extractProfileUid(body);
    const result = upsertAccount({
        id: makeAccountId(uid, loginUsername, mergedCookie),
        uid: uid,
        username: loginUsername,
        cookie: mergedCookie,
        previousCookies: [requestCookie]
    });

    if (result.isNew) {
        notify("已添加账号", loginUsername + "（共 " + result.total + " 个）");
        log("新增账号: " + loginUsername + ", uid=" + (uid || "?"));
    } else if (result.changed) {
        log("已更新账号 Cookie: " + loginUsername);
    }
}

// 兼容尚未更新模块的旧版 http-request 抓取方式。
function handleLegacyRequestCapture() {
    const cookie = getRequestCookie($request && $request.headers || {});
    const targetUsername = extractTargetUsername($request && $request.url);
    if (!cookie || !targetUsername) return;

    const result = upsertAccount({
        id: makeAccountId("", targetUsername, cookie),
        uid: "",
        username: targetUsername,
        cookie: cookie,
        previousCookies: []
    });

    if (result.isNew) {
        notify("已添加账号", targetUsername + "（共 " + result.total + " 个）");
    } else if (result.changed) {
        log("已更新账号 Cookie: " + targetUsername);
    }
}

function resolveUrl(baseUrl, location) {
    const target = String(location || "").trim();
    if (/^https?:\/\//i.test(target)) return target;
    if (target.indexOf("//") === 0) return "https:" + target;
    if (target.charAt(0) === "/") return BASE_URL + target;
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
                "Referer": referer || BASE_URL + "/mission/daily"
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
    let currentReferer = referer || BASE_URL + "/mission/daily";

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
    const match = text.match(/\/mission\/daily\/redeem\?once=([0-9A-Za-z_-]+)/i)
        || text.match(/redeem\?once=([0-9A-Za-z_-]+)/i);
    return match ? match[1] : "";
}

function isAlreadyClaimed(html) {
    const text = String(html || "");
    return /每日登录奖励已领取/.test(text)
        || /每日登录奖励[\s\S]{0,120}已领取/.test(text)
        || /今日.{0,12}已.{0,4}(?:签到|领取)/.test(text)
        || /Daily\s+login\s+reward[\s\S]{0,120}?(?:claimed|received)/i.test(text)
        || /already\s+(?:claimed|received)[^<]{0,80}daily\s+login\s+reward/i.test(text);
}

function extractReward(html) {
    const text = String(html || "");
    const patterns = [
        /已成功领取每日登录奖励[\s\S]{0,200}?([+-]?\s*\d+)\s*(?:枚|个)?\s*铜币/,
        /每日登录奖励[\s\S]{0,200}?([+-]?\s*\d+)\s*(?:枚|个)?\s*铜币/,
        /领取[^<]{0,120}?([+-]?\s*\d+)\s*(?:枚|个)?\s*铜币/,
        /Daily\s+login\s+reward[\s\S]{0,200}?([+-]?\s*\d+)\s*(?:bronze|copper)/i,
        /([+-]?\s*\d+)\s*(?:枚|个)?\s*铜币[\s\S]{0,100}?每日登录奖励/
    ];
    for (let i = 0; i < patterns.length; i++) {
        const match = text.match(patterns[i]);
        if (match) return match[1].replace(/\s+/g, "");
    }
    return "";
}

function formatBalance(html) {
    const text = String(html || "");
    const areaMatch = text.match(/balance_area[\s\S]*?<\/div>/i)
        || text.match(/<div[^>]*class=["'][^"']*balance[^"']*["'][\s\S]*?<\/div>/i);
    const area = areaMatch ? areaMatch[0] : text;

    function getAmount(symbol) {
        const before = new RegExp("([0-9]+(?:\\.[0-9]+)?)\\s*<img[^>]*alt=[\"']?" + symbol + "[\"']?", "i");
        const after = new RegExp("<img[^>]*alt=[\"']?" + symbol + "[\"']?[^>]*>\\s*([0-9]+(?:\\.[0-9]+)?)", "i");
        const match = area.match(before) || area.match(after);
        return match ? match[1] : "";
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

async function fetchBalance(session) {
    try {
        const response = await sessionGet(session, BASE_URL + "/balance", BASE_URL + "/mission/daily");
        if (pageNeedsLogin(response) || response.status < 200 || response.status >= 400) {
            return "";
        }
        return response.body || "";
    } catch (e) {
        log("获取余额失败: " + errorMessage(e));
        return "";
    }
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
    const session = {
        cookie: account.cookie,
        onUpdate: function (cookie) {
            try {
                persistSessionState(state, cookie);
            } catch (e) {
                log("保存账号状态失败: " + errorMessage(e));
            }
            if (state.username) label = state.username;
        }
    };

    try {
        const daily = await sessionGet(session, BASE_URL + "/mission/daily", BASE_URL + "/mission/daily");
        const dailyHtml = daily.body || "";

        if (pageNeedsLogin(daily)) {
            return { label: label, message: "Cookie 已失效，请重新登录并打开个人主页" };
        }
        if (daily.status < 200 || daily.status >= 400) {
            return { label: label, message: "签到失败 | HTTP " + (daily.status || "?") };
        }

        const loginUsername = extractLoginUsername(dailyHtml);
        if (loginUsername) {
            if (state.username.toLowerCase() !== loginUsername.toLowerCase()) {
                state.username = loginUsername;
                state.id = makeAccountId(state.uid, state.username, session.cookie);
            }
            label = loginUsername;
            persistSessionState(state, session.cookie);
        }

        let days = parseDays(dailyHtml);
        const once = parseOnce(dailyHtml);

        if (once) {
            const redeem = await sessionGet(
                session,
                BASE_URL + "/mission/daily/redeem?once=" + encodeURIComponent(once),
                BASE_URL + "/mission/daily"
            );

            if (pageNeedsLogin(redeem)) {
                return { label: label, message: "Cookie 已失效，请重新登录并打开个人主页" };
            }
            if (redeem.status < 200 || redeem.status >= 400) {
                return { label: label, message: "签到失败 | HTTP " + (redeem.status || "?") };
            }

            const after = await sessionGet(session, BASE_URL + "/mission/daily", BASE_URL + "/mission/daily");
            if (pageNeedsLogin(after)) {
                return { label: label, message: "Cookie 已失效，请重新登录并打开个人主页" };
            }
            days = parseDays(after.body || "") || days;

            let reward = extractReward(redeem.body || "") || extractReward(after.body || "");
            if (!reward) {
                const balanceHtml = await fetchBalance(session);
                reward = extractReward(balanceHtml);
            }
            return {
                label: label,
                message: "签到成功 | 连续 " + (days || "?") + " 天" + (reward ? " | 奖励 " + reward + " 铜币" : "")
            };
        }

        if (isAlreadyClaimed(dailyHtml)) {
            const balanceHtml = await fetchBalance(session);
            const balance = formatBalance(balanceHtml);
            return {
                label: label,
                message: "今日已签到 | 连续 " + (days || "?") + " 天" + (balance ? " | 余额 " + balance : "")
            };
        }

        return { label: label, message: "签到失败 | 未找到 once" };
    } catch (e) {
        return { label: label, message: "脚本异常 | " + errorMessage(e) };
    }
}

async function handleCron() {
    const hasNewStore = $persistentStore.read(STORE_KEY) !== null;
    const accounts = loadAccountsFromStore();

    if (!hasNewStore && accounts.length) {
        saveAccounts(accounts);
    }

    if (!accounts.length) {
        notify("未获取到 Cookie", "请先登录 V2EX，并分别打开每个账号的个人主页");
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
        handleLegacyRequestCapture();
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
