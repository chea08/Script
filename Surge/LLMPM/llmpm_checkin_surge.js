// 南梁 API (api.llm.pm) automatic check-in for Surge cron scripts (v1.0.0).
// It reads credentials captured by llmpm_capture_surge.js, transparently
// solves Alibaba Cloud ESA WAF (acw_sc__v2) challenges, refreshes the
// short-lived access token with the browser refresh cookie (with auto-cookie
// disabled so Set-Cookie rotation is preserved), checks today's status, and
// submits the check-in POST only when needed.
//
// Optional manual override (Surge "argument=" setting):
//   token=YOUR_BEARER_TOKEN   or   cookie=YOUR_COOKIE_STRING
(function () {
  'use strict';

  var SCRIPT_VERSION = '1.0.0';
  var BASE_URL = 'https://api.llm.pm';
  var STORE_KEY = 'llmpm_auth_v1';
  var REFRESH_COOKIE = 'new_api_refresh';
  var SESSION_MARKER_COOKIE = 'new_api_has_session';
  var LEGACY_SESSION_COOKIE = 'session';
  var COOKIE_ATTR_PATTERN = /^(?:path|domain|expires|max-age|samesite|priority|httponly|secure|partitioned)$/i;
  var DEFAULT_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  var RACE_DELAYS = [80, 200, 500];
  var MAX_WAF_RETRIES = 2;
  var QUOTA_PER_UNIT = 500000;
  var CURRENCY_SYMBOL = '¥';

  var DEFAULT_WAF_POS = [
    15, 35, 29, 24, 33, 16, 1, 38, 10, 9,
    19, 31, 40, 27, 22, 23, 25, 13, 6, 11,
    39, 18, 20, 8, 14, 21, 32, 26, 2, 30,
    7, 4, 17, 5, 3, 28, 34, 37, 12, 36
  ];
  var DEFAULT_WAF_MASK = '3000176000856006061501533003690027800375';

  var finished = false;
  var auth = loadAuth();
  var manualToken = '';
  var manualCookieOverride = false;
  var refreshCount = 0;

  function finish() {
    if (finished) return;
    finished = true;
    try {
      $done();
    } catch (e) {
      // Nothing else can be done after the Surge callback exits.
    }
  }

  function log(message) {
    try {
      console.log('[LLMPM] ' + message);
    } catch (e) {
      // Logging must never stop the check-in flow.
    }
  }

  function notify(title, body) {
    try {
      $notification.post(title, '', body);
    } catch (e) {
      // Notification permission is optional.
    }
  }

  function cleanHeaderValue(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\r\n]+/g, ' ').trim();
  }

  function normalizeToken(raw) {
    var value = cleanHeaderValue(raw || '');
    var match = /^Bearer\s+(.+)$/i.exec(value);
    if (match) value = match[1].trim();
    if (!value || /\s/.test(value)) return '';
    return value;
  }

  function normalizeCookie(raw) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\r\n]+/g, '; ').trim();
  }

  function parseArgument(raw) {
    var text = typeof raw === 'string' ? raw.replace(/[\r\n]+/g, ' ').trim() : '';
    if (!text) return {};
    if (/^token=/i.test(text)) {
      return { token: normalizeToken(text.slice(text.indexOf('=') + 1)) };
    }
    if (/^cookie=/i.test(text)) {
      return { cookie: normalizeCookie(text.slice(text.indexOf('=') + 1)) };
    }
    return {};
  }

  function finitePositiveNumber(value) {
    var number = Number(value);
    return isFinite(number) && number > 0 ? number : 0;
  }

  function loadAuth() {
    var value = {};
    try {
      var raw = typeof $persistentStore !== 'undefined' ? $persistentStore.read(STORE_KEY) : null;
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed;
      }
    } catch (e) {
      value = {};
    }

    var normalized = {};
    normalized.accessToken = normalizeToken(value.accessToken || '');
    normalized.tokenType = 'Bearer';
    normalized.accessExpiresAt = finitePositiveNumber(value.accessExpiresAt);
    normalized.sessionId = cleanHeaderValue(value.sessionId || '');
    normalized.sessionExpiresAt = finitePositiveNumber(value.sessionExpiresAt);
    normalized.userId = value.userId || 0;
    normalized.username = typeof value.username === 'string' ? value.username : '';
    normalized.cookie = normalizeCookie(value.cookie || '');
    normalized.userAgent = cleanHeaderValue(value.userAgent || '');
    normalized.updatedAt = finitePositiveNumber(value.updatedAt);
    return normalized;
  }

  function saveAuth() {
    if (manualToken || manualCookieOverride) return;
    try {
      auth.scriptVersion = SCRIPT_VERSION;
      auth.updatedAt = Date.now();
      var result = $persistentStore.write(JSON.stringify(auth), STORE_KEY);
      if (result === false) log('无法把最新凭据写回 Surge 持久存储');
    } catch (e) {
      log('无法把最新凭据写回 Surge 持久存储');
    }
  }

  function pushHeaderValue(target, value) {
    if (Array.isArray(value)) {
      value.forEach(function (entry) {
        if (entry !== null && typeof entry !== 'undefined') target.push(String(entry));
      });
    } else if (value !== null && typeof value !== 'undefined') {
      target.push(String(value));
    }
  }

  function headerValues(headers, name) {
    var wanted = String(name).toLowerCase();
    var values = [];
    if (!headers || typeof headers !== 'object') return values;
    if (Array.isArray(headers)) {
      headers.forEach(function (item) {
        if (!item) return;
        if (Array.isArray(item) && item.length >= 2) {
          if (String(item[0] || '').toLowerCase() === wanted) {
            pushHeaderValue(values, item[1]);
          }
          return;
        }
        if (typeof item !== 'object') return;
        var field = item.field || item.name || item.key;
        if (String(field || '').toLowerCase() !== wanted) return;
        pushHeaderValue(values, item.value);
      });
      return values;
    }
    Object.keys(headers).forEach(function (key) {
      if (String(key).toLowerCase() !== wanted) return;
      pushHeaderValue(values, headers[key]);
    });
    return values;
  }

  function parseCookieHeader(raw) {
    var pairs = [];
    if (typeof raw !== 'string' || !raw.trim()) return pairs;
    raw.replace(/[\r\n]+/g, '; ').split(';').forEach(function (part) {
      var item = part.trim();
      if (!item) return;
      var eq = item.indexOf('=');
      if (eq <= 0) return;
      var name = item.slice(0, eq).trim();
      var value = item.slice(eq + 1).trim();
      if (!name || /[\s;,=]/.test(name) || COOKIE_ATTR_PATTERN.test(name)) return;
      pairs.push({ name: name, value: value });
    });
    return pairs;
  }

  function hasCookie(cookie, name) {
    return parseCookieHeader(cookie).some(function (pair) {
      return pair.name === name && pair.value !== '';
    });
  }

  function hasRefreshCookie(cookie) {
    return hasCookie(cookie, REFRESH_COOKIE) || hasCookie(cookie, LEGACY_SESSION_COOKIE);
  }

  function isExpiredSetCookie(segment) {
    var maxAge = /(?:^|;)\s*max-age\s*=\s*(-?\d+)/i.exec(segment);
    if (maxAge && Number(maxAge[1]) <= 0) return true;
    var expires = /(?:^|;)\s*expires\s*=\s*([^;]+)/i.exec(segment);
    if (expires) {
      var timestamp = Date.parse(expires[1].trim());
      if (!isNaN(timestamp) && timestamp <= Date.now()) return true;
    }
    return false;
  }

  function parseSetCookieHeader(raw) {
    var changes = [];
    if (typeof raw !== 'string' || !raw.trim()) return changes;
    raw = raw.replace(/[\r\n]+/g, ', ');
    var starts = [];
    var matcher = /(?:^|,\s*)([!#$%&'*+\-.^_`|~0-9A-Za-z]+)=/g;
    var match;
    while ((match = matcher.exec(raw))) {
      var name = match[1];
      if (COOKIE_ATTR_PATTERN.test(name)) continue;
      var nameIndex = match.index + match[0].lastIndexOf(name + '=');
      starts.push({ index: nameIndex, name: name });
    }
    for (var i = 0; i < starts.length; i++) {
      var start = starts[i].index;
      var end = i + 1 < starts.length ? starts[i + 1].index : raw.length;
      var segment = raw.slice(start, end).replace(/,\s*$/, '').trim();
      var firstPart = segment.split(';')[0];
      var eq = firstPart.indexOf('=');
      if (eq <= 0) continue;
      var cookieName = firstPart.slice(0, eq).trim();
      var cookieValue = firstPart.slice(eq + 1).trim();
      if (!cookieName || COOKIE_ATTR_PATTERN.test(cookieName)) continue;
      changes.push({
        name: cookieName,
        value: cookieValue,
        deleted: cookieValue === '' || isExpiredSetCookie(segment)
      });
    }
    return changes;
  }

  function mergeCookieChanges(existingCookie, changes) {
    var pairs = parseCookieHeader(existingCookie);
    var indexByName = {};
    pairs.forEach(function (pair, index) {
      indexByName[pair.name] = index;
    });
    changes.forEach(function (change) {
      if (!change || !change.name || /[\s;,=]/.test(change.name) || COOKIE_ATTR_PATTERN.test(change.name)) return;
      var knownIndex = Object.prototype.hasOwnProperty.call(indexByName, change.name)
        ? indexByName[change.name]
        : -1;
      if (change.deleted) {
        if (knownIndex >= 0) pairs[knownIndex] = null;
        return;
      }
      var value = cleanHeaderValue(change.value || '');
      if (knownIndex >= 0) {
        pairs[knownIndex] = { name: change.name, value: value };
      } else {
        indexByName[change.name] = pairs.length;
        pairs.push({ name: change.name, value: value });
      }
    });
    return pairs.filter(function (pair) {
      return pair !== null;
    }).map(function (pair) {
      return pair.name + '=' + pair.value;
    }).join('; ');
  }

  function mergeResponseCookies(existingCookie, responseHeaders, extraChanges) {
    var changes = [];
    headerValues(responseHeaders, 'set-cookie').forEach(function (raw) {
      changes = changes.concat(parseSetCookieHeader(raw));
    });
    if (Array.isArray(extraChanges) && extraChanges.length) {
      changes = changes.concat(extraChanges);
    }
    if (!changes.length) return existingCookie;
    return mergeCookieChanges(existingCookie, changes);
  }

  function cookieHeaderForPath(cookie, path) {
    var pairs = parseCookieHeader(cookie);
    if (!pairs.length) return '';
    var isAuthPath = /^\/api\/user\/auth(?:\/|\?|$)/i.test(path || '');
    return pairs.filter(function (pair) {
      if (pair.name === REFRESH_COOKIE && !isAuthPath) return false;
      return true;
    }).map(function (pair) {
      return pair.name + '=' + pair.value;
    }).join('; ');
  }

  // --- Alibaba Cloud ESA / Tengine WAF (acw_sc__v2) solver ---

  function decodeCustomBase64(input) {
    var alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
    var out = '';
    for (var q = 0, r = 0, s, t = 0; (s = input.charAt(t++)); ) {
      s = alphabet.indexOf(s);
      if (~s) {
        r = q % 4 ? r * 64 + s : s;
        if (q++ % 4) out += String.fromCharCode(255 & (r >> (-2 * q & 6)));
      }
    }
    return out;
  }

  function extractWafPosList(html, expectedLen) {
    var match = /\[((?:0x[0-9a-fA-F]+|\d+)(?:\s*,\s*(?:0x[0-9a-fA-F]+|\d+)){15,127})\]/.exec(html);
    if (!match) return null;
    var rawItems = match[1].split(',');
    if (rawItems.length !== expectedLen) return null;
    var nums = [];
    var seen = {};
    for (var i = 0; i < rawItems.length; i++) {
      var n = parseInt(rawItems[i].trim(), 0);
      if (!isFinite(n) || n < 1 || n > expectedLen || seen[n]) return null;
      seen[n] = true;
      nums.push(n);
    }
    return nums;
  }

  function extractWafMask(html, arg1) {
    var arrMatch = /\[((?:['"][A-Za-z0-9+/=_-]+['"]\s*,\s*){5,}['"][A-Za-z0-9+/=_-]+['"])\]/.exec(html);
    if (arrMatch) {
      var items = arrMatch[1].match(/['"][^'"]+['"]/g) || [];
      for (var i = 0; i < items.length; i++) {
        var raw = items[i].slice(1, -1);
        if (/^[0-9a-fA-F]{40}$/.test(raw) && raw.toLowerCase() !== arg1.toLowerCase()) {
          return raw;
        }
        var decoded = decodeCustomBase64(raw);
        if (/^[0-9a-fA-F]{40}$/.test(decoded) && decoded.toLowerCase() !== arg1.toLowerCase()) {
          return decoded;
        }
      }
    }
    return DEFAULT_WAF_MASK;
  }

  function solveWafChallenge(body) {
    if (typeof body !== 'string' || !body) return '';
    var argMatch = /var\s+arg1\s*=\s*['"]([0-9a-fA-F]{16,128})['"]/.exec(body);
    if (!argMatch) return '';
    var arg1 = argMatch[1];
    var posList = extractWafPosList(body, arg1.length);
    if (!posList) {
      if (arg1.length !== DEFAULT_WAF_POS.length) return '';
      posList = DEFAULT_WAF_POS;
    }
    var mask = extractWafMask(body, arg1);
    var rearranged = [];
    for (var x = 0; x < arg1.length; x++) {
      var ch = arg1.charAt(x);
      for (var z = 0; z < posList.length; z++) {
        if (posList[z] === x + 1) rearranged[z] = ch;
      }
    }
    var unmasked = rearranged.join('');
    if (unmasked.length !== arg1.length) return '';
    var result = '';
    for (var i = 0; i < unmasked.length && i < mask.length; i += 2) {
      var hex = (parseInt(unmasked.slice(i, i + 2), 16) ^ parseInt(mask.slice(i, i + 2), 16)).toString(16);
      if (hex.length === 1) hex = '0' + hex;
      result += hex;
    }
    return result;
  }

  // --- Logging redaction ---

  function redact(message) {
    var text = String(message || '').replace(/[\r\n]+/g, ' ').trim();
    var secrets = [auth.accessToken, auth.sessionId, auth.cookie];
    parseCookieHeader(auth.cookie).forEach(function (pair) {
      if (pair.value && pair.value.length >= 6) secrets.push(pair.value);
    });
    secrets.forEach(function (secret) {
      if (typeof secret === 'string' && secret.length >= 6) {
        text = text.split(secret).join('[已隐藏]');
      }
    });
    if (text.length > 260) text = text.slice(0, 257) + '...';
    return text;
  }

  function responseErrorMessage(error) {
    if (!error) return '';
    var value = typeof error === 'string' ? error : (error.message || String(error));
    return redact(value);
  }

  // --- Unified HTTP layer (with auto-cookie: false & transparent WAF solver) ---

  function buildHeaders(path, extraHeaders) {
    var headers = {
      Accept: 'application/json, text/plain, */*',
      Origin: BASE_URL,
      Referer: BASE_URL + '/profile',
      'Cache-Control': 'no-cache, no-store',
      'User-Agent': auth.userAgent || DEFAULT_USER_AGENT
    };
    if (extraHeaders && typeof extraHeaders === 'object') {
      Object.keys(extraHeaders).forEach(function (key) {
        if (extraHeaders[key]) headers[key] = extraHeaders[key];
      });
    }
    var cookieHeader = cookieHeaderForPath(auth.cookie, path);
    if (cookieHeader) headers.Cookie = cookieHeader;
    return headers;
  }

  function parseJsonSafe(body) {
    if (body && typeof body === 'object') return body;
    if (typeof body !== 'string' || !body.trim()) return null;
    try {
      return JSON.parse(body);
    } catch (e) {
      return null;
    }
  }

  function sendRequest(method, path, extraHeaders, callback) {
    var wafAttempts = 0;

    function dispatch() {
      var called = false;
      var options = {
        url: BASE_URL + path,
        headers: buildHeaders(path, extraHeaders),
        'auto-cookie': false
      };

      function complete(error, response, body) {
        if (called) return;
        called = true;

        var status = response && typeof response.status !== 'undefined' ? Number(response.status) || 0 : 0;
        var respHeaders = response && response.headers ? response.headers : {};

        if (error) {
          callback({
            error: responseErrorMessage(error),
            status: status,
            json: null,
            hasBody: false,
            wafFailed: false,
            headers: respHeaders
          });
          return;
        }

        var parsed = parseJsonSafe(body);

        // Detect Alibaba Cloud ESA / Tengine JS WAF challenge and solve transparently.
        if (!parsed && typeof body === 'string') {
          var acwScV2 = solveWafChallenge(body);
          if (acwScV2) {
            var updatedCookie = mergeResponseCookies(auth.cookie, respHeaders, [
              { name: 'acw_sc__v2', value: acwScV2, deleted: false }
            ]);
            if (updatedCookie !== auth.cookie) {
              auth.cookie = updatedCookie;
              saveAuth();
            }
            if (wafAttempts < MAX_WAF_RETRIES) {
              wafAttempts += 1;
              log('检测到站点安全验证（WAF），正在自动计算并重试（第 ' + wafAttempts + ' 次）');
              dispatch();
              return;
            }
            callback({
              error: '',
              status: status,
              json: null,
              hasBody: true,
              wafFailed: true,
              headers: respHeaders
            });
            return;
          }
        }

        // Persist any Set-Cookie returned by normal responses (WAF or auth cookie rotation).
        var mergedCookie = mergeResponseCookies(auth.cookie, respHeaders);
        if (mergedCookie !== auth.cookie) {
          auth.cookie = mergedCookie;
          saveAuth();
        }

        callback({
          error: '',
          status: status,
          json: parsed,
          hasBody: typeof body === 'string' ? body.trim().length > 0 : Boolean(body),
          wafFailed: false,
          headers: respHeaders
        });
      }

      try {
        if (String(method).toUpperCase() === 'POST') {
          $httpClient.post(options, complete);
        } else {
          $httpClient.get(options, complete);
        }
      } catch (e) {
        complete(e, null, null);
      }
    }

    dispatch();
  }

  function requestJson(method, path, token, callback) {
    var extra = {};
    if (token) extra.Authorization = 'Bearer ' + token;
    sendRequest(method, path, extra, callback);
  }

  // --- Response classification & formatting ---

  function messageFrom(result) {
    if (!result || !result.json || typeof result.json !== 'object') return '';
    var value = result.json.message || result.json.msg || '';
    if (typeof value !== 'string') return '';
    return redact(value);
  }

  function resultCode(result) {
    if (!result || !result.json || result.json.code === null || typeof result.json.code === 'undefined') return '';
    return String(result.json.code);
  }

  function isLoginFailureText(message) {
    return /(?:请先登录|未登录|登录(?:已|状态)?(?:失效|过期)|会话(?:已)?(?:失效|过期)|session\s+(?:expired|invalid)|unauthorized)/i.test(message || '');
  }

  function isAlreadyMessage(message) {
    return /(?:今日已签到|今天已签到|已经签到|已签到|重复签到|already\s+(?:checked|signed)\s+in|checked\s+in\s+today)/i.test(message || '');
  }

  function isDisabledMessage(message) {
    return /(?:签到(?:功能)?(?:未开启|已关闭|已停用)|check[\s-]?in(?:\s+is)?\s+disabled)/i.test(message || '');
  }

  function isTurnstileMessage(message) {
    return /(?:turnstile|captcha|人机验证|安全验证|请完成.*验证)/i.test(message || '');
  }

  function pad2(number) {
    return number < 10 ? '0' + number : String(number);
  }

  function shanghaiDateParts() {
    var shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
    var year = shifted.getUTCFullYear();
    var month = pad2(shifted.getUTCMonth() + 1);
    var day = pad2(shifted.getUTCDate());
    return { month: year + '-' + month, date: year + '-' + month + '-' + day };
  }

  function formatQuota(quota) {
    var num = Number(quota);
    if (!isFinite(num) || num <= 0) return '';
    var amount = num / QUOTA_PER_UNIT;
    return CURRENCY_SYMBOL + (amount >= 0.01 ? amount.toFixed(2) : amount.toFixed(4));
  }

  function todayRecordFromStatus(json) {
    if (!json || typeof json !== 'object' || !json.data || typeof json.data !== 'object') return null;
    var stats = json.data.stats && typeof json.data.stats === 'object' ? json.data.stats : json.data;
    var records = Array.isArray(stats.records) ? stats.records : [];
    var today = shanghaiDateParts().date;
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (rec && (rec.checkin_date === today || rec.date === today)) return rec;
    }
    return null;
  }

  function isStatusAlready(json) {
    if (!json || typeof json !== 'object') return false;
    var data = json.data;
    if (!data || typeof data !== 'object') return false;
    if (data.checked_in_today === true || data.checkedInToday === true) return true;
    var stats = data.stats && typeof data.stats === 'object' ? data.stats : data;
    if (stats.checked_in_today === true || stats.checkedInToday === true) return true;
    if (isAlreadyMessage(json.message || json.msg || '')) return true;
    return Boolean(todayRecordFromStatus(json));
  }

  function isStatusDisabled(json) {
    if (!json || typeof json !== 'object') return false;
    if (json.data && json.data.enabled === false) return true;
    return isDisabledMessage(json.message || json.msg || '');
  }

  function isStoredTokenUsable() {
    if (!auth.accessToken) return false;
    if (!auth.accessExpiresAt) return true;
    return auth.accessExpiresAt > Math.floor(Date.now() / 1000) + 15;
  }

  // --- Token refresh ---

  function saveRefreshResult(payload) {
    var data = payload && payload.data && typeof payload.data === 'object' ? payload.data : {};
    var token = normalizeToken(data.access_token || '');
    if (token) auth.accessToken = token;
    auth.accessExpiresAt = finitePositiveNumber(data.access_expires_at) || auth.accessExpiresAt;
    if (data.session && typeof data.session === 'object') {
      var sid = cleanHeaderValue(data.session.sid || '');
      if (sid) auth.sessionId = sid;
      var sessionExpiresAt = finitePositiveNumber(data.session.expires_at);
      if (sessionExpiresAt) auth.sessionExpiresAt = sessionExpiresAt;
    }
    if (data.user && typeof data.user === 'object') {
      var userId = Number(data.user.id);
      if (isFinite(userId) && userId > 0 && Math.floor(userId) === userId) auth.userId = userId;
      if (typeof data.user.username === 'string' && data.user.username.trim()) {
        auth.username = data.user.username.trim();
      }
    }
    saveAuth();
  }

  function refreshToken(callback) {
    if (!hasRefreshCookie(auth.cookie)) {
      callback({
        ok: false,
        kind: 'login_required',
        message: '保存的 Cookie 中缺少长期刷新凭据（new_api_refresh）'
      });
      return;
    }

    var retryIndex = 0;
    var useSessionHeader = Boolean(auth.sessionId);

    function attempt() {
      var extraHeaders = {};
      if (useSessionHeader && auth.sessionId) {
        extraHeaders['X-Auth-Session'] = auth.sessionId;
      }

      sendRequest('POST', '/api/user/auth/refresh', extraHeaders, function (result) {
        if (result.error) {
          callback({
            ok: false,
            kind: 'transient',
            message: '刷新令牌时网络请求失败：' + result.error
          });
          return;
        }

        if (result.wafFailed) {
          callback({
            ok: false,
            kind: 'transient',
            message: '刷新令牌时站点安全验证（WAF）未通过（HTTP ' + result.status + '）'
          });
          return;
        }

        var status = result.status;
        var payload = result.json;
        var code = resultCode(result);

        if (status === 409 && code === 'AUTH_SESSION_MISMATCH' && useSessionHeader) {
          useSessionHeader = false;
          attempt();
          return;
        }

        if (status === 409 && code === 'AUTH_REFRESH_RACE' && retryIndex < RACE_DELAYS.length) {
          var delay = RACE_DELAYS[retryIndex];
          retryIndex += 1;
          setTimeout(attempt, delay);
          return;
        }

        if (status === 409 && code === 'AUTH_SESSION_MISMATCH') {
          callback({
            ok: false,
            kind: 'login_required',
            message: '登录会话与当前页面不一致，需要重新打开网页'
          });
          return;
        }

        if (status === 401 && useSessionHeader) {
          useSessionHeader = false;
          attempt();
          return;
        }

        if (status === 401) {
          callback({
            ok: false,
            kind: 'login_required',
            message: '登录会话已过期（HTTP 401）'
          });
          return;
        }

        var validPayload = payload && payload.success === true && payload.data &&
          typeof payload.data.access_token === 'string' && normalizeToken(payload.data.access_token);
        if (status >= 200 && status < 300 && validPayload) {
          saveRefreshResult(payload);
          callback({ ok: true, token: auth.accessToken });
          return;
        }

        if (status === 409) {
          callback({
            ok: false,
            kind: 'login_required',
            message: '刷新令牌被拒绝（HTTP 409' + (code ? '，' + code : '') + '）'
          });
          return;
        }

        if (status === 0 || status === 429 || status >= 500) {
          callback({
            ok: false,
            kind: 'transient',
            message: '刷新令牌暂时失败（HTTP ' + (status || '无响应') + '）'
          });
          return;
        }

        if (!payload) {
          callback({
            ok: false,
            kind: 'failed',
            message: '刷新令牌接口返回了非 JSON 内容（HTTP ' + status + '），可能触发了站点验证'
          });
          return;
        }

        callback({
          ok: false,
          kind: 'failed',
          message: messageFrom(result) || ('刷新令牌失败（HTTP ' + status + (code ? '，' + code : '') + '）')
        });
      });
    }

    attempt();
  }

  // --- Terminal outcomes ---

  function needLogin(detail) {
    var safeDetail = redact(detail || '');
    log('需要重新登录：' + safeDetail);
    notify(
      '南梁 API 需要重新登录',
      '请在浏览器打开 https://api.llm.pm/profile 登录或完整刷新页面，脚本会自动抓取新凭据。' + (safeDetail ? '（' + safeDetail + '）' : '')
    );
    finish();
  }

  function stopWithFailure(detail) {
    var safeDetail = redact(detail || '未知错误');
    log('自动签到失败：' + safeDetail);
    notify('南梁 API 自动签到失败', safeDetail);
    finish();
  }

  function stopWithDisabled() {
    log('网站当前未开启签到');
    notify('南梁 API 签到未开启', '网站当前没有开启每日签到功能。');
    finish();
  }

  function stopWithVerification() {
    log('站点要求 Turnstile 人机验证');
    notify(
      '南梁 API 需要手动验证',
      '站点当前要求 Turnstile 人机验证，请打开 https://api.llm.pm/profile 手动签到一次。'
    );
    finish();
  }

  function stopAlreadyCheckedIn(detail, quotaAwarded) {
    var reward = formatQuota(quotaAwarded);
    var message = detail && detail !== 'success'
      ? detail
      : ('今日已签到' + (reward ? '（已获得 ' + reward + '）' : '') + '，无需重复提交。');
    log('今日已签到，未重复提交');
    notify('南梁 API 今日已签到', message);
    finish();
  }

  function stopSuccess(detail, quotaAwarded) {
    var reward = formatQuota(quotaAwarded);
    var message;
    if (detail && detail !== 'success') {
      message = reward && detail.indexOf(reward) === -1 ? detail + '（获得 ' + reward + '）' : detail;
    } else {
      message = reward ? ('签到成功，本次获得 ' + reward + ' 额度。') : '签到成功。';
    }
    log('签到成功' + (reward ? '（获得 ' + reward + '）' : ''));
    notify('南梁 API 签到成功', message);
    finish();
  }

  // --- Check-in workflow ---

  function reauthenticateAndRetry(canRetry, retry) {
    if (!canRetry || manualToken || !hasRefreshCookie(auth.cookie) || refreshCount >= 1) {
      needLogin('API 返回登录失效');
      return;
    }
    refreshCount += 1;
    log('访问令牌被拒绝，尝试刷新后重试');
    refreshToken(function (result) {
      if (result.ok) {
        retry(result.token, false);
      } else if (result.kind === 'login_required') {
        needLogin(result.message);
      } else {
        stopWithFailure(result.message);
      }
    });
  }

  function submitCheckin(token, canReauth, pathIndex, retryAfterReauth) {
    var paths = ['/api/user/checkin', '/api/user/sign_in'];
    var path = paths[pathIndex];
    requestJson('POST', path, token, function (result) {
      if (result.error) {
        stopWithFailure('提交签到时网络请求失败：' + result.error);
        return;
      }
      if (result.wafFailed) {
        stopWithFailure('提交签到时站点安全验证（WAF）未通过（HTTP ' + result.status + '），请稍后再试。');
        return;
      }
      if (result.status === 401) {
        reauthenticateAndRetry(canReauth, retryAfterReauth);
        return;
      }
      if (result.status === 404 && pathIndex + 1 < paths.length) {
        submitCheckin(token, canReauth, pathIndex + 1, retryAfterReauth);
        return;
      }

      var message = messageFrom(result);
      var data = result.json && result.json.data && typeof result.json.data === 'object' ? result.json.data : null;

      if (isTurnstileMessage(message)) {
        stopWithVerification();
        return;
      }
      if (isDisabledMessage(message) || (data && data.enabled === false)) {
        stopWithDisabled();
        return;
      }
      if (data && data.already_checked_in === true) {
        stopAlreadyCheckedIn(message, data.quota_awarded);
        return;
      }
      if (isAlreadyMessage(message)) {
        stopAlreadyCheckedIn(message, data && data.quota_awarded);
        return;
      }
      if (isLoginFailureText(message)) {
        reauthenticateAndRetry(canReauth, retryAfterReauth);
        return;
      }

      if (!result.json) {
        if (result.status === 429) {
          stopWithFailure('请求过于频繁（HTTP 429），请稍后再试。');
          return;
        }
        if (result.status >= 500) {
          stopWithFailure('服务器暂时不可用（HTTP ' + result.status + '），请稍后再试。');
          return;
        }
        stopWithFailure('签到接口返回了非 JSON 内容（HTTP ' + result.status + '），可能触发了站点验证。');
        return;
      }

      if (result.status >= 200 && result.status < 300 && result.json.success === true) {
        stopSuccess(message, data && data.quota_awarded);
        return;
      }
      if (data && (data.checked_in_today === true || data.checkedInToday === true)) {
        stopAlreadyCheckedIn(message, data.quota_awarded);
        return;
      }
      if (result.status === 429) {
        stopWithFailure('请求过于频繁（HTTP 429），请稍后再试。');
        return;
      }
      if (result.status >= 500) {
        stopWithFailure('服务器暂时不可用（HTTP ' + result.status + '），请稍后再试。');
        return;
      }
      stopWithFailure(message || ('签到未成功（HTTP ' + result.status + '）'));
    });
  }

  function runCheckinWithToken(token, canReauth) {
    var month = shanghaiDateParts().month;
    var retryAfterReauth = function (newToken, allowAnother) {
      runCheckinWithToken(newToken, Boolean(allowAnother));
    };

    requestJson('GET', '/api/user/checkin?month=' + encodeURIComponent(month), token, function (statusResult) {
      if (statusResult.error) {
        stopWithFailure('查询签到状态失败：' + statusResult.error);
        return;
      }
      if (statusResult.wafFailed) {
        stopWithFailure('查询签到状态时站点安全验证（WAF）未通过（HTTP ' + statusResult.status + '），请稍后再试。');
        return;
      }
      if (statusResult.status === 401) {
        reauthenticateAndRetry(canReauth, retryAfterReauth);
        return;
      }
      if (statusResult.status === 404) {
        submitCheckin(token, canReauth, 0, retryAfterReauth);
        return;
      }

      var statusMessage = messageFrom(statusResult);
      if (isTurnstileMessage(statusMessage)) {
        stopWithVerification();
        return;
      }
      if (isDisabledMessage(statusMessage) || isStatusDisabled(statusResult.json)) {
        stopWithDisabled();
        return;
      }
      if (isStatusAlready(statusResult.json)) {
        var todayRec = todayRecordFromStatus(statusResult.json);
        stopAlreadyCheckedIn(statusMessage, todayRec && todayRec.quota_awarded);
        return;
      }
      if (isLoginFailureText(statusMessage)) {
        reauthenticateAndRetry(canReauth, retryAfterReauth);
        return;
      }

      if (!statusResult.json) {
        if (statusResult.status === 429) {
          stopWithFailure('查询签到状态过于频繁（HTTP 429），请稍后再试。');
          return;
        }
        if (statusResult.status >= 500) {
          stopWithFailure('查询签到状态时服务器暂时不可用（HTTP ' + statusResult.status + '），请稍后再试。');
          return;
        }
        stopWithFailure('签到状态接口返回了非 JSON 内容（HTTP ' + statusResult.status + '），可能触发了站点验证。');
        return;
      }

      if (statusResult.status >= 200 && statusResult.status < 300) {
        if (statusResult.json.success === true) {
          submitCheckin(token, canReauth, 0, retryAfterReauth);
          return;
        }
        stopWithFailure(statusMessage || ('读取签到状态失败（HTTP ' + statusResult.status + '）'));
        return;
      }

      if (statusResult.status === 429) {
        stopWithFailure('查询签到状态过于频繁（HTTP 429），请稍后再试。');
        return;
      }
      if (statusResult.status >= 500) {
        stopWithFailure('查询签到状态时服务器暂时不可用（HTTP ' + statusResult.status + '），请稍后再试。');
        return;
      }
      stopWithFailure(statusMessage || ('无法读取签到状态（HTTP ' + statusResult.status + '）'));
    });
  }

  function run() {
    var override = parseArgument(typeof $argument !== 'undefined' ? $argument : '');
    if (override.token) {
      manualToken = override.token;
      auth.accessToken = manualToken;
      auth.accessExpiresAt = 0;
    } else if (override.cookie) {
      manualCookieOverride = true;
      auth.cookie = override.cookie;
      auth.accessToken = '';
      auth.accessExpiresAt = 0;
      auth.sessionId = '';
    }

    if (!auth.accessToken && !auth.cookie && !auth.sessionId) {
      log('尚未抓到登录凭据');
      notify(
        '南梁 API 尚未抓到登录凭据',
        '请先在浏览器打开 https://api.llm.pm/profile 并登录或完整刷新页面，Surge 会自动保存凭据。'
      );
      finish();
      return;
    }

    var proceedWithToken = function (token) {
      if (!token) {
        needLogin('没有可用的访问令牌');
        return;
      }
      runCheckinWithToken(token, !manualToken && hasRefreshCookie(auth.cookie));
    };

    if (manualToken) {
      proceedWithToken(manualToken);
      return;
    }

    if (!hasRefreshCookie(auth.cookie)) {
      if (isStoredTokenUsable()) {
        log('当前缺少长期刷新 Cookie（new_api_refresh），先尝试使用尚未过期的访问令牌；请随后完整刷新个人资料页以抓全凭据');
        proceedWithToken(auth.accessToken);
      } else if (auth.cookie && hasCookie(auth.cookie, SESSION_MARKER_COOKIE)) {
        needLogin('保存的 Cookie 中只有会话标记，缺少长期刷新 Cookie（new_api_refresh）');
      } else if (auth.accessToken) {
        needLogin('访问令牌已过期且没有保存的刷新 Cookie');
      } else {
        needLogin('没有保存的刷新 Cookie');
      }
      return;
    }

    refreshToken(function (result) {
      if (result.ok) {
        proceedWithToken(result.token);
        return;
      }
      if (result.kind === 'login_required') {
        needLogin(result.message);
        return;
      }
      if (isStoredTokenUsable()) {
        log('刷新暂时失败，改用尚未过期的已保存令牌');
        proceedWithToken(auth.accessToken);
        return;
      }
      stopWithFailure(result.message || '刷新令牌失败，且没有仍有效的缓存令牌');
    });
  }

  try {
    run();
  } catch (e) {
    stopWithFailure('脚本执行异常：' + responseErrorMessage(e));
  }
})();
