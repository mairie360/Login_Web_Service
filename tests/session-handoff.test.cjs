// MAIR-1287: the session cookies are host-only, so Login hands its session over to the front with a one-time code.
const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { GET: handoff } = requireTs('src/app/api/auth/handoff/route.ts');
const { sessionHandoffPath } = requireTs('src/lib/session-handoff-path.ts');

const KEYS = ['LOGIN_FRONT_URL', 'AUTH_API_URL', 'NODE_ENV', 'COOKIE_DOMAIN', 'DASHBOARD_FRONT_URL', 'PROJECT_FRONT_URL', 'TRUST_INGRESS_IP_HEADERS'];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const originalFetch = global.fetch;
const CODE = 'A'.repeat(43);
const REFRESH = 'refresh-token-fixture';
let calls;
beforeEach(() => {
  calls = [];
  process.env.AUTH_API_URL = 'https://auth.example.test';
  process.env.NODE_ENV = 'production';
  process.env.COOKIE_DOMAIN = '.mairie.example';
  process.env.DASHBOARD_FRONT_URL = 'https://app.mairie.example/';
  process.env.PROJECT_FRONT_URL = 'https://app.mairie.example/projets';
  delete process.env.TRUST_INGRESS_IP_HEADERS;
  delete process.env.LOGIN_FRONT_URL;
});
afterEach(() => {
  global.fetch = originalFetch;
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
});

const request = (redirect, { cookie = `__Secure-refreshToken=${REFRESH}; __Host-accessToken=access`, site = 'same-origin' } = {}) =>
  new NextRequest(`https://login.mairie.example${sessionHandoffPath(redirect)}`, {
    headers: { cookie, 'sec-fetch-site': site, 'user-agent': 'Fixture browser' },
  });
const answer = (status, body) => { global.fetch = async (url, init) => { calls.push({ url: String(url), init }); return Response.json(body, { status }); }; };
const cleared = (response) => response.headers.getSetCookie().filter((line) => /Max-Age=0/i.test(line)).map((line) => line.split('=')[0]);

test('MAIR-1287 a signed-in agent is sent to the front with a one-time code and Login drops its own session', async () => {
  answer(201, { code: CODE, expires_in: 60 });
  const response = await handoff(request('https://app.mairie.example/projets?view=board'));
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin + location.pathname, 'https://app.mairie.example/api/auth/handoff');
  assert.equal(location.searchParams.get('code'), CODE);
  assert.equal(location.searchParams.get('next'), '/projets?view=board');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://auth.example.test/api/v1/auth/session/handoff');
  assert.deepEqual(JSON.parse(calls[0].init.body), { refresh_token: REFRESH });
  assert.equal(calls[0].init.headers['User-Agent'] ?? calls[0].init.headers['user-agent'], 'Fixture browser');
  assert.ok(cleared(response).includes('__Host-accessToken'));
  assert.ok(cleared(response).includes('__Secure-refreshToken'));
});

test('MAIR-1287 the session is never handed over to an unknown origin', async () => {
  answer(201, { code: CODE, expires_in: 60 });
  const response = await handoff(request('https://evil.example/steal'));
  assert.equal(response.status, 303);
  // Unknown destination: the default front is used instead.
  assert.equal(new URL(response.headers.get('location')).origin, 'https://app.mairie.example');
});

test('MAIR-1287 only a navigation from the Login page itself starts a handoff', async () => {
  answer(201, { code: CODE, expires_in: 60 });
  for (const site of ['cross-site', 'same-site', 'none']) {
    // eslint-disable-next-line no-await-in-loop -- one request per header value, in order
    const response = await handoff(request('https://app.mairie.example/', { site }));
    assert.equal(response.status, 403, site);
  }
  assert.equal(calls.length, 0);
});

test('MAIR-1287 without a session the agent goes to the front, which asks for a sign-in if needed', async () => {
  answer(201, { code: CODE, expires_in: 60 });
  const response = await handoff(request('https://app.mairie.example/', { cookie: '' }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'https://app.mairie.example/');
  assert.equal(calls.length, 0);
});

test('MAIR-1287 an ended or renewed session goes back to the sign-in, towards the same front', async () => {
  for (const status of [401, 409]) {
    answer(status, {});
    // eslint-disable-next-line no-await-in-loop -- one upstream answer per case, in order
    const response = await handoff(request('https://app.mairie.example/projets'));
    assert.equal(response.status, 303, String(status));
    const location = new URL(response.headers.get('location'));
    assert.equal(location.origin + location.pathname, 'https://login.mairie.example/');
    assert.equal(location.searchParams.get('redirect'), 'https://app.mairie.example/projets');
    assert.ok(cleared(response).includes('__Host-accessToken'));
  }
});

test('MAIR-1287 a limit or an unavailable authentication API keeps the session and answers in French', async () => {
  answer(429, {});
  const limited = await handoff(request('https://app.mairie.example/'));
  assert.equal(limited.status, 429);
  assert.match(await limited.text(), /Trop de tentatives/);
  answer(503, {});
  const unavailable = await handoff(request('https://app.mairie.example/'));
  assert.equal(unavailable.status, 503);
  assert.deepEqual(cleared(unavailable), []);
  delete process.env.AUTH_API_URL;
  calls = [];
  assert.equal((await handoff(request('https://app.mairie.example/'))).status, 503);
  assert.equal(calls.length, 0);
});

test('MAIR-1287 a refresh token in the plain shared cookie is not Login\'s session in production', async () => {
  answer(201, { code: CODE, expires_in: 60 });
  const response = await handoff(request('https://app.mairie.example/', { cookie: `refreshToken=${REFRESH}` }));
  assert.equal(response.headers.get('location'), 'https://app.mairie.example/');
  assert.equal(calls.length, 0);
});

test('MAIR-1287 behind the ingress the sign-in is the public Login URL, not the internal host', async () => {
  process.env.LOGIN_FRONT_URL = 'https://connexion.mairie.example/';
  answer(401, {});
  const response = await handoff(request('https://app.mairie.example/'));
  assert.equal(new URL(response.headers.get('location')).origin, 'https://connexion.mairie.example');
});

test('MAIR-1287 a front served over http (local stacks) still receives the code', async () => {
  process.env.DASHBOARD_FRONT_URL = 'http://dashboard.e2e.invalid/';
  answer(201, { code: CODE, expires_in: 60 });
  const response = await handoff(request('http://dashboard.e2e.invalid/'));
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get('location'));
  assert.equal(location.origin + location.pathname, 'http://dashboard.e2e.invalid/api/auth/handoff');
  assert.equal(location.searchParams.get('next'), '/');
});
