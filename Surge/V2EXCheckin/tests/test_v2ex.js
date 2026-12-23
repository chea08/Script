// Run with node tests/test_v2ex.js. No network, real accounts or Surge storage.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const script = fs.readFileSync(__dirname + '/../v2ex_checkin.js', 'utf8');
const today = '2026-12-23';
const daily = '/mission/daily';
const redeem = daily + '/redeem?once=123';
const home = '<header id="site-header"><a href="/member/alice">alice</a><a href="/settings">设置</a></header>';
const claim = `<input type="button" value="领取每日登录奖励" onclick="location.href='/mission/daily/redeem?once=123';">`;
const claimed = '每日登录奖励已领取，已连续登录 <strong>18</strong> 天';
const signin = { status: 302, headers: [{ field: 'Location', value: '/signin?next=%2F' }] };
const row = (date, amount) => '<tr><td>' + date + ' 00:02:30</td><td>每日登录奖励</td><td>' + amount + ' 铜币</td></tr>';

async function run(routes, accounts = [{ cookie: 'A2=fixture' }]) {
    const data = { v2ex_accounts: JSON.stringify({accounts}) };
    const notices = [], requests = [], logs = [];
    let done = 0;
    const context = {
        Date: class extends Date { static now() { return Date.parse('2026-12-22T16:10:00Z'); } },
        console: { log: msg => logs.push(msg) },
        $persistentStore: {
            read: key => data[key] || null,
            write: (value, key) => { data[key] = value; return true; }
        },
        $notification: { post: (title, label, message, options) => notices.push({label, message, options}) },
        $done: () => { done++; },
        $httpClient: { get(options, callback) {
            const {host, pathname, search} = new URL(options.url);
            const path = pathname + search;
            requests.push(path);
            const reply = typeof routes === 'function' ? routes(path, host, options) : routes[path];
            const response = typeof reply === 'string' ? {body: reply} : reply || {status: 404};
            callback(response.error || null, {status: 200, ...response}, response.body || '');
        } }
    };
    await vm.runInNewContext(script, context);
    assert.equal(done, 1);
    assert.doesNotMatch(JSON.stringify([logs, notices]), /A2=|PB3_SESSION=|once=/);
    return { notices, message: notices[0].message, requests, accounts: JSON.parse(data.v2ex_accounts).accounts };
}

test('an HTTP 200 with the same claim button is not a successful redemption', async () => {
    const r = await run({'/': home, [daily]: claim, [redeem]: '领取失败，请稍后重试'});
    assert.doesNotMatch(r.message, /签到成功|今日已签到|已触发/);
    assert.match(r.message, /领取失败|未确认|未领取/);
    assert.equal(r.requests.filter(p => p === redeem).length, 1);
    assert.equal(r.notices[0].options.url, 'https://edge.v2ex.com/mission/daily');
});

test('reward history without a date or from yesterday does not count', async () => {
    const r = await run({'/': home, '/balance': row('2026-12-22', '+13') + row('', '+7')});
    assert.doesNotMatch(r.message, /签到成功|今日已签到|已触发|13 铜币|7 铜币/);
    assert.match(r.message, /未确认/);
});

test('select the current day in UTC+8 and only the amount within its own row', async () => {
    const r = await run({'/': home, '/balance': row('2026-12-22', '+13') + row(today, '+5')});
    assert.match(r.message, /签到成功|今日已签到/);
    assert.match(r.message, /[+]5 铜币/);
    assert.doesNotMatch(r.message, /13 铜币/);
});

test('a post title and the unclaimed button cannot skip the real daily request', async () => {
    let redeemed = false;
    const r = await run(path => {
        if (path === '/') return home + '<a href="/t/123">今日已签到？</a>';
        if (path === daily) return redeemed ? claimed : claim + '<div>领取 10 铜币</div>';
        if (path === redeem) { redeemed = true; return 'OK'; }
        if (path === '/balance') return row(today, '+9');
    });
    assert.deepEqual(r.requests, ['/', daily, redeem, daily, '/balance']);
    assert.match(r.message, /签到成功/);
    assert.match(r.message, /奖励 \+9 铜币/);
    assert.match(r.message, /连续 18 天/);
});

test('already claimed is not submitted again, even if a stale link exists', async () => {
    const r = await run({'/': home, [daily]: claimed + claim, '/balance': row(today, '+8')});
    assert.ok(!r.requests.includes(redeem));
    assert.match(r.message, /今日已签到/);
});

test('a failed exchange is reported even when the homepage was fine', async () => {
    const r = await run({'/': home, [daily]: claim, [redeem]: {status: 503}});
    assert.match(r.message, /503/);
    assert.doesNotMatch(r.message, /签到成功|已触发/);
});

test('use the protected page when the mobile menu does not identify the account', async () => {
    const r = await run({'/': '<header id="site-header"></header>', [daily]: home + claimed, '/balance': row(today, '+8')});
    assert.equal(r.notices[0].label, 'alice');
    assert.match(r.message, /今日已签到/);
});

test('one inaccessible host and one login redirect do not establish expiration', async () => {
    const r = await run((path, host) => host === 'edge.v2ex.com' ? {status: 503} : signin);
    assert.match(r.message, /503/);
    assert.doesNotMatch(r.message, /Cookie 已失效/);
});

test('a login redirect for one account does not stop subsequent accounts', async () => {
    const r = await run((path, host, options) => options.headers.Cookie === 'A2=bad' ? signin :
        ({'/': home, [daily]: claimed, '/balance': row(today, '+8')})[path], [{ cookie: 'A2=bad' }, { cookie: 'A2=ok' }]);
    assert.equal(r.notices.length, 2);
    assert.match(r.notices[0].message, /Cookie 已失效/);
    assert.match(r.notices[1].message, /今日已签到/);
});

test('task confirmation alone is not proof that today’s coins arrived', async () => {
    const r = await run({'/': home, [daily]: claimed, '/balance': row('2026-12-22', '+11')});
    assert.match(r.message, /任务页显示已领取.*入账未确认/);
    assert.doesNotMatch(r.message, /签到成功|今日已签到|11 铜币/);
    assert.equal(r.requests.filter(p => p === daily).length, 1);
});

test('an explicit success response does not override a still-active claim button', async () => {
    const r = await run({'/': home, [daily]: claim, [redeem]: '已成功领取每日登录奖励 10 铜币'});
    assert.match(r.message, /未确认签到.*仍显示未领取/);
    assert.doesNotMatch(r.message, /签到成功|今日已签到|10 铜币/);
});

test('no retry after a timeout, but verify the ledger in case the server processed it', async () => {
    const r = await run({'/': home, [daily]: claim, [redeem]: {error: 'Timed out ' + redeem}, '/balance': row(today, '+6')});
    assert.deepEqual(r.requests, ['/', daily, redeem, daily, '/balance']);
    assert.match(r.message, /签到成功.*\+6 铜币/);
});

test('a different transaction, a zero and a debit cannot supply the reward amount', async () => {
    const r = await run({'/': home, '/balance': row(today, '') + row(today, '+45').replace('每日登录奖励', '获得感谢')
        + row(today, '-10') + row(today, '0')});
    assert.match(r.message, /未确认/);
    assert.doesNotMatch(r.message, /签到成功|今日已签到|45 铜币/);
});

test('English page titles, escaped URLs, UTC timestamps and coin icons', async () => {
    const r = await run({'/': home, [daily]: '<title>V2EX › Daily Login Reward</title>'
        + '<a href="/mission/daily/redeem?lang=en&amp;once=123">Daily login reward not claimed</a>',
        [redeem]: 'Daily login reward claimed', '/balance': '<div class="balance_area">3 <img alt="S">8 <img alt="B"></div>'
        + '<tr><td><time datetime="2026-12-22T16:05:00Z">5 minutes ago</time></td>'
        + '<td>Daily login reward</td><td><strong>+12</strong></td></tr>'});
    assert.ok(r.requests.includes(redeem));
    assert.match(r.message, /签到成功.*\+12 铜币.*余额 3银8铜/);
});

test('try www when edge has no working task page, with only one submission', async () => {
    const r = await run((path, host) => {
        if (path === '/') return home;
        if (host === 'edge.v2ex.com') return {status: 404};
        return ({[daily]: claim, [redeem]: claimed, '/balance': row(today, '+6')})[path];
    });
    assert.match(r.message, /签到成功/);
    assert.deepEqual(r.requests, ['/', daily, '/balance', '/', daily, redeem, daily, '/balance']);
});

test('an unrelated redirect cannot make a forum topic a check-in receipt', async () => {
    const r = await run({'/': home, [daily]: {status: 302, headers: {Location: '/t/123'}},
        '/t/123': claimed + claim, '/balance': '<p>余额 100</p>'});
    assert.match(r.message, /未确认签到/);
    assert.ok(!r.requests.includes(redeem));
});

test('claim instructions in comments or script strings are inert', async () => {
    const r = await run({'/': home, [daily]: '<!--' + claim + '--><script>' + claim + '</script>未成功领取每日登录奖励'});
    assert.ok(!r.requests.includes(redeem));
    assert.match(r.message, /未确认签到/);
});

test('a topic mentioned in the ledger is not a daily reward', async () => {
    const r = await run({'/': home, '/balance': '<tr><td>今天</td><td>收到感谢</td>'
        + '<td><span class="positive">5</span></td><td><a href="/t/42">每日登录奖励 +9 铜币</a></td></tr>'});
    assert.match(r.message, /未确认签到/);
});

test('a positive amount in a separate ledger column confirms the daily reward', async () => {
    const r = await run({'/': home, [daily]: claimed, '/balance': '<tr><td>今天 00:04</td><td>每日登录奖励</td>'
        + '<td><span class="positive">8.0</span></td><td>12345</td></tr>'});
    assert.match(r.message, /今日已签到.*8\.0 铜币/);
});

test('an unavailable ledger provides a shortcut to the balance page', async () => {
    const r = await run({'/': home, [daily]: claimed, '/balance': {status: 503}});
    assert.match(r.message, /入账未确认.*503/);
    assert.equal(r.notices[0].options.url, 'https://edge.v2ex.com/balance');
    assert.ok(!r.requests.includes(redeem));
});
