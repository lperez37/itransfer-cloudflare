import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers/worker.mjs';

const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';

/** Everything a visitor's browser gets to see of an answer. */
async function seen(response) {
  const headers = Object.fromEntries([...response.headers].filter(([name]) => name !== 'date'));
  return { status: response.status, headers, body: await response.text() };
}

test('a link that expired, was removed, hidden, left unfinished or never existed gets one and the same 404', async t => {
  const f = await fixture(t);
  const owner = await f.user();
  const make = async (suffix, change = '', options = {}) => {
    const made = await f.content(owner, suffix, options);
    if (change) await f.db.prepare(`UPDATE shares SET ${change} WHERE id=?`).bind(made.share).run();
    return made;
  };
  const shares = {
    'never existed': 'otter-mole-yak',
    'not a possible name': 'x',
    expired: (await make('expired', `expires_at='${PAST}'`)).share,
    removed: (await make('removed', 'is_active=0')).share,
    hidden: (await make('hidden', 'is_paused=1')).share,
    unfinished: (await make('unfinished', '', { active: 0, confirmed: 0 })).share,
    'expired with a password': (await make('sealed', `expires_at='${PAST}', password_hash='x'`)).share,
    // The end of the link wins over its used-up downloads, which would confirm that it existed.
    'expired with no downloads left': (await make('used', `expires_at='${PAST}', max_downloads=1, download_count=1`)).share,
    'hidden with no downloads left': (await make('used-hidden', 'is_paused=1, max_downloads=1, download_count=1')).share,
    'a request, looked up as a share': (await make('other')).request,
  };
  const requests = {
    'never existed': 'otter-mole-yak',
    expired: (await make('request-expired')).request,
    removed: (await make('request-removed')).request,
    'a share, looked up as a request': (await make('another')).share,
  };
  await f.db.prepare('UPDATE requests SET expires_at=? WHERE id=?').bind(PAST, requests.expired).run();
  await f.db.prepare('UPDATE requests SET is_active=0 WHERE id=?').bind(requests.removed).run();

  const lookups = [
    ['shares', shares, '', {}, 'Share not found'],
    ['shares', shares, '/download', { method: 'POST', body: {} }, 'Share not found'],
    ['shares', shares, '/unlock', { method: 'POST', body: { password: 'guess' } }, 'Share not found'],
    ['requests', requests, '', {}, 'Request not found'],
  ];
  for (const [kind, links, action, options, detail] of lookups) {
    const expected = await seen(await f.request(`/api/public/${kind}/otter-mole-yak${action}`, options));
    assert.equal(expected.status, 404);
    assert.equal(expected.body, JSON.stringify({ detail }));
    for (const [why, id] of Object.entries(links)) {
      assert.deepEqual(await seen(await f.request(`/api/public/${kind}/${id}${action}`, options)), expected, `${kind}${action}: ${why}`);
    }
  }
});

test('the web app can tell a used-up link and both kinds of 429 apart', async t => {
  const f = await fixture(t);
  const owner = await f.user();
  const { share } = await f.content(owner, 'limited');
  await f.db.prepare('UPDATE shares SET max_downloads=1, download_count=1, expires_at=? WHERE id=?').bind(FUTURE, share).run();
  const used = await f.request(`/api/public/shares/${share}`);
  assert.equal(used.status, 410);
  assert.deepEqual(await used.json(), { detail: 'Download limit reached' });

  // lib/failure.ts in the frontend recognises the password lockout by this wording.
  const { share: sealed } = await f.content(owner, 'sealed');
  await f.db.prepare("UPDATE shares SET password_hash='x' WHERE id=?").bind(sealed).run();
  const at = new Date().toISOString();
  await f.db.batch([1, 2, 3].map(() => f.db.prepare('INSERT INTO password_attempts(share_id,attempted_at) VALUES(?,?)').bind(sealed, at)));
  const locked = await f.request(`/api/public/shares/${sealed}/unlock`, { method: 'POST', body: { password: 'guess' } });
  assert.equal(locked.status, 429);
  assert.match((await locked.json()).detail, /failed attempts/i);

  await f.db.batch(Array.from({ length: 60 }, () => f.db.prepare('INSERT INTO rate_hits(bucket,ip,at) VALUES(?,?,?)').bind('public-meta', '192.0.2.10', at)));
  const slowed = await f.request('/api/public/shares/otter-mole-yak');
  assert.equal(slowed.status, 429);
  assert.doesNotMatch((await slowed.json()).detail, /failed attempts/i);
});
