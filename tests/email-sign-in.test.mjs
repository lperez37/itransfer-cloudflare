import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fixture, json, digest, now, proofFor, ORIGIN, BEARER, EMAIL, PASSWORD, NEW_PASSWORD } from './helpers/worker.mjs';

// Synthetic addresses and a local mail stub only: nothing leaves the test process.
const API = 'https://mailer.example.test';
const KEY = 'synthetic-mail-test-key';
const OWNER = 'owner@example.test';
const PARTNER = 'partner@example.test';
const OUTSIDER = 'outsider@example.test';
const mailBindings = (allowlist = `${OWNER}, ${PARTNER}`) => ({
  TRANSACTIONAL_MAIL_API_URL: API, TRANSACTIONAL_MAIL_API_KEY: KEY, ACCOUNT_EMAIL_ALLOWLIST: allowlist,
});
const BROWSER = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'empty' };
const DAY = 86400;

function mailbox(reply = () => Response.json({ status: 'queued', id: `msg_${randomUUID()}` }, { status: 202 })) {
  const sent = [];
  return { sent, outbound: async request => {
    assert.equal(request.url, `${API}/v1/emails`);
    sent.push({ body: await request.json(), headers: request.headers });
    return reply();
  } };
}
async function waitFor(check, what, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (await check()) return; await new Promise(r => setTimeout(r, 20)); }
  assert.fail(`Timed out waiting for ${what}`);
}
const settle = () => new Promise(r => setTimeout(r, 400));
function cookieNamed(response, name) {
  const raw = response.headers.getSetCookie().find(c => c.startsWith(`${name}=`));
  return raw && { raw, pair: raw.split(';')[0], attrs: raw.split(';').slice(1).map(a => a.trim().toLowerCase()) };
}
async function requestCode(f, email, headers = BROWSER) {
  const response = await f.request('/api/auth/email-code', { method: 'POST', body: { email }, headers });
  const body = await json(response, 202);
  const challenge = cookieNamed(response, 'itransfer_sign_in');
  assert.ok(challenge, 'every request receives a challenge cookie');
  return { response, body, cookie: challenge.pair, challenge };
}
const verify = (f, cookie, code, headers = BROWSER) =>
  f.request('/api/auth/email-code/verify', { method: 'POST', cookie, body: { code }, headers });
const codeOf = mail => mail.body.variables.code;
const wrong = code => String((Number(code) + 1) % 1e6).padStart(6, '0');

test('sign-in code: HTML template, browser-bound, single use, short browser session', async t => {
  const box = mailbox();
  const f = await fixture(t, { bindings: mailBindings(), outbound: box.outbound });
  const owner = await f.user({ email: OWNER });
  assert.deepEqual(await json(await f.request('/api/auth/options')), { password: true, email_code: true, password_reset: true });

  const { response, body, cookie, challenge } = await requestCode(f, OWNER.toUpperCase());
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(body, { detail: 'If that email address can sign in, a message is on its way', expires_in_seconds: 600 });
  for (const attr of ['httponly', 'secure', 'samesite=strict', 'path=/api/auth', 'max-age=600']) assert.ok(challenge.attrs.includes(attr), attr);
  await waitFor(() => box.sent.length === 1, 'the sign-in code email');

  const mail = box.sent[0];
  assert.deepEqual(Object.keys(mail.body).sort(), ['expires_at', 'template', 'to', 'variables']);
  assert.equal(mail.body.template, 'sign-in-code');
  assert.equal(mail.body.to, OWNER);
  assert.match(codeOf(mail), /^[0-9]{6}$/);
  assert.equal(mail.body.variables.expires_in_minutes, 10);
  assert.ok(Date.parse(mail.body.expires_at) <= Date.now() + 600_000);
  assert.equal(mail.headers.get('authorization'), `Bearer ${KEY}`);
  assert.match(mail.headers.get('idempotency-key'), /^itransfer\.sign-in-code\.[a-f0-9]{64}$/);

  // Only keyed MACs are stored: neither the code nor the browser token appears at rest.
  const token = cookie.split('=')[1];
  const stored = JSON.stringify(await Promise.all(['email_sign_in_challenges', 'account_audit', 'email_auth_events', 'auth_attempts']
    .map(table => f.db.prepare(`SELECT * FROM ${table}`).all())));
  for (const secret of [codeOf(mail), token, digest(token), KEY]) assert.ok(!stored.includes(secret), 'no secret at rest');

  // The code alone, or with another browser's challenge, is useless.
  await json(await verify(f, undefined, codeOf(mail)), 400);
  await json(await verify(f, `itransfer_sign_in=${'ab'.repeat(32)}`, codeOf(mail)), 400);
  await json(await verify(f, cookie, 'abcdef'), 400);

  const signedIn = await verify(f, cookie, codeOf(mail));
  const user = await json(signedIn);
  assert.equal(user.id, owner.id);
  assert.equal(user.email, OWNER);
  const session = cookieNamed(signedIn, 'itransfer_session');
  for (const attr of ['httponly', 'secure', 'samesite=strict', 'path=/', `max-age=${7 * DAY}`]) assert.ok(session.attrs.includes(attr), attr);
  assert.ok(cookieNamed(signedIn, 'itransfer_sign_in').attrs.includes('max-age=0'), 'challenge cookie cleared');
  const row = await f.db.prepare('SELECT expires_at,created_at FROM user_sessions WHERE user_id=?').bind(owner.id).first();
  assert.equal(row.expires_at - row.created_at, 7 * DAY);
  assert.equal((await json(await f.request('/api/auth/me', { cookie: session.pair }))).id, owner.id);

  // Single use: the same browser cannot replay the code.
  await json(await verify(f, cookie, codeOf(mail)), 400);
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM email_sign_in_challenges').first('n'), 0);
  const actions = (await f.db.prepare('SELECT action FROM account_audit ORDER BY id').all()).results.map(r => r.action);
  for (const action of ['auth.code_issued', 'auth.code_mail_queued', 'auth.login_code', 'auth.code_invalid']) assert.ok(actions.includes(action), action);
});

test('sign-in codes allow five guesses, expire, and a newer code replaces the older one', async t => {
  const box = mailbox();
  const f = await fixture(t, { bindings: mailBindings(), outbound: box.outbound });
  const owner = await f.user({ email: OWNER });
  const first = await requestCode(f, OWNER);
  await waitFor(() => box.sent.length === 1, 'first code');
  const code = codeOf(box.sent[0]);
  for (let n = 0; n < 5; n++) await json(await verify(f, first.cookie, wrong(code)), 400);
  await json(await verify(f, first.cookie, code), 400); // guesses exhausted, even for the right code

  const second = await requestCode(f, OWNER, { ...BROWSER, 'CF-Connecting-IP': '192.0.2.11' });
  await waitFor(() => box.sent.length === 2, 'second code');
  const third = await requestCode(f, OWNER, { ...BROWSER, 'CF-Connecting-IP': '192.0.2.12' });
  await waitFor(() => box.sent.length === 3, 'third code');
  await json(await verify(f, second.cookie, codeOf(box.sent[1])), 400); // replaced by the third
  await f.db.prepare('UPDATE email_sign_in_challenges SET expires_at=? WHERE user_id=?').bind(now() - 1, owner.id).run();
  await json(await verify(f, third.cookie, codeOf(box.sent[2])), 400); // expired
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM user_sessions').first('n'), 0);
});

test('ten failed guesses per account per day stop code sign-in across fresh codes', async t => {
  const box = mailbox();
  const f = await fixture(t, { bindings: mailBindings(), outbound: box.outbound });
  await f.user({ email: OWNER });
  const pending = [];
  for (let n = 0; n < 3; n++) {
    pending.push(await requestCode(f, OWNER, { ...BROWSER, 'CF-Connecting-IP': `192.0.2.${70 + n}` }));
    await waitFor(() => box.sent.length === n + 1, `code ${n + 1}`);
    if (n < 2) for (let g = 0; g < 5; g++) await json(await verify(f, pending[n].cookie, wrong(codeOf(box.sent[n]))), 400);
  }
  await json(await verify(f, pending[2].cookie, codeOf(box.sent[2])), 400); // budget spent: even the right code fails
  // Once those failures and sends age past a day, a fresh code works again.
  await f.db.prepare('UPDATE email_auth_events SET at=at-86401').run();
  const fresh = await requestCode(f, OWNER, { ...BROWSER, 'CF-Connecting-IP': '192.0.2.80' });
  await waitFor(() => box.sent.length === 4, 'code after the window');
  await json(await verify(f, fresh.cookie, codeOf(box.sent[3])));
});

test('revoking sessions or disabling the account cancels a pending code', async t => {
  const box = mailbox();
  const f = await fixture(t, { bindings: mailBindings(), outbound: box.outbound });
  const owner = await f.user({ email: OWNER });
  const pending = await requestCode(f, OWNER);
  await waitFor(() => box.sent.length === 1, 'code');
  await f.db.prepare('UPDATE users SET session_generation=session_generation+1 WHERE id=?').bind(owner.id).run();
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM email_sign_in_challenges').first('n'), 0);
  await json(await verify(f, pending.cookie, codeOf(box.sent[0])), 400);

  const again = await requestCode(f, OWNER);
  await waitFor(() => box.sent.length === 2, 'second code');
  await f.db.prepare("UPDATE users SET status='disabled' WHERE id=?").bind(owner.id).run();
  await json(await verify(f, again.cookie, codeOf(box.sent[1])), 400);
});

test('unknown, pending, disabled, restricted and non-allowlisted addresses get the same reply and no mail', async t => {
  const box = mailbox();
  const third = 'third@example.test', restricted = 'restricted@example.test';
  const f = await fixture(t, { bindings: mailBindings(`${OWNER},${PARTNER},${third},${restricted}`), outbound: box.outbound });
  await f.user({ email: OUTSIDER });
  await f.user({ email: PARTNER, status: 'pending' });
  await f.user({ email: third, status: 'disabled' });
  const r = await f.user({ email: restricted });
  await f.db.prepare('UPDATE users SET password_change_required=1 WHERE id=?').bind(r.id).run();
  await f.user({ email: OWNER });
  const replies = [];
  for (const [n, email] of ['nobody@example.test', OUTSIDER, PARTNER, third, restricted].entries()) {
    const { body, challenge } = await requestCode(f, email, { ...BROWSER, 'CF-Connecting-IP': `192.0.2.${20 + n}` });
    replies.push(JSON.stringify([body, challenge.attrs]));
  }
  const reset = await f.request('/api/auth/password-reset', { method: 'POST', body: { email: OUTSIDER } });
  assert.deepEqual(await json(reset, 202), { detail: 'If that email address can sign in, a message is on its way' });
  await settle();
  assert.equal(box.sent.length, 0);
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM email_sign_in_challenges').first('n'), 0);
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM password_tokens').first('n'), 0);
  // Eligible account: identical reply, and the mail does go out.
  const { body, challenge } = await requestCode(f, OWNER, { ...BROWSER, 'CF-Connecting-IP': '192.0.2.40' });
  replies.push(JSON.stringify([body, challenge.attrs]));
  assert.equal(new Set(replies).size, 1, 'responses are indistinguishable');
  await waitFor(() => box.sent.length === 1, 'eligible code');
  assert.equal(box.sent[0].body.to, OWNER);
});

test('mail quota and request limits throttle codes without revealing the account', async t => {
  const box = mailbox();
  const f = await fixture(t, { bindings: mailBindings(), outbound: box.outbound });
  await f.user({ email: OWNER });
  for (let n = 0; n < 4; n++) await requestCode(f, OWNER, { ...BROWSER, 'CF-Connecting-IP': `192.0.2.${50 + n}` });
  await waitFor(() => box.sent.length === 3, 'three codes');
  await settle();
  assert.equal(box.sent.length, 3, 'the fourth request in an hour sends nothing');
  // The typed-address limit (5 per 15 minutes) applies equally to every address.
  await requestCode(f, OWNER, { ...BROWSER, 'CF-Connecting-IP': '192.0.2.60' });
  const limited = await f.request('/api/auth/email-code', { method: 'POST', body: { email: OWNER }, headers: { ...BROWSER, 'CF-Connecting-IP': '192.0.2.61' } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '900');
});

test('a mail service refusal drops the code and is audited without secrets', async t => {
  const box = mailbox(() => Response.json({ error: { code: 'template_not_allowed' } }, { status: 403 }));
  const f = await fixture(t, { bindings: mailBindings(), outbound: box.outbound });
  const owner = await f.user({ email: OWNER });
  const pending = await requestCode(f, OWNER);
  await waitFor(async () => (await f.db.prepare("SELECT COUNT(*) AS n FROM account_audit WHERE action='auth.code_mail_failed'").first('n')) === 1, 'failure audit');
  const audit = await f.db.prepare("SELECT * FROM account_audit WHERE action='auth.code_mail_failed'").first();
  assert.equal(audit.target_id, owner.id);
  assert.equal(audit.detail, 'forbidden');
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM email_sign_in_challenges').first('n'), 0);
  await json(await verify(f, pending.cookie, codeOf(box.sent[0])), 400);
});

test('email features stay off without mail and an allowlist; CSRF and body rules apply', async t => {
  const f = await fixture(t, { bindings: { ACCOUNT_EMAIL_ALLOWLIST: OWNER } });
  assert.deepEqual(await json(await f.request('/api/auth/options')), { password: true, email_code: false, password_reset: false });
  await json(await f.request('/api/auth/email-code', { method: 'POST', body: { email: OWNER } }), 503);
  await json(await f.request('/api/auth/email-code/verify', { method: 'POST', body: { code: '123456' } }), 503);
  await json(await f.request('/api/auth/password-reset', { method: 'POST', body: { email: OWNER } }), 503);

  const g = await fixture(t, { allowlist: null, bindings: { TRANSACTIONAL_MAIL_API_URL: API, TRANSACTIONAL_MAIL_API_KEY: KEY } });
  await json(await g.request('/api/auth/options'), 503); // mail without an allowlist: every account route is closed

  const h = await fixture(t, { bindings: mailBindings() });
  await json(await h.request('/api/auth/email-code', { method: 'POST', body: { email: OWNER }, headers: { Origin: 'https://evil.example.test' } }), 403);
  await json(await h.request('/api/auth/email-code', { method: 'POST', body: { email: OWNER, extra: 1 } }), 400);
  await json(await h.request('/api/auth/email-code', { method: 'POST', body: { email: 'not-an-address' } }), 400);
});

test('self-service reset mails an HTML template link that sets a password once and ends every session', async t => {
  const box = mailbox();
  const f = await fixture(t, { bindings: mailBindings(), outbound: box.outbound });
  const owner = await f.user({ email: OWNER });
  const oldSession = await f.session(owner);
  const reply = await f.request('/api/auth/password-reset', { method: 'POST', body: { email: OWNER }, headers: BROWSER });
  await json(reply, 202);
  await waitFor(() => box.sent.length === 1, 'reset email');
  const mail = box.sent[0].body;
  assert.equal(mail.template, 'password-reset');
  assert.equal(mail.variables.expires_in_minutes, 30);
  const url = new URL(mail.variables.reset_url);
  assert.equal(url.origin, ORIGIN);
  assert.equal(url.pathname, '/set-password');
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(box.sent[0].headers.get('idempotency-key'), `itransfer.self-reset.${digest(token)}`);
  // Requesting a reset alone does not sign anybody out.
  await json(await f.request('/api/auth/me', { cookie: oldSession }));

  const challenge = await f.challenge({ token });
  assert.equal(challenge.salt, owner.password_salt);
  const proof = proofFor(challenge.salt, NEW_PASSWORD);
  await json(await f.request('/api/auth/setup-password', { method: 'POST', body: { token, proof } }));
  await json(await f.request('/api/auth/me', { cookie: oldSession }), 401);
  await json(await f.request('/api/auth/setup-password', { method: 'POST', body: { token, proof } }), 400);
  await json(await f.login(OWNER, NEW_PASSWORD));
});

test('the allowlist shuts out other accounts while Android, public links and the bearer token keep working', async t => {
  const f = await fixture(t, { bindings: { ACCOUNT_EMAIL_ALLOWLIST: `${OWNER} ${PARTNER}` } });
  const owner = await f.user({ email: OWNER, role: 'admin' });
  const outsider = await f.user({ email: OUTSIDER, role: 'admin' });
  const outsiderSession = await f.session(outsider);

  // Existing sessions and password sign-in of other accounts stop working.
  await json(await f.request('/api/auth/me', { cookie: outsiderSession }), 401);
  await json(await f.request('/api/shares', { cookie: outsiderSession }), 401);
  await json(await f.request('/api/users', { cookie: outsiderSession }), 401);
  await json(await f.login(OUTSIDER), 401);

  // Native (Android-style) password sign-in keeps the 90-day Lax session; a browser gets 7 days.
  const native = await f.login(OWNER);
  await json(native);
  const nativeCookie = cookieNamed(native, 'itransfer_session');
  for (const attr of ['samesite=lax', `max-age=${90 * DAY}`]) assert.ok(nativeCookie.attrs.includes(attr), attr);
  const browser = await f.login(OWNER, PASSWORD, { headers: BROWSER });
  await json(browser);
  assert.ok(cookieNamed(browser, 'itransfer_session').attrs.includes(`max-age=${7 * DAY}`));

  // Administration cannot create or rename accounts outside the allowlist.
  const admin = nativeCookie.pair;
  await json(await f.request('/api/users', { method: 'POST', cookie: admin, body: { name: 'Outsider', email: 'new@example.test' } }), 400);
  const created = await json(await f.request('/api/users', { method: 'POST', cookie: admin, body: { name: 'Partner', email: PARTNER } }), 201);
  await json(await f.request(`/api/users/${created.user.id}`, { method: 'PATCH', cookie: admin, body: { email: 'renamed@example.test' } }), 400);
  await json(await f.request(`/api/users/${created.user.id}`, { method: 'PATCH', cookie: admin, body: { name: 'Partner Two' } }));
  // Nor can they send recovery links or reminders to an account outside it.
  for (const action of ['reset-password', 'invitation']) {
    await json(await f.request(`/api/users/${outsider.id}/${action}`, { method: 'POST', cookie: admin }), 400);
  }
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM password_tokens WHERE user_id=?').bind(outsider.id).first('n'), 0);

  // Public recipients and automation are unaffected, even for an outsider's links.
  const links = await f.content(outsider);
  assert.equal((await json(await f.request(`/api/public/shares/${links.share}`))).id, links.share);
  await json(await f.request(`/api/public/requests/${links.request}`));
  const auth = { Authorization: `Bearer ${BEARER}` };
  const listed = await json(await f.request('/api/v1/shares', { headers: auth }));
  assert.ok(JSON.stringify(listed).includes(links.share));
  await json(await f.request('/api/v1/shares', { headers: auth, cookie: nativeCookie.pair }));
  void owner;
});

test('bootstrap is limited to the allowlist', async t => {
  const f = await fixture(t, { allowlist: OWNER });
  await json(await f.login(EMAIL), 401);
  assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM users').first('n'), 0);
});

test('a missing, empty or malformed allowlist closes every account route but not public links or automation', async t => {
  for (const [label, allowlist] of [
    ['missing', null], ['empty', ''], ['blank', ' , '], ['malformed', 'owner-at-example'], ['partly malformed', `${OWNER}, not-an-address`],
  ]) {
    const box = mailbox();
    const f = await fixture(t, { allowlist, bindings: { TRANSACTIONAL_MAIL_API_URL: API, TRANSACTIONAL_MAIL_API_KEY: KEY }, outbound: box.outbound });
    const closed = async (method, path, body, cookie) => {
      const response = await f.request(path, { method, body, cookie, headers: BROWSER });
      assert.equal(response.status, 503, `${label}: ${method} ${path}`);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.match((await response.json()).detail, /ACCOUNT_EMAIL_ALLOWLIST is missing, empty or malformed/);
    };
    // Bootstrap cannot create the first administrator, even with the right secret.
    await closed('POST', '/api/auth/login', { email: EMAIL, proof: '0'.repeat(64), bootstrap_password: PASSWORD });
    assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM users').first('n'), 0);

    const owner = await f.user({ email: OWNER, role: 'admin' });
    const session = await f.session(owner);
    const links = await f.content(owner);
    const hashBefore = await f.db.prepare('SELECT password_hash FROM users WHERE id=?').bind(owner.id).first('password_hash');
    const token = 'ab'.repeat(32);
    await f.db.prepare('INSERT INTO password_tokens VALUES(?,?,?,?)').bind(digest(token), owner.id, now() + 3600, now()).run();
    for (const [method, path, body, cookie] of [
      ['GET', '/api/auth/options'],
      ['POST', '/api/auth/password-challenge', { email: OWNER }],
      ['POST', '/api/auth/login', { email: OWNER, proof: owner.proof }],
      ['POST', '/api/auth/email-code', { email: OWNER }],
      ['POST', '/api/auth/email-code/verify', { code: '123456' }],
      ['POST', '/api/auth/password-reset', { email: OWNER }],
      ['POST', '/api/auth/password-challenge', { token }],
      ['POST', '/api/auth/setup-password', { token, proof: '1'.repeat(64) }],
      ['GET', '/api/auth/me', undefined, session],
      ['POST', '/api/auth/logout', undefined, session],
      ['GET', '/api/shares', undefined, session],
      ['GET', '/api/requests', undefined, session],
      ['GET', '/api/users', undefined, session],
      ['POST', '/api/users', { name: 'New', email: OWNER }, session],
      ['POST', `/api/users/${owner.id}/reset-password`, undefined, session],
      ['GET', '/api/cost/estimate', undefined, session],
    ]) await closed(method, path, body, cookie);
    // Nothing was issued, changed or sent.
    assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM user_sessions').first('n'), 1);
    assert.equal(await f.db.prepare('SELECT password_hash FROM users WHERE id=?').bind(owner.id).first('password_hash'), hashBefore);
    assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM password_tokens').first('n'), 1, 'the recovery token was not consumed');
    await settle();
    assert.equal(box.sent.length, 0);

    // Public recipients, automation and health checks are unaffected.
    await json(await f.request('/health'));
    assert.equal((await json(await f.request(`/api/public/shares/${links.share}`))).id, links.share);
    await json(await f.request(`/api/public/requests/${links.request}`));
    const listed = await json(await f.request('/api/v1/shares', { headers: { Authorization: `Bearer ${BEARER}` } }));
    assert.ok(JSON.stringify(listed).includes(links.share), label);
  }
});

test('any browser signal gives the browser lifetime; Android, scripts and code sign-in are told apart', async t => {
  const box = mailbox();
  const f = await fixture(t, { bindings: mailBindings(), outbound: box.outbound });
  await f.user({ email: OWNER });
  const oldSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1';
  for (const [label, headers, days, sameSite] of [
    ['Safari 15 without Fetch Metadata', { 'User-Agent': oldSafari }, 7, 'strict'],
    ['web app header alone', { 'X-iTransfer-Client': 'web', 'User-Agent': 'okhttp/4.12.0' }, 7, 'strict'],
    ['Fetch Metadata alone', { 'Sec-Fetch-Site': 'same-origin' }, 7, 'strict'],
    ['Android app (OkHttp)', { 'User-Agent': 'okhttp/4.12.0' }, 90, 'lax'],
    ['curl script', { 'User-Agent': 'curl/8.5.0' }, 90, 'lax'],
    ['Node fetch (adds only Sec-Fetch-Mode)', {}, 90, 'lax'],
  ]) {
    const response = await f.login(OWNER, PASSWORD, { headers: { ...headers, 'CF-Connecting-IP': `192.0.2.${Math.floor(Math.random() * 200) + 1}` } });
    await json(response);
    const cookie = cookieNamed(response, 'itransfer_session');
    assert.ok(cookie.attrs.includes(`max-age=${days * DAY}`), `${label}: ${cookie.raw}`);
    assert.ok(cookie.attrs.includes(`samesite=${sameSite}`), label);
  }
  // Codes exist only on the web page, so a code session is a browser session whatever it claims.
  const pending = await requestCode(f, OWNER, { 'User-Agent': 'okhttp/4.12.0' });
  await waitFor(() => box.sent.length === 1, 'code');
  const signedIn = await verify(f, pending.cookie, codeOf(box.sent[0]), { 'User-Agent': 'okhttp/4.12.0' });
  await json(signedIn);
  assert.ok(cookieNamed(signedIn, 'itransfer_session').attrs.includes(`max-age=${7 * DAY}`));

  // The browser lifetime is configurable and never longer than the general maximum.
  const short = await fixture(t, { allowlist: OWNER, bindings: { BROWSER_SESSION_MAX_AGE_DAYS: '2' } });
  await short.user({ email: OWNER });
  assert.ok(cookieNamed(await short.login(OWNER, PASSWORD, { headers: BROWSER }), 'itransfer_session').attrs.includes(`max-age=${2 * DAY}`));
  const capped = await fixture(t, { allowlist: OWNER, bindings: { BROWSER_SESSION_MAX_AGE_DAYS: '400', SESSION_MAX_AGE_DAYS: '30' } });
  await capped.user({ email: OWNER });
  assert.ok(cookieNamed(await capped.login(OWNER, PASSWORD, { headers: BROWSER }), 'itransfer_session').attrs.includes(`max-age=${30 * DAY}`));
});

test('every private web and admin route denies unauthenticated and bearer-only requests before storage', async t => {
  const f = await fixture(t, { forbidR2: true, bindings: mailBindings() });
  const owner = await f.user({ email: OWNER, role: 'admin' });
  const links = await f.content(owner);
  const s = links.share, r = links.request, u = owner.id;
  const routes = [
    ['GET', '/api/auth/me'], ['POST', '/api/auth/logout'], ['POST', '/api/auth/reauth', { proof: '0'.repeat(64) }],
    ['POST', '/api/auth/password', { current_proof: '0'.repeat(64), new_proof: '1'.repeat(64) }],
    ['GET', '/api/auth/email-preferences'], ['PATCH', '/api/auth/email-preferences', { share_downloads: true }],
    ['GET', '/api/shares'], ['POST', '/api/shares/init', { files: [{ filename: 'a.txt', size: 1 }] }],
    ['GET', `/api/shares/${s}`], ['PATCH', `/api/shares/${s}`, { is_paused: true }], ['DELETE', `/api/shares/${s}`],
    ['DELETE', `/api/shares/${s}/purge`], ['POST', `/api/shares/${s}/download`], ['POST', `/api/shares/${s}/files/${links.file}/download`],
    ['POST', `/api/shares/${s}/confirm`], ['POST', `/api/shares/${s}/complete-multipart`, { file_id: links.file, upload_id: 'x', parts: [] }],
    ['GET', '/api/requests'], ['POST', '/api/requests', { title: 'x' }], ['GET', `/api/requests/${r}`],
    ['PATCH', `/api/requests/${r}`, { expiry_days: 1 }], ['DELETE', `/api/requests/${r}`], ['DELETE', `/api/requests/${r}/purge`],
    ['POST', `/api/requests/${r}/download`],
    ['GET', '/api/users'], ['GET', '/api/users/audit'], ['POST', '/api/users', { name: 'x', email: PARTNER }],
    ['PATCH', `/api/users/${u}`, { name: 'x' }], ['POST', `/api/users/${u}/reset-password`], ['POST', `/api/users/${u}/invitation`],
    ['POST', `/api/users/${u}/revoke-sessions`], ['GET', `/api/users/${u}/email-preferences`],
    ['PATCH', `/api/users/${u}/email-preferences`, { share_downloads: true }], ['GET', '/api/cost/estimate'],
  ];
  const before = await f.db.prepare('SELECT (SELECT COUNT(*) FROM shares)||":"||(SELECT COUNT(*) FROM requests)||":"||(SELECT COUNT(*) FROM users) AS v').first('v');
  for (const [method, path, body] of routes) {
    for (const [label, options] of [
      ['anonymous', {}],
      ['bearer only', { headers: { Authorization: `Bearer ${BEARER}` } }],
      ['forged cookie', { cookie: `itransfer_session=${'0'.repeat(64)}` }],
      ['sign-in challenge only', { cookie: `itransfer_sign_in=${'ab'.repeat(32)}` }],
    ]) {
      const response = await f.request(path, { method, body, ...options });
      assert.equal(response.status, 401, `${label} ${method} ${path}`);
      await response.body?.cancel();
    }
  }
  assert.deepEqual(f.r2Calls, [], 'no storage access before authentication');
  assert.equal(await f.db.prepare('SELECT (SELECT COUNT(*) FROM shares)||":"||(SELECT COUNT(*) FROM requests)||":"||(SELECT COUNT(*) FROM users) AS v').first('v'), before);

  // A browser session never opens the automation API.
  const session = await f.session(owner);
  for (const path of ['/api/v1/shares', '/api/v1/requests', '/api/v1/cost']) {
    const response = await f.request(path, { cookie: session });
    assert.equal(response.status, 401, path);
    assert.equal(response.headers.get('WWW-Authenticate'), 'Bearer');
    await response.body?.cancel();
  }
});

test('the web client never contains or sends the automation bearer token', async () => {
  const files = [];
  const walk = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) await walk(path); else if (/\.(tsx?|js|json|html)$/.test(entry.name)) files.push(path);
    }
  };
  await walk(new URL('../frontend/src', import.meta.url).pathname);
  await walk(new URL('../frontend/public', import.meta.url).pathname);
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    assert.ok(!/API_BEARER_TOKEN|Authorization|Bearer /.test(text), `${file} must not handle the automation token`);
  }
});
