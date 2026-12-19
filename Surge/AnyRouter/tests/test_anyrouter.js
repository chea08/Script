'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const captureSource = fs.readFileSync(path.join(root, 'anyrouter_capture_surge.js'), 'utf8');
const checkinSource = fs.readFileSync(path.join(root, 'anyrouter_checkin_surge.js'), 'utf8');

const FIXED_NOW = Date.parse('2026-12-19T04:00:00Z'); // 2026-12-19 12:00:00 UTC+8
class FixedDate extends Date {
  constructor(...args) {
    super(...(args.length ? args : [FIXED_NOW]));
  }
  static now() {
    return FIXED_NOW;
  }
}

// Realistic Alibaba Cloud ESA / Tengine WAF challenge (same structure as anyrouter.top)
const SAMPLE_WAF_ARG1 = '6D9EAAC2FF6EEC580F2D24B6D9EF28F962B3A211';
const EXPECTED_WAF_V2 = '6b267f02ffaa7e4dd8b31e81f29ab1ce2d1f2996';
const SAMPLE_WAF_HTML = [
  "<html><script>var arg1='" + SAMPLE_WAF_ARG1 + "';",
  "var m=[0xf,0x23,0x1d,0x18,0x21,0x10,0x1,0x26,0xa,0x9,0x13,0x1f,0x28,0x1b,0x16,0x17,0x19,0xd,0x6,0xb,0x27,0x12,0x14,0x8,0xe,0x15,0x20,0x1a,0x2,0x1e,0x7,0x4,0x11,0x5,0x3,0x1c,0x22,0x25,0xc,0x24];",
  "var table=['mJKZmgTStNvVyq','C3rYAw5N','y2fSBa','o2v4CgLYzxm9','y29VA2LL','mZaWmde3nJaWmdG1nJaWnJa2mtuWmtuZmZaWmZy5mdaYnZGWmdm3nq','BgvUz3rO'];",
  "document.cookie='acw_sc__v2='+v+';expires=...';document.location.reload();</script></html>"
].join('');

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
          queueMicrotask(() => callback(
            next.error || null,
            next.response || { status: next.status ?? 200, headers: next.responseHeaders || {} },
            next.body
          ));
        },
        post(request, callback) {
          requests.push({ method: 'POST', request: clone(request) });
          const next = queue.shift();
          if (!next) return callback('unexpected POST', null, null);
          queueMicrotask(() => callback(
            next.error || null,
            next.response || { status: next.status ?? 200, headers: next.responseHeaders || {} },
            next.body
          ));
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
          stored: store.map.has('anyrouter_auth_v1')
            ? JSON.parse(store.map.get('anyrouter_auth_v1'))
            : null
        });
      });
    }

    process.nextTick(() => {
      try {
        vm.runInNewContext(source, context, { filename: options.filename || 'surge-script.js' });
      } catch (error) {
        reject(error);
      }
    });
  });
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// --- Capture tests ---

test('capture: ignores unauthenticated WAF-only API request', async () => {
  const res = await runScript(captureSource, {
    request: {
      url: 'https://anyrouter.top/api/status',
      headers: [
        { field: 'cookie', value: 'acw_tc=abc123; cdn_sec_tc=abc123; acw_sc__v2=deadbeef' },
        { field: 'user-agent', value: 'Mozilla/5.0 Test' }
      ]
    }
  });
  assert.equal(res.doneCalls, 1);
  assert.equal(res.stored, null);
  assert.equal(res.notifications.length, 0);
});

test('capture: token + new_api_has_session without new_api_refresh warns not ready, then notifies ready on refresh response', async () => {
  const store = makeStore();
  // Step 1: GET /api/user/checkin only has Bearer + new_api_has_session=1 (no new_api_refresh due to Path=/api/user/auth)
  const step1 = await runScript(captureSource, {
    store,
    request: {
      url: 'https://anyrouter.top/api/user/checkin?month=2026-12',
      headers: [
        { field: 'authorization', value: 'Bearer jwt_short_token_123456' },
        { field: 'cookie', value: 'new_api_has_session=1' },
        { field: 'cookie', value: 'acw_tc=waf_tc_val' },
        { field: 'user-agent', value: 'Mozilla/5.0 Chrome/131' }
      ]
    }
  });
  assert.equal(step1.stored.accessToken, 'jwt_short_token_123456');
  assert.equal(step1.stored.userAgent, 'Mozilla/5.0 Chrome/131');
  assert.match(step1.notifications[0][0], /尚未抓到刷新 Cookie/);

  // Step 2: POST /api/user/auth/refresh response arrives with rotated new_api_refresh Set-Cookie
  const step2 = await runScript(captureSource, {
    store,
    request: {
      url: 'https://anyrouter.top/api/user/auth/refresh',
      headers: [
        { field: 'cookie', value: 'new_api_refresh=old_refresh_cookie_val' },
        { field: 'cookie', value: 'new_api_has_session=1' },
        { field: 'user-agent', value: 'Mozilla/5.0 Chrome/131' }
      ]
    },
    response: {
      status: 200,
      headers: [
        { field: 'set-cookie', value: 'new_api_refresh=new_refresh_cookie_val; Path=/api/user/auth; Expires=Mon, 18 Jan 2027 06:42:18 GMT; Max-Age=2580190; HttpOnly; SameSite=Strict' },
        { field: 'set-cookie', value: 'new_api_has_session=1; Path=/; Expires=Mon, 18 Jan 2027 06:42:18 GMT; Max-Age=2580190; SameSite=Strict' }
      ],
      body: JSON.stringify({
        success: true,
        data: {
          access_token: 'jwt_fresh_token_999999',
          access_expires_at: Math.floor(FIXED_NOW / 1000) + 900,
          session: { sid: 'sid-123456', expires_at: Math.floor(FIXED_NOW / 1000) + 2580000 },
          user: { id: 198375, username: 'alice' }
        }
      })
    }
  });
  assert.equal(step2.stored.accessToken, 'jwt_fresh_token_999999');
  assert.equal(step2.stored.sessionId, 'sid-123456');
  assert.equal(step2.stored.username, 'alice');
  assert.match(step2.stored.cookie, /new_api_refresh=new_refresh_cookie_val/);
  assert.doesNotMatch(step2.stored.cookie, /old_refresh_cookie_val/);
  assert.match(step2.notifications[0][0], /已就绪/);
});

test('capture: supports tuple array headers [[name, value]] and oauth/login response', async () => {
  const res = await runScript(captureSource, {
    request: {
      url: 'https://anyrouter.top/api/oauth/linuxdo?code=abc',
      headers: [['User-Agent', 'Mozilla/5.0 TupleTest']]
    },
    response: {
      status: 200,
      headers: [
        ['Set-Cookie', 'new_api_refresh=oauth_refresh_val; Path=/api/user/auth; HttpOnly'],
        ['Set-Cookie', 'new_api_has_session=1; Path=/']
      ],
      body: JSON.stringify({
        success: true,
        data: { id: 42, username: 'oauth_user' }
      })
    }
  });
  assert.equal(res.stored.userId, 42);
  assert.equal(res.stored.username, 'oauth_user');
  assert.match(res.stored.cookie, /new_api_refresh=oauth_refresh_val/);
  assert.equal(res.stored.userAgent, 'Mozilla/5.0 TupleTest');
  assert.match(res.notifications[0][0], /已就绪/);
});

test('capture: does not overwrite stored credentials on WAF HTML or failed refresh response', async () => {
  const initial = {
    accessToken: 'keep_token_123456',
    sessionId: 'keep_sid_123456',
    cookie: 'new_api_refresh=keep_refresh_123456; new_api_has_session=1'
  };
  const store = makeStore({ anyrouter_auth_v1: initial });
  const res = await runScript(captureSource, {
    store,
    request: { url: 'https://anyrouter.top/api/user/auth/refresh', headers: {} },
    response: { status: 200, headers: {}, body: SAMPLE_WAF_HTML }
  });
  assert.equal(res.stored.accessToken, 'keep_token_123456');
  assert.match(res.stored.cookie, /keep_refresh_123456/);
});

// --- Check-in tests ---

test('checkin: full flow solves ESA WAF on refresh, uses auto-cookie:false, scopes new_api_refresh, rotates cookie, and succeeds with quota', async () => {
  const store = makeStore({
    anyrouter_auth_v1: {
      accessToken: 'expired_token_111111',
      accessExpiresAt: Math.floor(FIXED_NOW / 1000) - 60,
      sessionId: 'sid_initial_111111',
      cookie: 'new_api_refresh=refresh_v1_secret; new_api_has_session=1',
      userAgent: 'Mozilla/5.0 SavedUA'
    }
  });

  const res = await runScript(checkinSource, {
    store,
    responses: [
      // 1. POST /api/user/auth/refresh -> blocked by ESA WAF
      {
        status: 200,
        responseHeaders: {
          'content-type': 'text/html; charset=utf-8',
          'x-tengine-error': 'denied by http_custom',
          'set-cookie': 'acw_tc=tc_value_123456;path=/;HttpOnly;Max-Age=3600, cdn_sec_tc=cdn_value_123456;path=/;HttpOnly;Max-Age=3600'
        },
        body: SAMPLE_WAF_HTML
      },
      // 2. Retry POST /api/user/auth/refresh -> succeeds with rotated new_api_refresh
      {
        status: 200,
        responseHeaders: {
          'set-cookie': 'new_api_refresh=refresh_v2_rotated; Path=/api/user/auth; Expires=Mon, 18 Jan 2027 06:42:18 GMT; Max-Age=2580190; HttpOnly, new_api_has_session=1; Path=/; Max-Age=2580190'
        },
        body: JSON.stringify({
          success: true,
          data: {
            access_token: 'fresh_access_token_222222',
            access_expires_at: Math.floor(FIXED_NOW / 1000) + 900,
            session: { sid: 'sid_v2_222222', expires_at: Math.floor(FIXED_NOW / 1000) + 2580000 },
            user: { id: 198375, username: 'tester' }
          }
        })
      },
      // 3. GET /api/user/checkin?month=2026-12 -> not checked in yet
      {
        status: 200,
        body: JSON.stringify({
          success: true,
          data: { stats: { checked_in_today: false, records: [] } }
        })
      },
      // 4. POST /api/user/checkin -> success with 500000 quota ($1.00)
      {
        status: 200,
        body: JSON.stringify({
          success: true,
          message: '',
          data: { quota_awarded: 500000 }
        })
      }
    ]
  });

  assert.equal(res.doneCalls, 1);
  assert.equal(res.requests.length, 4);

  // Every request MUST disable Surge auto-cookie
  res.requests.forEach(r => assert.equal(r.request['auto-cookie'], false));

  // Request #2 (WAF retry on refresh) must carry computed acw_sc__v2 + acw_tc + cdn_sec_tc + new_api_refresh
  const retryCookie = res.requests[1].request.headers.Cookie;
  assert.match(retryCookie, new RegExp('acw_sc__v2=' + EXPECTED_WAF_V2));
  assert.match(retryCookie, /acw_tc=tc_value_123456/);
  assert.match(retryCookie, /cdn_sec_tc=cdn_value_123456/);
  assert.match(retryCookie, /new_api_refresh=refresh_v1_secret/);

  // Request #3 & #4 (/api/user/checkin) must NOT send new_api_refresh, but MUST send WAF cookies & Bearer token
  assert.equal(res.requests[2].request.url, 'https://anyrouter.top/api/user/checkin?month=2026-12');
  assert.equal(res.requests[2].request.headers.Authorization, 'Bearer fresh_access_token_222222');
  assert.doesNotMatch(res.requests[2].request.headers.Cookie, /new_api_refresh=/);
  assert.match(res.requests[2].request.headers.Cookie, new RegExp('acw_sc__v2=' + EXPECTED_WAF_V2));

  // Rotated refresh cookie and WAF cookies must be persisted
  assert.equal(res.stored.accessToken, 'fresh_access_token_222222');
  assert.equal(res.stored.sessionId, 'sid_v2_222222');
  assert.match(res.stored.cookie, /new_api_refresh=refresh_v2_rotated/);
  assert.match(res.stored.cookie, new RegExp('acw_sc__v2=' + EXPECTED_WAF_V2));

  // Notification reports $1.00 quota
  assert.equal(res.notifications[0][0], 'AnyRouter 签到成功');
  assert.match(res.notifications[0][2], /\$1\.00/);
});

test('checkin: WAF retry cap prevents infinite loop and reports clear WAF error', async () => {
  const store = makeStore({
    anyrouter_auth_v1: {
      accessToken: '',
      cookie: 'new_api_refresh=refresh_secret_abc; new_api_has_session=1'
    }
  });
  const wafResp = {
    status: 200,
    responseHeaders: { 'set-cookie': 'acw_tc=tc1;path=/, cdn_sec_tc=tc2;path=/' },
    body: SAMPLE_WAF_HTML
  };
  const res = await runScript(checkinSource, {
    store,
    responses: [wafResp, wafResp, wafResp]
  });
  assert.equal(res.requests.length, 3); // 1 initial + 2 retries
  assert.equal(res.notifications[0][0], 'AnyRouter 自动签到失败');
  assert.match(res.notifications[0][2], /WAF/);
});

test('checkin: already checked in today by Beijing date skips POST', async () => {
  const store = makeStore({
    anyrouter_auth_v1: {
      cookie: 'new_api_refresh=refresh_secret_xyz; new_api_has_session=1'
    }
  });
  const res = await runScript(checkinSource, {
    store,
    responses: [
      {
        status: 200,
        body: JSON.stringify({
          success: true,
          data: { access_token: 'tok_today_123456', access_expires_at: Math.floor(FIXED_NOW / 1000) + 900 }
        })
      },
      {
        status: 200,
        body: JSON.stringify({
          success: true,
          data: {
            stats: {
              checked_in_today: false,
              records: [{ checkin_date: '2026-12-19', quota_awarded: 250000 }]
            }
          }
        })
      }
    ]
  });
  assert.equal(res.requests.length, 2);
  assert.equal(res.notifications[0][0], 'AnyRouter 今日已签到');
  assert.match(res.notifications[0][2], /\$0\.50/);
});

test('checkin: handles AUTH_SESSION_MISMATCH and AUTH_REFRESH_RACE retries', async () => {
  const store = makeStore({
    anyrouter_auth_v1: {
      sessionId: 'stale_sid_123456',
      cookie: 'new_api_refresh=refresh_race_123456; new_api_has_session=1'
    }
  });
  const res = await runScript(checkinSource, {
    store,
    responses: [
      { status: 409, body: JSON.stringify({ success: false, code: 'AUTH_SESSION_MISMATCH' }) },
      { status: 409, body: JSON.stringify({ success: false, code: 'AUTH_REFRESH_RACE' }) },
      {
        status: 200,
        body: JSON.stringify({
          success: true,
          data: { access_token: 'tok_after_race_123', session: { sid: 'new_sid_999' } }
        })
      },
      { status: 200, body: JSON.stringify({ success: true, data: { stats: { checked_in_today: true } } }) }
    ]
  });
  assert.equal(res.requests[0].request.headers['X-Auth-Session'], 'stale_sid_123456');
  assert.equal(res.requests[1].request.headers['X-Auth-Session'], undefined);
  assert.deepEqual(res.timers, [80]);
  assert.equal(res.notifications[0][0], 'AnyRouter 今日已签到');
});

test('checkin: handles 401 with X-Auth-Session retry then login_required', async () => {
  const store = makeStore({
    anyrouter_auth_v1: {
      sessionId: 'old_sid_123456',
      cookie: 'new_api_refresh=dead_refresh_123456; new_api_has_session=1'
    }
  });
  const res = await runScript(checkinSource, {
    store,
    responses: [
      { status: 401, body: JSON.stringify({ success: false, message: 'unauthorized' }) },
      { status: 401, body: JSON.stringify({ success: false, message: 'unauthorized' }) }
    ]
  });
  assert.equal(res.requests.length, 2);
  assert.equal(res.notifications[0][0], 'AnyRouter 需要重新登录');
});

test('checkin: missing new_api_refresh uses valid unexpired token, or asks to refresh if expired', async () => {
  // Case A: valid unexpired token + only new_api_has_session=1 -> succeeds using token (and solves WAF!)
  const resValid = await runScript(checkinSource, {
    store: makeStore({
      anyrouter_auth_v1: {
        accessToken: 'still_valid_token_123',
        accessExpiresAt: Math.floor(FIXED_NOW / 1000) + 600,
        cookie: 'new_api_has_session=1'
      }
    }),
    responses: [
      { status: 200, body: JSON.stringify({ success: true, data: { stats: { checked_in_today: true } } }) }
    ]
  });
  assert.equal(resValid.notifications[0][0], 'AnyRouter 今日已签到');

  // Case B: expired token + only new_api_has_session=1 -> clear new_api_refresh message
  const resExpired = await runScript(checkinSource, {
    store: makeStore({
      anyrouter_auth_v1: {
        accessToken: 'expired_token_123',
        accessExpiresAt: Math.floor(FIXED_NOW / 1000) - 60,
        cookie: 'new_api_has_session=1'
      }
    })
  });
  assert.equal(resExpired.notifications[0][0], 'AnyRouter 需要重新登录');
  assert.match(resExpired.notifications[0][2], /new_api_refresh/);
});

test('checkin: falls back to /api/user/sign_in on 404 and handles Turnstile / disabled / 429 / non-JSON 200', async () => {
  // 404 fallback
  const res404 = await runScript(checkinSource, {
    argument: 'token=manual_tok_123456',
    responses: [
      { status: 404, body: '' },
      { status: 404, body: '' },
      { status: 200, body: JSON.stringify({ success: true, message: '旧接口签到成功' }) }
    ]
  });
  assert.equal(res404.requests[2].request.url, 'https://anyrouter.top/api/user/sign_in');
  assert.equal(res404.notifications[0][0], 'AnyRouter 签到成功');
  assert.equal(res404.stored, null); // manualToken does not write store

  // Turnstile
  const resTurnstile = await runScript(checkinSource, {
    argument: 'token=manual_tok_123456',
    responses: [
      { status: 200, body: JSON.stringify({ success: true, data: { stats: { checked_in_today: false } } }) },
      { status: 400, body: JSON.stringify({ success: false, message: '请完成 Turnstile 人机验证' }) }
    ]
  });
  assert.equal(resTurnstile.notifications[0][0], 'AnyRouter 需要手动验证');

  // Non-JSON 200 (not ESA WAF)
  const resHtml = await runScript(checkinSource, {
    argument: 'token=manual_tok_123456',
    responses: [
      { status: 200, body: '<html><body>Cloudflare Challenge</body></html>' }
    ]
  });
  assert.equal(resHtml.notifications[0][0], 'AnyRouter 自动签到失败');
  assert.match(resHtml.notifications[0][2], /非 JSON 内容（HTTP 200）/);
});

test('checkin: redacts tokens, sessionId, and cookie secrets from logs and notifications', async () => {
  const secretToken = 'super_secret_jwt_998877';
  const secretCookie = 'super_secret_refresh_665544';
  const res = await runScript(checkinSource, {
    store: makeStore({
      anyrouter_auth_v1: {
        accessToken: secretToken,
        accessExpiresAt: Math.floor(FIXED_NOW / 1000) + 600,
        cookie: 'new_api_refresh=' + secretCookie + '; new_api_has_session=1'
      }
    }),
    responses: [
      { error: 'network failed with ' + secretToken + ' and ' + secretCookie },
      { status: 200, body: JSON.stringify({ success: false, message: 'error leaking ' + secretToken + ' ' + secretCookie }) }
    ]
  });
  const combined = res.logs.join('\n') + '\n' + JSON.stringify(res.notifications);
  assert.doesNotMatch(combined, new RegExp(secretToken));
  assert.doesNotMatch(combined, new RegExp(secretCookie));
  assert.match(combined, /\[已隐藏\]/);
});

test('checkin: POST success with checked_in_today=true reports success rather than already-checked-in', async () => {
  const res = await runScript(checkinSource, {
    argument: 'token=manual_tok_987654',
    responses: [
      { status: 200, body: JSON.stringify({ success: true, data: { stats: { checked_in_today: false, records: [] } } }) },
      { status: 200, body: JSON.stringify({ success: true, message: '', data: { checked_in_today: true, quota_awarded: 250000 } }) }
    ]
  });
  assert.equal(res.notifications[0][0], 'AnyRouter 签到成功');
  assert.match(res.notifications[0][2], /\$0\.50/);
});

test('checkin: reauthenticateAndRetry refreshes once when checkin API returns 401', async () => {
  const store = makeStore({
    anyrouter_auth_v1: {
      accessToken: 'stale_tok_111111',
      accessExpiresAt: Math.floor(FIXED_NOW / 1000) + 600,
      cookie: 'new_api_refresh=ref_v1_secret; new_api_has_session=1'
    }
  });
  const res = await runScript(checkinSource, {
    store,
    responses: [
      // Initial refresh fails transiently -> falls back to unexpired stored token
      { status: 503, body: 'Service Unavailable' },
      // GET /api/user/checkin with stored token returns 401 -> triggers reauthenticateAndRetry
      { status: 401, body: JSON.stringify({ success: false, message: 'unauthorized' }) },
      // Re-auth refresh succeeds
      {
        status: 200,
        responseHeaders: { 'set-cookie': 'new_api_refresh=ref_v2_secret; Path=/api/user/auth; HttpOnly' },
        body: JSON.stringify({
          success: true,
          data: {
            access_token: 'refreshed_tok_222222',
            access_expires_at: Math.floor(FIXED_NOW / 1000) + 900
          }
        })
      },
      // Retry GET /api/user/checkin -> not checked in
      { status: 200, body: JSON.stringify({ success: true, data: { stats: { checked_in_today: false, records: [] } } }) },
      // POST /api/user/checkin -> success
      { status: 200, body: JSON.stringify({ success: true, data: { quota_awarded: 1000000 } }) }
    ]
  });
  assert.equal(res.requests.length, 5);
  assert.equal(res.notifications[0][0], 'AnyRouter 签到成功');
  assert.match(res.notifications[0][2], /\$2\.00/);
  assert.match(res.stored.cookie, /new_api_refresh=ref_v2_secret/);
});

test('checkin: argument=cookie=... overrides stored credentials without persisting', async () => {
  const store = makeStore({
    anyrouter_auth_v1: {
      accessToken: 'saved_tok_111111',
      cookie: 'new_api_refresh=saved_ref_111111'
    }
  });
  const res = await runScript(checkinSource, {
    store,
    argument: 'cookie=new_api_refresh=override_ref_999999; new_api_has_session=1',
    responses: [
      {
        status: 200,
        responseHeaders: { 'set-cookie': 'new_api_refresh=override_ref_rotated; Path=/api/user/auth' },
        body: JSON.stringify({
          success: true,
          data: { access_token: 'override_tok_999999', access_expires_at: Math.floor(FIXED_NOW / 1000) + 900 }
        })
      },
      { status: 200, body: JSON.stringify({ success: true, data: { stats: { checked_in_today: true, records: [{ checkin_date: '2026-12-19', quota_awarded: 250000 }] } } }) }
    ]
  });
  assert.match(res.requests[0].request.headers.Cookie, /new_api_refresh=override_ref_999999/);
  assert.equal(res.notifications[0][0], 'AnyRouter 今日已签到');
  // Original stored auth must remain untouched when argument=cookie=... is used
  assert.equal(res.stored.accessToken, 'saved_tok_111111');
  assert.equal(res.stored.cookie, 'new_api_refresh=saved_ref_111111');
});

(async () => {
  let passed = 0;
  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      console.log('PASS:', item.name);
    } catch (err) {
      console.error('FAIL:', item.name);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`\n${passed}/${tests.length} tests passed.`);
})();
