'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const captureSource = fs.readFileSync(path.join(root, 'anyrouter_capture_surge.js'), 'utf8');
const checkinSource = fs.readFileSync(path.join(root, 'anyrouter_checkin_surge.js'), 'utf8');

const FIXED_NOW = Date.parse('2026-12-19T04:00:00Z');
class FixedDate extends Date {
  constructor(...args) {
    super(...(args.length ? args : [FIXED_NOW]));
  }
  static now() {
    return FIXED_NOW;
  }
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function makeStore(initial) {
  const map = new Map();
  if (initial) {
    for (const [key, value] of Object.entries(initial)) {
      map.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
  }
  return {
    map,
    api: {
      read(key) { return map.has(key) ? map.get(key) : null; },
      write(value, key) { map.set(key, String(value)); return true; }
    }
  };
}

function runScript(source, options = {}) {
  return new Promise((resolve, reject) => {
    const logs = [];
    const notifications = [];
    const requests = [];
    const timers = [];
    const queue = Array.isArray(options.responses) ? options.responses.slice() : [];
    const store = options.store || makeStore();
    let doneCalls = 0;
    let doneValue;
    let finished = false;

    const context = {
      Date: FixedDate,
      console: { log: (...args) => logs.push(args.join(' ')) },
      $persistentStore: {
        read: key => store.api.read(key),
        write: (value, key) => {
          if (options.writeFails) return false;
          return store.api.write(value, key);
        }
      },
      $notification: {
        post: (...args) => notifications.push(args)
      },
      $httpClient: {
        get(request, callback) {
          requests.push({ method: 'GET', request: clone(request) });
          const next = queue.shift();
          if (!next) return callback('unexpected GET', null, null);
          queueMicrotask(() => callback(next.error || null, next.response || { status: next.status || 200, headers: next.responseHeaders || {} }, next.body));
        },
        post(request, callback) {
          requests.push({ method: 'POST', request: clone(request) });
          const next = queue.shift();
          if (!next) return callback('unexpected POST', null, null);
          queueMicrotask(() => callback(next.error || null, next.response || { status: next.status || 200, headers: next.responseHeaders || {} }, next.body));
        }
      },
      $done(value) {
        doneCalls += 1;
        doneValue = value && typeof value === 'object' ? clone(value) : value;
        finishSoon();
      },
      setTimeout(fn, delay) {
        timers.push(delay);
        queueMicrotask(fn);
        return timers.length;
      },
      encodeURIComponent
    };

    if (options.argument !== undefined) context.$argument = options.argument;
    if (options.request !== undefined) context.$request = clone(options.request);
    if (options.response !== undefined) context.$response = clone(options.response);

    function finishSoon() {
      if (finished) return;
      finished = true;
      queueMicrotask(() => {
        resolve({
          logs,
          notifications,
          requests,
          timers,
          doneCalls,
          doneValue,
          store: new Map(store.map),
          stored: store.map.has(options.storeKey || 'anyrouter_auth_v1')
            ? JSON.parse(store.map.get(options.storeKey || 'anyrouter_auth_v1'))
            : null
        });
      });
    }

    process.nextTick(() => {
      try {
        vm.runInNewContext(source, context, { filename: options.filename || 'surge-script.js' });
      } catch (error) {
        reject(error);
        return;
      }
      if (doneCalls > 0) finishSoon();
    });

    // Safety timeout for scripts that accidentally forget $done().
    setTimeout(() => {
      if (!finished) reject(new Error('script did not call $done in time'));
    }, 500).unref();
  });
}

function assertNoSecrets(result, secrets) {
  const exposed = JSON.stringify({ logs: result.logs, notifications: result.notifications });
  for (const secret of secrets) {
    assert.equal(exposed.includes(secret), false, `leaked secret: ${secret}`);
  }
}

function authBundle(token, sid, expires = Math.floor(FIXED_NOW / 1000) + 900) {
  return {
    success: true,
    data: {
      access_token: token,
      token_type: 'Bearer',
      access_expires_at: expires,
      user: { id: 101, username: 'tester', role: 1 },
      session: { sid, current: true, expires_at: expires + 3600 }
    }
  };
}

function checkinStatus(checkedInToday, enabled = true) {
  return {
    success: true,
    data: {
      enabled,
      stats: {
        checked_in_today: checkedInToday,
        records: checkedInToday ? [{ checkin_date: '2026-12-19', quota_awarded: 12500000 }] : []
      }
    }
  };
}

async function testCaptureRequest() {
  const result = await runScript(captureSource, {
    request: {
      url: 'https://anyrouter.top/api/user/self',
      headers: {
        authorization: 'Bearer TOKEN_REQUEST_SECRET',
        Cookie: 'acw_tc=WAF_SECRET; new_api_has_session=SESSION_COOKIE_SECRET',
        'X-Auth-Session': 'SID_REQUEST_SECRET',
        'User-Agent': 'Browser UA Test',
        'New-Api-User': '101'
      }
    }
  });
  assert.equal(result.doneCalls, 1);
  assert.deepEqual(result.doneValue, {});
  assert.equal(result.stored.accessToken, 'TOKEN_REQUEST_SECRET');
  assert.equal(result.stored.sessionId, 'SID_REQUEST_SECRET');
  assert.equal(result.stored.cookie, 'acw_tc=WAF_SECRET; new_api_has_session=SESSION_COOKIE_SECRET');
  assert.equal(result.stored.userId, 101);
  assert.equal(result.stored.userAgent, 'Browser UA Test');
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0][0], 'AnyRouter 登录 Cookie 已抓取');
  assertNoSecrets(result, ['TOKEN_REQUEST_SECRET', 'SESSION_COOKIE_SECRET', 'SID_REQUEST_SECRET', 'WAF_SECRET']);
}

async function testCaptureArrayFormHeaders() {
  const result = await runScript(captureSource, {
    request: {
      url: 'https://anyrouter.top/api/user/self',
      headers: [
        { field: 'authorization', value: 'Bearer ARRAY_TOKEN_SECRET' },
        { field: 'cookie', value: 'acw_tc=ARRAY_WAF_SECRET; new_api_has_session=ARRAY_COOKIE_SECRET' },
        { field: 'x-auth-session', value: 'ARRAY_SID_SECRET' },
        { field: 'user-agent', value: 'Array Header Browser' },
        { field: 'new-api-user', value: '101' }
      ]
    }
  });
  assert.equal(result.stored.accessToken, 'ARRAY_TOKEN_SECRET');
  assert.equal(result.stored.sessionId, 'ARRAY_SID_SECRET');
  assert.equal(result.stored.cookie, 'acw_tc=ARRAY_WAF_SECRET; new_api_has_session=ARRAY_COOKIE_SECRET');
  assert.equal(result.notifications[0][0], 'AnyRouter 登录 Cookie 已抓取');
  assertNoSecrets(result, ['ARRAY_TOKEN_SECRET', 'ARRAY_COOKIE_SECRET', 'ARRAY_SID_SECRET', 'ARRAY_WAF_SECRET']);
}

async function testCaptureIgnoresUnauthenticatedWafCookie() {
  const result = await runScript(captureSource, {
    request: {
      url: 'https://anyrouter.top/api/status',
      headers: { Cookie: 'acw_tc=WAF_ONLY_SECRET' }
    }
  });
  assert.equal(result.stored, null);
  assert.equal(result.notifications.length, 0);
  assert.equal(result.doneCalls, 1);
}

async function testCaptureRefreshSuccess() {
  const old = {
    accessToken: 'OLD_TOKEN_SECRET',
    sessionId: 'OLD_SID_SECRET',
    cookie: 'acw_tc=old-waf; new_api_has_session=old-session',
    updatedAt: FIXED_NOW - 10000
  };
  const store = makeStore({ anyrouter_auth_v1: old });
  const result = await runScript(captureSource, {
    store,
    request: {
      url: 'https://anyrouter.top/api/user/auth/refresh',
      headers: {
        Cookie: 'acw_tc=request-waf; new_api_has_session=request-session',
        'X-Auth-Session': 'OLD_SID_SECRET',
        'User-Agent': 'Browser UA Refresh'
      }
    },
    response: {
      status: 200,
      headers: {
        'Set-Cookie': [
          'new_api_has_session=ROTATED_SESSION_SECRET; Path=/; HttpOnly; Secure; SameSite=Lax',
          'acw_tc=ROTATED_WAF_SECRET; Path=/; Expires=Wed, 21 Oct 2037 07:28:00 GMT'
        ]
      },
      body: JSON.stringify(authBundle('NEW_TOKEN_SECRET', 'NEW_SID_SECRET'))
    }
  });
  assert.equal(result.stored.accessToken, 'NEW_TOKEN_SECRET');
  assert.equal(result.stored.sessionId, 'NEW_SID_SECRET');
  assert.equal(result.stored.userId, 101);
  assert.equal(result.stored.username, 'tester');
  assert.equal(result.stored.userAgent, 'Browser UA Refresh');
  assert.match(result.stored.cookie, /new_api_has_session=ROTATED_SESSION_SECRET/);
  assert.match(result.stored.cookie, /acw_tc=ROTATED_WAF_SECRET/);
  assert.equal(result.stored.accessExpiresAt, Math.floor(FIXED_NOW / 1000) + 900);
  assert.equal(result.doneCalls, 1);
  assertNoSecrets(result, ['OLD_TOKEN_SECRET', 'NEW_TOKEN_SECRET', 'ROTATED_SESSION_SECRET', 'NEW_SID_SECRET', 'ROTATED_WAF_SECRET']);
}

async function testCaptureFailureDoesNotOverwrite() {
  const old = {
    accessToken: 'KEEP_TOKEN_SECRET',
    sessionId: 'KEEP_SID_SECRET',
    cookie: 'acw_tc=keep-waf; new_api_has_session=KEEP_COOKIE_SECRET',
    updatedAt: FIXED_NOW - 10000
  };
  const store = makeStore({ anyrouter_auth_v1: old });
  const result = await runScript(captureSource, {
    store,
    request: {
      url: 'https://anyrouter.top/api/user/auth/refresh',
      headers: { Cookie: old.cookie }
    },
    response: {
      status: 401,
      headers: { 'Set-Cookie': 'new_api_has_session=; Path=/; Max-Age=0' },
      body: JSON.stringify({ success: false, code: 'AUTH_SESSION_EXPIRED', message: 'expired' })
    }
  });
  assert.deepEqual(result.stored, old);
  assert.equal(result.doneCalls, 1);
  assertNoSecrets(result, ['KEEP_TOKEN_SECRET', 'KEEP_COOKIE_SECRET', 'KEEP_SID_SECRET']);
}

async function testCaptureNonJsonDoesNotOverwrite() {
  const old = { accessToken: 'KEEP2_TOKEN_SECRET', cookie: 'new_api_has_session=KEEP2_COOKIE_SECRET' };
  const store = makeStore({ anyrouter_auth_v1: old });
  const result = await runScript(captureSource, {
    store,
    request: { url: 'https://anyrouter.top/api/user/auth/refresh', headers: { Cookie: old.cookie } },
    response: { status: 200, headers: {}, body: '<html>challenge</html>' }
  });
  assert.deepEqual(result.stored, old);
  assertNoSecrets(result, ['KEEP2_TOKEN_SECRET', 'KEEP2_COOKIE_SECRET']);
}

async function testCheckinMissingCredentials() {
  const result = await runScript(checkinSource, { expectAsync: true });
  assert.equal(result.doneCalls, 1);
  assert.equal(result.requests.length, 0);
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0][0], 'AnyRouter 尚未抓到登录凭据');
}

async function testCheckinSuccessFlow() {
  const oldCookie = 'acw_tc=waf-secret; new_api_has_session=cookie-secret';
  const store = makeStore({
    anyrouter_auth_v1: {
      accessToken: 'OLD_TOKEN_DO_NOT_LEAK',
      accessExpiresAt: Math.floor(FIXED_NOW / 1000) - 10,
      sessionId: 'OLD_SID_DO_NOT_LEAK',
      cookie: oldCookie,
      userAgent: 'Captured Browser UA'
    }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      {
        status: 200,
        responseHeaders: { 'set-cookie': ['new_api_has_session=NEW_COOKIE_DO_NOT_LEAK; Path=/; HttpOnly'] },
        body: authBundle('NEW_TOKEN_DO_NOT_LEAK', 'NEW_SID_DO_NOT_LEAK')
      },
      { body: checkinStatus(false) },
      { body: { success: true, message: '签到成功', data: { quota_awarded: 12500000 } } }
    ]
  });
  assert.equal(result.doneCalls, 1);
  assert.equal(result.requests.length, 3);
  assert.equal(result.requests[0].method, 'POST');
  assert.equal(result.requests[0].request.url, 'https://anyrouter.top/api/user/auth/refresh');
  assert.equal(result.requests[0].request.headers.Cookie, oldCookie);
  assert.equal(result.requests[0].request.headers['X-Auth-Session'], 'OLD_SID_DO_NOT_LEAK');
  assert.equal(result.requests[0].request.headers.Authorization, undefined);
  assert.equal(result.requests[0].request.headers['User-Agent'], 'Captured Browser UA');

  assert.equal(result.requests[1].method, 'GET');
  assert.equal(result.requests[1].request.url, 'https://anyrouter.top/api/user/checkin?month=2026-12');
  assert.equal(result.requests[1].request.headers.Authorization, 'Bearer NEW_TOKEN_DO_NOT_LEAK');
  assert.match(result.requests[1].request.headers.Cookie, /new_api_has_session=NEW_COOKIE_DO_NOT_LEAK/);

  assert.equal(result.requests[2].method, 'POST');
  assert.equal(result.requests[2].request.url, 'https://anyrouter.top/api/user/checkin');
  assert.equal(result.requests[2].request.headers.Authorization, 'Bearer NEW_TOKEN_DO_NOT_LEAK');

  assert.equal(result.stored.accessToken, 'NEW_TOKEN_DO_NOT_LEAK');
  assert.equal(result.stored.sessionId, 'NEW_SID_DO_NOT_LEAK');
  assert.match(result.stored.cookie, /new_api_has_session=NEW_COOKIE_DO_NOT_LEAK/);
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 签到成功');
  assert.equal(result.notifications.at(-1)[2], '签到成功');
  assertNoSecrets(result, [
    'OLD_TOKEN_DO_NOT_LEAK', 'NEW_TOKEN_DO_NOT_LEAK', 'OLD_SID_DO_NOT_LEAK',
    'NEW_SID_DO_NOT_LEAK', 'NEW_COOKIE_DO_NOT_LEAK', 'cookie-secret', 'waf-secret'
  ]);
}

async function testCheckinAlreadyCheckedDoesNotPost() {
  const store = makeStore({
    anyrouter_auth_v1: { cookie: 'new_api_has_session=COOKIE_ALREADY_SECRET', sessionId: 'sid' }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { body: authBundle('TOKEN_ALREADY_SECRET', 'sid') },
      { body: checkinStatus(true) }
    ]
  });
  assert.equal(result.requests.length, 2);
  assert.equal(result.requests.some(request => request.method === 'POST' && /\/api\/user\/checkin$/.test(request.request.url)), false);
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 今日已签到');
  assert.equal(result.doneCalls, 1);
  assertNoSecrets(result, ['COOKIE_ALREADY_SECRET', 'TOKEN_ALREADY_SECRET']);
}

async function testCheckinRaceAndSessionMismatchRetry() {
  const store = makeStore({
    anyrouter_auth_v1: { cookie: 'new_api_has_session=RACE_COOKIE_SECRET', sessionId: 'RACE_SID_SECRET' }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { status: 409, body: { success: false, code: 'AUTH_REFRESH_RACE', message: 'busy' } },
      { status: 409, body: { success: false, code: 'AUTH_SESSION_MISMATCH', message: 'mismatch' } },
      { body: authBundle('RACE_TOKEN_SECRET', 'RACE_NEW_SID') },
      { body: checkinStatus(true) }
    ]
  });
  assert.deepEqual(result.timers, [80]);
  assert.equal(result.requests[0].request.headers['X-Auth-Session'], 'RACE_SID_SECRET');
  assert.equal(result.requests[1].request.headers['X-Auth-Session'], 'RACE_SID_SECRET');
  assert.equal(result.requests[2].request.headers['X-Auth-Session'], undefined);
  assert.equal(result.requests[3].request.url, 'https://anyrouter.top/api/user/checkin?month=2026-12');
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 今日已签到');
  assert.equal(result.doneCalls, 1);
  assertNoSecrets(result, ['RACE_COOKIE_SECRET', 'RACE_SID_SECRET', 'RACE_TOKEN_SECRET']);
}

async function testCheckinRefresh401NeedsLogin() {
  const store = makeStore({
    anyrouter_auth_v1: { cookie: 'new_api_has_session=EXPIRED_COOKIE_SECRET', sessionId: 'expired-sid' }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { status: 401, body: { success: false, code: 'AUTH_SESSION_EXPIRED', message: 'expired' } },
      { status: 401, body: { success: false, code: 'AUTH_SESSION_EXPIRED', message: 'expired' } }
    ]
  });
  assert.equal(result.requests.length, 2);
  assert.equal(result.requests[0].request.headers['X-Auth-Session'], 'expired-sid');
  assert.equal(result.requests[1].request.headers['X-Auth-Session'], undefined);
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 需要重新登录');
  assert.equal(result.doneCalls, 1);
  assertNoSecrets(result, ['EXPIRED_COOKIE_SECRET']);
}

async function testCheckinRefresh401RetriesWithoutSessionHeader() {
  const store = makeStore({
    anyrouter_auth_v1: { cookie: 'new_api_has_session=RETRY_COOKIE_SECRET', sessionId: 'stale-sid' }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { status: 401, body: { success: false, code: 'AUTH_SESSION_EXPIRED', message: 'expired' } },
      { body: authBundle('RETRY_TOKEN_SECRET', 'RETRY_NEW_SID') },
      { body: checkinStatus(true) }
    ]
  });
  assert.equal(result.requests.length, 3);
  assert.equal(result.requests[0].request.headers['X-Auth-Session'], 'stale-sid');
  assert.equal(result.requests[1].request.headers['X-Auth-Session'], undefined);
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 今日已签到');
  assert.equal(result.doneCalls, 1);
  assertNoSecrets(result, ['RETRY_COOKIE_SECRET', 'RETRY_TOKEN_SECRET', 'RETRY_NEW_SID']);
}

async function testCheckinTransientRefreshFallsBackToValidToken() {
  const store = makeStore({
    anyrouter_auth_v1: {
      accessToken: 'CACHED_TOKEN_SECRET',
      accessExpiresAt: Math.floor(FIXED_NOW / 1000) + 600,
      cookie: 'new_api_has_session=FALLBACK_COOKIE_SECRET'
    }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { status: 503, body: 'unavailable' },
      { body: checkinStatus(false) },
      { body: { success: true, message: '签到成功', data: {} } }
    ]
  });
  assert.equal(result.requests.length, 3);
  assert.equal(result.requests[1].request.headers.Authorization, 'Bearer CACHED_TOKEN_SECRET');
  assert.equal(result.requests[2].request.headers.Authorization, 'Bearer CACHED_TOKEN_SECRET');
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 签到成功');
  assertNoSecrets(result, ['CACHED_TOKEN_SECRET', 'FALLBACK_COOKIE_SECRET']);
}

async function testCheckinStatus404FallsBackToLegacyPath() {
  const store = makeStore({
    anyrouter_auth_v1: { cookie: 'new_api_has_session=LEGACY_COOKIE_SECRET', sessionId: 'legacy-sid' }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { body: authBundle('LEGACY_TOKEN_SECRET', 'legacy-new-sid') },
      { status: 404, body: { success: false, message: 'not found' } },
      { status: 404, body: { success: false, message: 'not found' } },
      { body: { success: true, message: '签到成功', data: {} } }
    ]
  });
  assert.equal(result.requests[2].request.url, 'https://anyrouter.top/api/user/checkin');
  assert.equal(result.requests[3].request.url, 'https://anyrouter.top/api/user/sign_in');
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 签到成功');
  assertNoSecrets(result, ['LEGACY_TOKEN_SECRET', 'LEGACY_COOKIE_SECRET']);
}

async function testCheckinTurnstile() {
  const store = makeStore({
    anyrouter_auth_v1: { cookie: 'new_api_has_session=TURNSTILE_COOKIE_SECRET', sessionId: 'turnstile-sid' }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { body: authBundle('TURNSTILE_TOKEN_SECRET', 'turnstile-new-sid') },
      { body: checkinStatus(false) },
      { body: { success: false, message: 'Turnstile verification failed' } }
    ]
  });
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 需要手动验证');
  assert.equal(result.doneCalls, 1);
  assertNoSecrets(result, ['TURNSTILE_TOKEN_SECRET', 'TURNSTILE_COOKIE_SECRET']);
}

async function testCheckinManualTokenOverrideSkipsRefresh() {
  const result = await runScript(checkinSource, {
    expectAsync: true,
    argument: 'token=MANUAL_TOKEN_SECRET',
    responses: [
      { body: checkinStatus(false) },
      { body: { success: true, message: '签到成功', data: {} } }
    ]
  });
  assert.equal(result.requests.length, 2);
  assert.equal(result.requests[0].request.headers.Authorization, 'Bearer MANUAL_TOKEN_SECRET');
  assert.equal(result.requests[0].request.headers.Cookie, undefined);
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 签到成功');
  assertNoSecrets(result, ['MANUAL_TOKEN_SECRET']);
}

async function testCheckinFalseWithAlreadyMessage() {
  const store = makeStore({
    anyrouter_auth_v1: { cookie: 'new_api_has_session=ALREADY_MSG_COOKIE_SECRET', sessionId: 'already-msg-sid' }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { body: authBundle('ALREADY_MSG_TOKEN_SECRET', 'already-msg-new-sid') },
      { body: checkinStatus(false) },
      { body: { success: false, message: '今日已签到，请勿重复签到' } }
    ]
  });
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 今日已签到');
  assert.equal(result.doneCalls, 1);
  assertNoSecrets(result, ['ALREADY_MSG_TOKEN_SECRET', 'ALREADY_MSG_COOKIE_SECRET']);
}

async function testCheckinRateLimit() {
  const store = makeStore({
    anyrouter_auth_v1: { cookie: 'new_api_has_session=RATE_COOKIE_SECRET', sessionId: 'rate-sid' }
  });
  const result = await runScript(checkinSource, {
    expectAsync: true,
    store,
    responses: [
      { body: authBundle('RATE_TOKEN_SECRET', 'rate-new-sid') },
      { body: checkinStatus(false) },
      { status: 429, body: { success: false, message: 'slow down' } }
    ]
  });
  assert.equal(result.notifications.at(-1)[0], 'AnyRouter 自动签到失败');
  assert.match(result.notifications.at(-1)[2], /429/);
  assertNoSecrets(result, ['RATE_TOKEN_SECRET', 'RATE_COOKIE_SECRET']);
}

(async () => {
  const tests = [
    testCaptureRequest,
    testCaptureArrayFormHeaders,
    testCaptureIgnoresUnauthenticatedWafCookie,
    testCaptureRefreshSuccess,
    testCaptureFailureDoesNotOverwrite,
    testCaptureNonJsonDoesNotOverwrite,
    testCheckinMissingCredentials,
    testCheckinSuccessFlow,
    testCheckinAlreadyCheckedDoesNotPost,
    testCheckinRaceAndSessionMismatchRetry,
    testCheckinRefresh401NeedsLogin,
    testCheckinRefresh401RetriesWithoutSessionHeader,
    testCheckinTransientRefreshFallsBackToValidToken,
    testCheckinStatus404FallsBackToLegacyPath,
    testCheckinTurnstile,
    testCheckinManualTokenOverrideSkipsRefresh,
    testCheckinFalseWithAlreadyMessage,
    testCheckinRateLimit
  ];
  for (const test of tests) {
    await test();
    console.log(`ok - ${test.name}`);
  }
  console.log(`\n${tests.length} tests passed`);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
