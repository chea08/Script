// AnyRouter credential capture for Surge (v2.0.0).
// Use this file for:
//   1) type=http-request  pattern=^https:\/\/anyrouter\.top\/api\/
//      requires-body=false,full-header-mode=true
//   2) type=http-response pattern=^https:\/\/anyrouter\.top\/api\/(?:user\/auth\/refresh|user\/login(?:\/[^/?#]+)?|user\/passkey\/login(?:\/[^/?#]+)?|oauth\/[^/?#]+)(?:\?|$)
//      requires-body=true,max-size=1048576,full-header-mode=true
// Credentials are stored only in Surge's local persistentStore.
(function () {
  'use strict';

  var SCRIPT_VERSION = '2.0.0';
  var STORE_KEY = 'anyrouter_auth_v1';
  var REFRESH_COOKIE = 'new_api_refresh';
  var SESSION_MARKER_COOKIE = 'new_api_has_session';
  var LEGACY_SESSION_COOKIE = 'session';
  var API_PATTERN = /^https:\/\/anyrouter\.top\/api(?:\/|$)/i;
  var AUTH_RESPONSE_PATTERN = /^https:\/\/anyrouter\.top\/api\/(?:user\/auth\/refresh|user\/login(?:\/[^/?#]+)?|user\/passkey\/login(?:\/[^/?#]+)?|oauth\/[^/?#]+)(?:\?|$)/i;
  var COOKIE_ATTR_PATTERN = /^(?:path|domain|expires|max-age|samesite|priority|httponly|secure|partitioned)$/i;
  var isHttpResponse = typeof $response !== 'undefined' && $response !== null;

  function loadAuth() {
    try {
      var raw = $persistentStore.read(STORE_KEY);
      if (!raw) return {};
      var value = JSON.parse(raw);
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (e) {
      return {};
    }
  }

  function copyAuth(source) {
    var target = {};
    Object.keys(source || {}).forEach(function (key) {
      target[key] = source[key];
    });
    return target;
  }

  function saveAuth(auth) {
    try {
      var result = $persistentStore.write(JSON.stringify(auth), STORE_KEY);
      if (result === false) {
        console.log('[AnyRouter] 凭据写入 Surge 持久存储失败');
        return false;
      }
      return true;
    } catch (e) {
      console.log('[AnyRouter] 凭据写入 Surge 持久存储失败');
      return false;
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

  function firstHeader(headers, name) {
    var values = headerValues(headers, name);
    for (var i = 0; i < values.length; i++) {
      var value = values[i].replace(/[\r\n]+/g, ' ').trim();
      if (value) return value;
    }
    return '';
  }

  function cleanSecret(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\r\n]+/g, '').trim();
  }

  function parseCookieHeader(raw) {
    var pairs = [];
    if (typeof raw !== 'string') return pairs;
    raw = raw.replace(/[\r\n]+/g, '; ');
    raw.split(';').forEach(function (part) {
      var item = part.trim();
      if (!item) return;
      var eq = item.indexOf('=');
      if (eq <= 0) return;
      var name = item.slice(0, eq).trim();
      var value = item.slice(eq + 1).trim();
      if (!name || /[\s;,=]/.test(name) || COOKIE_ATTR_PATTERN.test(name)) return;
      pairs.push({ name: name, value: value, deleted: false });
    });
    return pairs;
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
      var deleted = cookieValue === '' || isExpiredSetCookie(segment);
      changes.push({ name: cookieName, value: cookieValue, deleted: deleted });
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
      var value = cleanSecret(change.value || '');
      var knownIndex = Object.prototype.hasOwnProperty.call(indexByName, change.name)
        ? indexByName[change.name]
        : -1;
      if (change.deleted) {
        if (knownIndex >= 0) pairs[knownIndex] = null;
        return;
      }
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

  function mergeCookieHeader(existingCookie, requestCookie) {
    return mergeCookieChanges(existingCookie, parseCookieHeader(requestCookie));
  }

  function mergeSetCookieHeaders(existingCookie, responseHeaders) {
    var changes = [];
    headerValues(responseHeaders, 'set-cookie').forEach(function (raw) {
      changes = changes.concat(parseSetCookieHeader(raw));
    });
    return mergeCookieChanges(existingCookie, changes);
  }

  function hasCookie(cookie, name) {
    return parseCookieHeader(cookie).some(function (pair) {
      return pair.name === name && pair.value !== '';
    });
  }

  function hasRefreshCookie(cookie) {
    return hasCookie(cookie, REFRESH_COOKIE) || hasCookie(cookie, LEGACY_SESSION_COOKIE);
  }

  function extractBearer(raw) {
    var value = cleanSecret(raw || '');
    var match = /^Bearer\s+(.+)$/i.exec(value);
    if (match) value = match[1].trim();
    if (!value || /\s/.test(value)) return '';
    return value;
  }

  function finitePositiveNumber(value) {
    var number = Number(value);
    return isFinite(number) && number > 0 ? number : 0;
  }

  function normalizeUserId(value) {
    var number = Number(value);
    if (isFinite(number) && number > 0 && Math.floor(number) === number) return number;
    return 0;
  }

  function hasStoredCredential(auth) {
    return Boolean(
      auth.accessToken ||
      auth.sessionId ||
      hasRefreshCookie(auth.cookie) ||
      hasCookie(auth.cookie, SESSION_MARKER_COOKIE)
    );
  }

  function sameCredentialFields(left, right) {
    var fields = [
      'accessToken', 'accessExpiresAt', 'sessionId', 'sessionExpiresAt',
      'userId', 'username', 'cookie', 'userAgent'
    ];
    return fields.every(function (field) {
      return (left[field] || '') === (right[field] || '');
    });
  }

  function accountSuffix(auth) {
    if (auth.username) return '（账号：' + auth.username + '）';
    if (auth.userId) return '（账号 ID：' + auth.userId + '）';
    return '';
  }

  function notifySafe(title, subtitle, body) {
    try {
      $notification.post(title, subtitle, body);
    } catch (e) {
      // Notification permission is optional; persistent storage already succeeded.
    }
  }

  function reportCapture(previous, next, existedBefore) {
    var wasReady = hasRefreshCookie(previous.cookie);
    var isReady = hasRefreshCookie(next.cookie);
    var suffix = accountSuffix(next);

    if (isReady && !wasReady) {
      console.log('[AnyRouter] 登录凭据已抓取（含刷新 Cookie）' + suffix);
      notifySafe(
        'AnyRouter 登录凭据已就绪',
        '已抓到长期刷新 Cookie' + suffix,
        '每日定时任务将自动通过站点验证、刷新令牌并完成签到。'
      );
      return;
    }

    if (!existedBefore) {
      console.log('[AnyRouter] 已抓到短期令牌，但尚未抓到刷新 Cookie（new_api_refresh）；请完整刷新 AnyRouter 页面');
      notifySafe(
        'AnyRouter 尚未抓到刷新 Cookie',
        '当前仅保存了短期令牌',
        '请在已登录的 https://anyrouter.top/profile 页面执行完整刷新，触发令牌刷新后即可就绪。'
      );
      return;
    }

    if (previous.accessToken !== next.accessToken || previous.sessionId !== next.sessionId) {
      console.log('[AnyRouter] 登录凭据已更新' + (isReady ? '' : '（仍缺少刷新 Cookie，请刷新个人资料页）'));
    } else if (previous.cookie !== next.cookie) {
      console.log('[AnyRouter] 登录 Cookie 已更新');
    }
  }

  function handleRequest() {
    var request = typeof $request !== 'undefined' && $request ? $request : {};
    if (!API_PATTERN.test(String(request.url || ''))) return;

    var headers = request.headers || {};
    var previous = loadAuth();
    var existedBefore = hasStoredCredential(previous);
    var next = copyAuth(previous);

    var bearer = extractBearer(firstHeader(headers, 'authorization'));
    if (bearer) next.accessToken = bearer;

    var sessionId = cleanSecret(firstHeader(headers, 'x-auth-session'));
    if (sessionId) next.sessionId = sessionId;

    var requestCookie = headerValues(headers, 'cookie').join('; ');
    if (requestCookie) next.cookie = mergeCookieHeader(next.cookie, requestCookie);

    var userAgent = cleanSecret(firstHeader(headers, 'user-agent'));
    if (userAgent) next.userAgent = userAgent;

    var userId = normalizeUserId(firstHeader(headers, 'new-api-user'));
    if (userId) next.userId = userId;

    if (!hasStoredCredential(next)) return;
    if (existedBefore && sameCredentialFields(previous, next)) return;

    next.scriptVersion = SCRIPT_VERSION;
    next.updatedAt = Date.now();
    if (!saveAuth(next)) return;
    reportCapture(previous, next, existedBefore);
  }

  function handleResponse() {
    var request = typeof $request !== 'undefined' && $request ? $request : {};
    var response = typeof $response !== 'undefined' && $response ? $response : {};
    var url = String(request.url || '');
    if (!AUTH_RESPONSE_PATTERN.test(url)) return;

    var status = Number(response.status || 0);
    if (status < 200 || status >= 300) {
      console.log('[AnyRouter] 认证响应未成功（HTTP ' + status + '），未覆盖已有凭据');
      return;
    }

    var payload = response.body;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (e) {
        console.log('[AnyRouter] 认证响应不是 JSON（HTTP ' + status + '），未覆盖已有凭据');
        return;
      }
    }
    if (!payload || typeof payload !== 'object') {
      console.log('[AnyRouter] 认证响应为空（HTTP ' + status + '），未覆盖已有凭据');
      return;
    }

    var code = payload.code ? String(payload.code) : '';
    if (payload.success !== true) {
      console.log('[AnyRouter] 认证响应未成功（HTTP ' + status + (code ? '，' + code : '') + '），未覆盖已有凭据');
      return;
    }

    var data = payload.data && typeof payload.data === 'object' ? payload.data : {};
    var token = typeof data.access_token === 'string' ? cleanSecret(data.access_token) : '';
    var hasValidToken = Boolean(token && !/\s/.test(token));

    var responseSetCookies = [];
    headerValues(response.headers || {}, 'set-cookie').forEach(function (raw) {
      responseSetCookies = responseSetCookies.concat(parseSetCookieHeader(raw));
    });
    var responseSetsAuthCookie = responseSetCookies.some(function (change) {
      return !change.deleted && (change.name === REFRESH_COOKIE || change.name === LEGACY_SESSION_COOKIE);
    });

    if (!hasValidToken && !responseSetsAuthCookie) {
      console.log('[AnyRouter] 认证响应未包含令牌或刷新 Cookie，未覆盖已有凭据');
      return;
    }

    var previous = loadAuth();
    var existedBefore = hasStoredCredential(previous);
    var next = copyAuth(previous);

    if (hasValidToken) {
      next.accessToken = token;
      next.tokenType = 'Bearer';
      next.accessExpiresAt = finitePositiveNumber(data.access_expires_at) || next.accessExpiresAt || 0;
    }

    if (data.session && typeof data.session === 'object') {
      var sid = cleanSecret(data.session.sid || '');
      if (sid) next.sessionId = sid;
      next.sessionExpiresAt = finitePositiveNumber(data.session.expires_at) || next.sessionExpiresAt || 0;
    }

    var userObj = data.user && typeof data.user === 'object' ? data.user : data;
    if (userObj && typeof userObj === 'object') {
      var userId = normalizeUserId(userObj.id);
      if (userId) next.userId = userId;
      if (typeof userObj.username === 'string' && userObj.username.trim()) {
        next.username = userObj.username.trim();
      }
    }

    var requestCookie = headerValues(request.headers || {}, 'cookie').join('; ');
    if (requestCookie) next.cookie = mergeCookieHeader(next.cookie, requestCookie);
    if (responseSetCookies.length) next.cookie = mergeCookieChanges(next.cookie, responseSetCookies);

    var userAgent = cleanSecret(firstHeader(request.headers || {}, 'user-agent'));
    if (userAgent) next.userAgent = userAgent;

    if (!hasStoredCredential(next)) return;
    if (existedBefore && sameCredentialFields(previous, next)) return;

    next.scriptVersion = SCRIPT_VERSION;
    next.updatedAt = Date.now();
    if (!saveAuth(next)) return;
    reportCapture(previous, next, existedBefore);
  }

  try {
    if (isHttpResponse) handleResponse();
    else handleRequest();
  } catch (e) {
    console.log('[AnyRouter] 凭据抓取已跳过一次请求');
  } finally {
    $done({});
  }
})();
