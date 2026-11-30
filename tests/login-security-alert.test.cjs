// MAIR-773 F9: the pending security alert read right after the sign-in, and its acknowledgement.
const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { GET: pending } = requireTs('src/app/api/security-alert/route.ts');
const { POST: acknowledge } = requireTs('src/app/api/security-alert/acknowledge/route.ts');
const originalFetch = global.fetch;
const originalApiUrl = process.env.AUTH_API_URL;
beforeEach(() => { process.env.AUTH_API_URL = 'http://auth.example'; });
afterEach(() => {
  global.fetch = originalFetch;
  if (originalApiUrl === undefined) delete process.env.AUTH_API_URL; else process.env.AUTH_API_URL = originalApiUrl;
});

const SESSION = 'accessToken=access-fixture';
const get = (cookie = SESSION, site = 'same-origin') => new NextRequest('http://localhost/api/security-alert', {
  method: 'GET',
  headers: { 'Sec-Fetch-Site': site, ...(cookie ? { cookie } : {}) },
});
const post = (body, cookie = SESSION) => new NextRequest('http://localhost/api/security-alert/acknowledge', {
  method: 'POST',
  headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const ALERT = { id: 12, level: 'certain', ip_address: '92.184.10.1', device_info: 'Firefox', created_at: '2026-11-23T08:12:00+00:00' };

test('MAIR-773 the pending alert is read with the session as a Bearer and only its fields come back', async () => {
  let sent;
  global.fetch = async (url, init) => { sent = { url: String(url), method: init.method, auth: init.headers.Authorization }; return Response.json({ ...ALERT, extra: 'dropped' }); };
  const result = await pending(get());
  assert.deepEqual(sent, { url: 'http://auth.example/api/v1/user/me/security-alert/', method: 'GET', auth: 'Bearer access-fixture' });
  assert.deepEqual(await result.json(), { alert: { id: 12, level: 'certain', ipAddress: '92.184.10.1', deviceInfo: 'Firefox', createdAt: '2026-11-23T08:12:00+00:00' } });
  assert.equal(result.headers.get('cache-control'), 'no-store');
});

test('MAIR-773 no alert, a refusal, an invalid answer or an unreachable API never block the sign-in', async () => {
  for (const answer of [
    () => new Response(null, { status: 204 }),
    () => new Response('Technical english refusal.', { status: 401, headers: { 'Content-Type': 'text/plain' } }),
    () => Response.json({ ...ALERT, level: 'unknown' }),
    () => new Response('not json', { status: 200 }),
    () => { throw new TypeError('offline'); },
  ]) {
    global.fetch = async () => answer();
    assert.deepEqual(await (await pending(get())).json(), { alert: null });
  }
  let called = false;
  global.fetch = async () => { called = true; return Response.json(ALERT); };
  assert.deepEqual(await (await pending(get(''))).json(), { alert: null }, 'no session');
  assert.ok((await pending(get(SESSION, 'cross-site'))).status >= 400);
  assert.equal(called, false);
});

test('MAIR-773 the acknowledgement forwards the id, and an alert already read counts as read', async () => {
  let sent;
  global.fetch = async (url, init) => { sent = { url: String(url), method: init.method }; return new Response(null, { status: 204 }); };
  assert.equal((await acknowledge(post({ id: 12 }))).status, 204);
  assert.deepEqual(sent, { url: 'http://auth.example/api/v1/user/me/security-alert/12/acknowledge/', method: 'POST' });
  global.fetch = async () => new Response('Technical english refusal.', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  assert.equal((await acknowledge(post({ id: 12 }))).status, 204);
  // The contract types the success as any 2XX: a 200 is an acknowledgement too.
  global.fetch = async () => new Response(null, { status: 200 });
  assert.equal((await acknowledge(post({ id: 12 }))).status, 204);
});

test('MAIR-773 the acknowledgement refuses an invalid id, keeps the session refusal and hides an API failure', async () => {
  let called = false;
  global.fetch = async () => { called = true; return new Response(null, { status: 204 }); };
  for (const body of [{}, { id: 'x' }, { id: 0 }, { id: 1.5 }, 'not json']) {
    assert.equal((await acknowledge(post(body))).status, 400);
  }
  assert.equal((await acknowledge(post({ id: 12 }, ''))).status, 401);
  assert.equal(called, false);
  global.fetch = async () => new Response('Technical english refusal.', { status: 401, headers: { 'Content-Type': 'text/plain' } });
  assert.deepEqual([(await acknowledge(post({ id: 12 }))).status], [401]);
  global.fetch = async () => new Response('Technical english refusal.', { status: 500, headers: { 'Content-Type': 'text/plain' } });
  const failed = await acknowledge(post({ id: 12 }));
  assert.equal(failed.status, 502);
  assert.doesNotMatch((await failed.json()).message, /error/i);
  global.fetch = async () => { throw new TypeError('offline'); };
  assert.equal((await acknowledge(post({ id: 12 }))).status, 502);
});
