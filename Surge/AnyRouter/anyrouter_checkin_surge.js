// AnyRouter automatic check-in for Surge cron scripts.
// It reads credentials captured by anyrouter_capture_surge.js, refreshes the
// short-lived access token with the browser session cookie, checks today's
// status, and only sends the check-in POST when needed.
//
// Optional manual override (Surge "argument=" setting):
//   token=YOUR_BEARER_TOKEN   or   cookie=YOUR_COOKIE_STRING
(function () {
  'use strict';

  var SCRIPT_VERSION = '1.1.0';
  var BASE_URL = 'https://anyrouter.top';
  var STORE_KEY = 'anyrouter_auth_v1';
  var SESSION_COOKIE = 'new_api_has_session';
  var RACE_DELAYS = [80, 200, 500];

  var finished = false;
  var auth = loadAuth();
  var manualToken = '';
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
      console.log('[AnyRouter] ' + message);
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
    try {
      auth.updatedAt = Date.now();
      var result = $persistentStore.write(JSON.stringify(auth), STORE_KEY);
      if (result === false) log('无法把最新凭据写回 Surge 持久存储');
    } catch (e) {
      log('无法把最新凭据写回 Surge 持久存储');
    }
  }

  function hasCookie(cookie, name) {
    if (typeof cookie !== 'string') return false;
    var parts = cookie.replace(/[\r\n]+/g, '; ').split(';');
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf('=');
      if (eq > 0 && parts[i].slice(0, eq).trim() === name) return true;
    }
    return false;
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
      if (!name || /[\s;,=]/.test(name)) return;
      pairs.push({ name: name, value: value });
    });
    return pairs;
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
      changes.push({
        name: name,
        value: value,
        deleted: value === '' || isExpiredSetCookie(segment)
      });
    }
    return changes;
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

  function mergeCookieChanges(existingCookie, changes) {
    var pairs = parseCookieHeader(existingCookie);
    var indexByName = {};
    pairs.forEach(function (pair, index) {
      indexByName[pair.name] = index;
    });
    changes.forEach(function (change) {
      if (!change || !change.name || /[\s;,=]/.test(change.name)) return;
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

  function mergeResponseCookies(existingCookie, responseHeaders) {
    var changes = [];
    headerValues(responseHeaders, 'set-cookie').forEach(function (raw) {
      changes = changes.concat(parseSetCookieHeader(raw));
    });
    return mergeCookieChanges(existingCookie, changes);
  }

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

  function baseHeaders() {
    var headers = {
      Accept: 'application/json, text/plain, */*',
      Origin: BASE_URL,
      Referer: BASE_URL + '/profile',
      'Cache-Control': 'no-cache, no-store'
    };
    if (auth.userAgent) headers['User-Agent'] = auth.userAgent;
    return headers;
  }

  function apiHeaders(token) {
    var headers = baseHeaders();
    if (token) headers.Authorization = 'Bearer ' + token;
    if (auth.cookie) headers.Cookie = auth.cookie;
    return headers;
  }

  function requestJson(method, path, token, callback) {
    var called = false;
    function complete(error, response, body) {
      if (called) return;
      called = true;
      var status = 0;
      if (response && typeof response.status !== 'undefined') status = Number(response.status) || 0;
      var parsed = null;
      if (body && typeof body === 'object') {
        parsed = body;
      } else if (typeof body === 'string' && body.trim()) {
        try {
          parsed = JSON.parse(body);
        } catch (e) {
          parsed = null;
        }
      }
      callback({
        error: responseErrorMessage(error),
        status: status,
        json: parsed,
        hasBody: typeof body === 'string' ? body.trim().length > 0 : Boolean(body),
        headers: response && response.headers ? response.headers : {}
      });
    }

    var options = {
      url: BASE_URL + path,
      headers: apiHeaders(token)
    };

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

  function isStatusAlready(json) {
    if (!json || typeof json !== 'object') return false;
    var data = json.data;
    if (!data || typeof data !== 'object') return false;
    if (data.checked_in_today === true || data.checkedInToday === true) return true;
    var stats = data.stats && typeof data.stats === 'object' ? data.stats : data;
    if (stats.checked_in_today === true || stats.checkedInToday === true) return true;
    if (isAlreadyMessage(json.message || json.msg || '')) return true;
    var records = Array.isArray(stats.records) ? stats.records : [];
    var today = shanghaiDateParts().date;
    return records.some(function (record) {
      return record && (record.checkin_date === today || record.date === today);
    });
  }

  function isStatusDisabled(json) {
    if (!json || typeof json !== 'object') return false;
    if (json.data && json.data.enabled === false) return true;
    return isDisabledMessage(json.message || json.msg || '');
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

  function isStoredTokenUsable() {
    if (!auth.accessToken) return false;
    if (!auth.accessExpiresAt) return true;
    return auth.accessExpiresAt > Math.floor(Date.now() / 1000) + 15;
  }

  function saveRefreshResult(payload, responseHeaders) {
    var data = payload && payload.data && typeof payload.data === 'object' ? payload.data : {};
    auth.accessToken = normalizeToken(data.access_token || '');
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
      if (typeof data.user.username === 'string' && data.user.username.trim()) auth.username = data.user.username.trim();
    }
    var rotatedCookie = mergeResponseCookies(auth.cookie, responseHeaders || {});
    if (rotatedCookie) auth.cookie = rotatedCookie;
    saveAuth();
  }

  function refreshToken(callback) {
    if (!auth.cookie) {
      callback({ ok: false, kind: 'login_required', message: '没有保存的登录 Cookie' });
      return;
    }

    var retryIndex = 0;
    var useSessionHeader = Boolean(auth.sessionId);

    function attempt() {
      var headers = baseHeaders();
      headers.Cookie = auth.cookie;
      if (useSessionHeader && auth.sessionId) headers['X-Auth-Session'] = auth.sessionId;

      var options = {
        url: BASE_URL + '/api/user/auth/refresh',
        headers: headers
      };

      var completed = false;
      function handle(error, response, body) {
        if (completed) return;
        completed = true;
        if (error) {
          callback({
            ok: false,
            kind: 'transient',
            message: '刷新令牌时网络请求失败：' + responseErrorMessage(error)
          });
          return;
        }

        var status = response && typeof response.status !== 'undefined' ? Number(response.status) || 0 : 0;
        var payload = null;
        if (body && typeof body === 'object') payload = body;
        else if (typeof body === 'string' && body.trim()) {
          try {
            payload = JSON.parse(body);
          } catch (e) {
            payload = null;
          }
        }
        var code = payload && payload.code !== null && typeof payload.code !== 'undefined' ? String(payload.code) : '';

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
          callback({ ok: false, kind: 'login_required', message: '登录会话已过期（HTTP 401）' });
          return;
        }

        var validPayload = payload && payload.success === true && payload.data &&
          typeof payload.data.access_token === 'string' && normalizeToken(payload.data.access_token);
        if (status >= 200 && status < 300 && validPayload) {
          saveRefreshResult(payload, response && response.headers ? response.headers : {});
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

        callback({
          ok: false,
          kind: 'failed',
          message: '刷新令牌失败（HTTP ' + status + (code ? '，' + code : '') + '）'
        });
      }

      try {
        $httpClient.post(options, handle);
      } catch (e) {
        handle(e, null, null);
      }
    }

    attempt();
  }

  function needLogin(detail) {
    log('需要重新登录：' + detail);
    notify(
      'AnyRouter 需要重新登录',
      '请在浏览器打开 https://anyrouter.top/profile 登录或刷新页面，脚本会自动抓取新凭据。' + (detail ? '（' + detail + '）' : '')
    );
    finish();
  }

  function stopWithFailure(detail) {
    var safeDetail = redact(detail || '未知错误');
    log('自动签到失败：' + safeDetail);
    notify('AnyRouter 自动签到失败', safeDetail);
    finish();
  }

  function stopWithDisabled() {
    log('网站当前未开启签到');
    notify('AnyRouter 签到未开启', '网站当前没有开启每日签到功能。');
    finish();
  }

  function stopWithVerification() {
    log('站点要求 Turnstile 人机验证');
    notify(
      'AnyRouter 需要手动验证',
      '站点当前要求 Turnstile 人机验证，请打开 https://anyrouter.top/profile 手动签到一次。'
    );
    finish();
  }

  function stopAlreadyCheckedIn(detail) {
    var message = detail && detail !== 'success' ? detail : '今日已签到，无需重复提交。';
    log('今日已签到，未重复提交');
    notify('AnyRouter 今日已签到', message);
    finish();
  }

  function stopSuccess(detail) {
    var message = detail && detail !== 'success' ? detail : '签到成功。';
    log('签到成功');
    notify('AnyRouter 签到成功', message);
    finish();
  }

  function reauthenticateAndRetry(canRetry, retry) {
    if (!canRetry || manualToken || !auth.cookie || refreshCount >= 1) {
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
      if (data && (data.checked_in_today === true || data.already_checked_in === true || data.checkedInToday === true)) {
        stopAlreadyCheckedIn(message);
        return;
      }
      if (isAlreadyMessage(message)) {
        stopAlreadyCheckedIn(message);
        return;
      }
      if (isLoginFailureText(message)) {
        reauthenticateAndRetry(canReauth, retryAfterReauth);
        return;
      }

      if (result.status >= 200 && result.status < 300 && result.json && result.json.success === true) {
        stopSuccess(message);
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
      if (!result.json) {
        stopWithFailure('签到接口返回了非 JSON 内容（HTTP ' + result.status + '），可能触发了站点验证。');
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
      if (statusResult.status === 401) {
        reauthenticateAndRetry(canReauth, retryAfterReauth);
        return;
      }

      if (statusResult.status === 404) {
        submitCheckin(token, canReauth, 0, retryAfterReauth);
        return;
      }

      if (statusResult.error) {
        stopWithFailure('查询签到状态失败：' + statusResult.error);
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
        stopAlreadyCheckedIn(statusMessage);
        return;
      }
      if (isLoginFailureText(statusMessage)) {
        reauthenticateAndRetry(canReauth, retryAfterReauth);
        return;
      }

      if (statusResult.status >= 200 && statusResult.status < 300) {
        if (statusResult.json && statusResult.json.success === true) {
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
      if (!statusResult.json) {
        stopWithFailure('签到状态接口返回了非 JSON 内容（HTTP ' + statusResult.status + '），可能触发了站点验证。');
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
      auth.cookie = override.cookie;
      auth.accessToken = '';
      auth.accessExpiresAt = 0;
      auth.sessionId = '';
    }

    if (!auth.accessToken && !auth.cookie && !auth.sessionId) {
      log('尚未抓到登录凭据');
      notify(
        'AnyRouter 尚未抓到登录凭据',
        '请先在浏览器打开 https://anyrouter.top/profile 并登录或刷新页面，Surge 会自动保存凭据。'
      );
      finish();
      return;
    }

    var proceedWithToken = function (token) {
      if (!token) {
        needLogin('没有可用的访问令牌');
        return;
      }
      runCheckinWithToken(token, !manualToken && Boolean(auth.cookie));
    };

    if (manualToken) {
      proceedWithToken(manualToken);
      return;
    }

    if (!auth.cookie) {
      if (isStoredTokenUsable()) {
        proceedWithToken(auth.accessToken);
      } else if (auth.accessToken) {
        needLogin('访问令牌已过期且没有保存的登录 Cookie');
      } else {
        needLogin('没有保存的登录 Cookie');
      }
      return;
    }

    if (!hasCookie(auth.cookie, SESSION_COOKIE) && !auth.sessionId) {
      needLogin('保存的 Cookie 中没有登录会话标记（new_api_has_session）');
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
