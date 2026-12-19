// AnyRouter credential capture for Surge.
// Use this file for:
//   1) type=http-request  pattern=^https://anyrouter.top/api/
//   2) type=http-response pattern=^https://anyrouter.top/api/user/auth/refresh(?:\?|$)
//      requires-body=true,max-size=1048576,full-header-mode=true
// Credentials are stored only in Surge's local persistentStore.
(function () {
  'use strict';

  var SCRIPT_VERSION = '1.1.0';
  var STORE_KEY = 'anyrouter_auth_v1';
  var SESSION_COOKIE = 'new_api_has_session';
  var API_PATTERN = /^https:\/\/anyrouter\.top\/api(?:\/|$)/i;
  var REFRESH_PATTERN = /^https:\/\/anyrouter\.top\/api\/user\/auth\/refresh(?:\?|$)/i;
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

  function headerValues(headers, name) {
    var wanted = String(name).toLowerCase();
    var values = [];
    if (!headers || typeof headers !== 'object') return values;
    if (Array.isArray(headers)) {
      headers.forEach(function (item) {
        if (!item || typeof item !== 'object') return;
        var field = item.field || item.name || item.key;
        if (String(field || '').toLowerCase() !== wanted) return;
        var value = item.value;
        if (Array.isArray(value)) {
          value.forEach(function (entry) {
            if (entry !== null && typeof entry !== 'undefined') values.push(String(entry));
          });
        } else if (value !== null && typeof value !== 'undefined') {
          values.push(String(value));
        }
      });
      return values;
    }
    Object.keys(headers).forEach(function (key) {
      if (String(key).toLowerCase() !== wanted) return;
      var value = headers[key];
      if (Array.isArray(value)) {
        value.forEach(function (item) {
          if (item !== null && typeof item !== 'undefined') values.push(String(item));
        });
      } else if (value !== null && typeof value !== 'undefined') {
        values.push(String(value));
      }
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
    var cleaned = value.replace(/[\r\n]+/g, '').trim();
    return cleaned;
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
      if (!name || /[\s;,=]/.test(name)) return;
      pairs.push({ name: name, value: value, deleted: false });
    });
    return pairs;
  }

  function parseSetCookieHeader(raw) {
    var changes = [];
    if (typeof raw !== 'string' || !raw.trim()) return changes;
    raw = raw.replace(/[\r\n]+/g, ', ');
    var starts = [];
    var matcher = /(?:^|,\s*)([!#$%&'*+\-.^_`|~0-9A-Za-z]+)=/g;
    var match;
    while ((match = matcher.exec(raw))) {
      var nameIndex = match.index + match[0].lastIndexOf(match[1] + '=');
      starts.push({ index: nameIndex, name: match[1] });
    }
    for (var i = 0; i < starts.length; i++) {
      var start = starts[i].index;
      var end = i + 1 < starts.length ? starts[i + 1].index : raw.length;
      var segment = raw.slice(start, end).replace(/,\s*$/, '').trim();
      var firstPart = segment.split(';')[0];
      var eq = firstPart.indexOf('=');
      if (eq <= 0) continue;
      var name = firstPart.slice(0, eq).trim();
      var value = firstPart.slice(eq + 1).trim();
      var deleted = value === '' || isExpiredSetCookie(segment);
      changes.push({ name: name, value: value, deleted: deleted });
    }
    return changes;
  }

  function isExpiredSetCookie(segment) {
    var maxAge = /(?:^|;)\s*max-age\s*=\s*(-?\d+)/i.exec(segment);
    if (maxAge && Number(maxAge[1]) <= 0) return true;
    var expires = /(?:^|;)\s*expires\s*=\s*([^;]+)/i.exec(segment);
    if (expires) {
      var timestamp = Date.parse(expires[1]);
      if (!isNaN(timestamp) && timestamp <= Date.now()) return true;
    }
    return false;
  }

  function mergeCookieChanges(existingCookie, changes) {
    var pairs = parseCookieHeader(existingCookie);
    var indexByName = {};
    pairs.forEach(function (pair, index) {
      indexByName[pair.name] = index;
    });
    changes.forEach(function (change) {
      if (!change || !change.name || /[\s;,=]/.test(change.name)) return;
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
      return pair.name === name;
    });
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
    return Boolean(auth.accessToken || auth.sessionId || hasCookie(auth.cookie, SESSION_COOKIE));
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

  function announceFirstCapture(auth, existedBefore) {
    var content = auth.username ? '账号：' + auth.username : (auth.userId ? '账号 ID：' + auth.userId : '');
    var hasLoginCookie = hasCookie(auth.cookie, SESSION_COOKIE);
    if (hasLoginCookie) {
      console.log('[AnyRouter] 登录凭据已抓取（含登录 Cookie）' + (content ? '（' + content + '）' : ''));
    } else {
      console.log('[AnyRouter] 已抓到令牌，但没有抓到登录 Cookie；请完整刷新 AnyRouter 页面');
    }
    if (existedBefore) return;
    try {
      if (hasLoginCookie) {
        $notification.post(
          'AnyRouter 登录 Cookie 已抓取',
          '自动签到已就绪',
          '每日定时任务会先刷新令牌，再查询并完成签到。'
        );
      } else {
        $notification.post(
          'AnyRouter 未抓到登录 Cookie',
          '当前只保存了令牌',
          '请在已登录的 AnyRouter 页面执行完整刷新，并确认 Surge MITM 已开启。'
        );
      }
    } catch (e) {
      // Notification permission is optional; persistent storage already succeeded.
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

    next.updatedAt = Date.now();
    if (!saveAuth(next)) return;
    if (!existedBefore) {
      announceFirstCapture(next, false);
    } else if (previous.accessToken !== next.accessToken || previous.sessionId !== next.sessionId) {
      console.log('[AnyRouter] 登录凭据已更新');
    } else if (previous.cookie !== next.cookie) {
      console.log('[AnyRouter] 登录 Cookie 已更新');
    }
  }

  function handleResponse() {
    var request = typeof $request !== 'undefined' && $request ? $request : {};
    var response = typeof $response !== 'undefined' && $response ? $response : {};
    if (!REFRESH_PATTERN.test(String(request.url || ''))) return;

    var status = Number(response.status || 0);
    var payload = response.body;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (e) {
        console.log('[AnyRouter] 刷新响应不是 JSON（HTTP ' + status + '），未覆盖已有凭据');
        return;
      }
    }
    if (!payload || typeof payload !== 'object') {
      console.log('[AnyRouter] 刷新响应为空（HTTP ' + status + '），未覆盖已有凭据');
      return;
    }

    var data = payload.data;
    var token = data && typeof data.access_token === 'string'
      ? cleanSecret(data.access_token)
      : '';
    var code = payload.code ? String(payload.code) : '';
    if (status < 200 || status >= 300 || payload.success !== true || !token || /\s/.test(token)) {
      console.log('[AnyRouter] 刷新响应未成功（HTTP ' + status + (code ? '，' + code : '') + '），未覆盖已有凭据');
      return;
    }

    var previous = loadAuth();
    var existedBefore = hasStoredCredential(previous);
    var next = copyAuth(previous);
    next.accessToken = token;
    next.tokenType = 'Bearer';
    next.accessExpiresAt = finitePositiveNumber(data.access_expires_at) || next.accessExpiresAt || 0;

    if (data.session && typeof data.session === 'object') {
      var sid = cleanSecret(data.session.sid || '');
      if (sid) next.sessionId = sid;
      next.sessionExpiresAt = finitePositiveNumber(data.session.expires_at) || next.sessionExpiresAt || 0;
    }
    if (data.user && typeof data.user === 'object') {
      var userId = normalizeUserId(data.user.id);
      if (userId) next.userId = userId;
      if (typeof data.user.username === 'string' && data.user.username.trim()) {
        next.username = data.user.username.trim();
      }
    }

    var requestCookie = headerValues(request.headers || {}, 'cookie').join('; ');
    if (requestCookie) next.cookie = mergeCookieHeader(next.cookie, requestCookie);
    next.cookie = mergeSetCookieHeaders(next.cookie, response.headers || {});

    var userAgent = cleanSecret(firstHeader(request.headers || {}, 'user-agent'));
    if (userAgent) next.userAgent = userAgent;

    if (!next.cookie && !hasStoredCredential(next)) return;
    next.updatedAt = Date.now();
    if (!saveAuth(next)) return;
    if (!existedBefore) {
      announceFirstCapture(next, false);
    } else if (previous.accessToken !== next.accessToken || previous.sessionId !== next.sessionId) {
      console.log('[AnyRouter] 登录凭据已更新');
    }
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
