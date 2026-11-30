const assert = require('node:assert/strict');
const path = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { OpenApiContract } = require('./support/openapi-contract.cjs');
const { POST } = requireTs('src/app/api/auth/logout/route.ts');

// The Login front is the owner of the shared session: its logout ends the session at the authentication API
// (`POST /api/v1/auth/logout`, the refresh token alone, `204`) and expires both shared cookies.
const contract = OpenApiContract.load(path.join(__dirname, '..', 'contracts', 'openapi.json'));
const keys = ['COOKIE_DOMAIN', 'NODE_ENV', 'LOGIN_FRONT_URL', 'AUTH_API_URL'];
const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
const realFetch = global.fetch;
let calls;
beforeEach(() => {
  process.env.COOKIE_DOMAIN = '.dev.mairie360-eip.fr';
  process.env.NODE_ENV = 'production';
  process.env.LOGIN_FRONT_URL = 'https://login.dev.mairie360-eip.fr/';
  process.env.AUTH_API_URL = 'https://auth.example.test';
  calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, init });
    assert.deepEqual(contract.validate(contract.schema('LogoutView'), JSON.parse(init.body)), []);
    return new Response(null, { status: 204 });
  };
});
afterEach(() => { global.fetch = realFetch; for (const [k,v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v; });
const request = (headers = {}) => new NextRequest('https://login.dev.mairie360-eip.fr/api/auth/logout', {
  method: 'POST', headers: { origin: 'https://login.dev.mairie360-eip.fr', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', cookie: 'accessToken=disposable-access; refreshToken=disposable-refresh', ...headers }, body: '{}',
});
const jwt = seconds => 'h.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds })).toString('base64url') + '.s';

test('MAIR-1238 the session ended at the authentication API expires both shared cookies with their exact domain and paths', async () => {
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).session_revoked, true);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  for (const [name,cookiePath] of [['accessToken','/'],['refreshToken','/api']]) {
    const cookie = response.cookies.get(name);
    assert.deepEqual({ value: cookie.value, domain: cookie.domain, path: cookie.path, maxAge: cookie.maxAge, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, secure: cookie.secure }, {
      value: '', domain: '.dev.mairie360-eip.fr', path: cookiePath, maxAge: 0, httpOnly: true, sameSite: 'strict', secure: true,
    });
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://auth.example.test/api/v1/auth/logout');
  assert.equal(calls[0].init.method, 'POST');
  // The route takes the refresh token only: neither the access JWT nor the browser cookies are sent.
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), null);
  assert.equal(new Headers(calls[0].init.headers).get('cookie'), null);
  assert.deepEqual(JSON.parse(calls[0].init.body), { refresh_token: 'disposable-refresh' });
});

test('cross-site, foreign and missing origin metadata cannot revoke or clear cookies', async () => {
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://untrusted.example' }, { origin: '' }]) {
    const response = await POST(request(headers)); assert.equal(response.status, 403); assert.equal(response.headers.get('set-cookie'), null);
  }
  assert.equal(calls.length, 0);
});

test('production fails closed if the shared cookie domain is unavailable', async () => {
  delete process.env.COOKIE_DOMAIN;
  const response = await POST(request());assert.equal(response.status, 503);assert.equal(response.headers.get('set-cookie'), null);assert.equal(calls.length, 0);
});

test('MAIR-1238 a missing authentication API URL fails closed without clearing the cookies', async () => {
  delete process.env.AUTH_API_URL;
  const response = await POST(request());assert.equal(response.status, 503);assert.equal(response.headers.get('set-cookie'), null);assert.equal(calls.length, 0);
});

for (const status of [400, 429, 503]) test(`MAIR-1238 a ${status} of the API preserves the cookies and the refusal for an explicit retry`, async () => {
  global.fetch = async () => new Response('Disposable refusal', { status, headers: { 'Content-Type': 'text/plain' } });
  const response = await POST(request());assert.equal(response.status,status);assert.equal(response.headers.get('set-cookie'),null);
  assert.doesNotMatch(JSON.stringify(await response.json()), /Disposable refusal/);
});

test('MAIR-1238 an unreachable API is a controlled 502 that keeps the session', async () => {
  global.fetch = async () => { throw new TypeError('connection refused'); };
  const response = await POST(request());assert.equal(response.status,502);assert.equal(response.headers.get('set-cookie'),null);
});

test('MAIR-1238 an expired access JWT is not renewed first: the refresh token alone ends the session', async () => {
  const response = await POST(request({ cookie: `accessToken=${jwt(-10)}; refreshToken=disposable-refresh` }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).session_revoked, true);
  assert.deepEqual(calls.map(call => call.url), ['https://auth.example.test/api/v1/auth/logout']);
  assert.equal(response.cookies.get('refreshToken').maxAge, 0);
});

test('MAIR-1238 without a refresh cookie the cookies are cleared and the revocation is not claimed', async () => {
  const response = await POST(request({ cookie: 'accessToken=disposable-access' }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).session_revoked, false);
  assert.equal(response.cookies.get('accessToken').maxAge, 0);
  assert.equal(calls.length, 0);
});
