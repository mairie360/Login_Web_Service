const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');

const { configuredAuthApiUrl } = requireTs('src/lib/auth-api.ts');
const { proxyAuthApiRequest } = requireTs('src/lib/auth-api-proxy.ts');
const login = requireTs('src/app/api/auth/login/route.ts');
const changePassword = requireTs('src/app/api/auth/force-change-password/route.ts');
const originalFetch = global.fetch;
const originalUrls = { AUTH_API_URL: process.env.AUTH_API_URL, BFF_USER_API_URL: process.env.BFF_USER_API_URL, USER_BFF_URL: process.env.USER_BFF_URL };

afterEach(() => {
  global.fetch = originalFetch;
  for (const [name, value] of Object.entries(originalUrls)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const loginRequest = () => new NextRequest('http://localhost/api/auth/login', {
  method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'alice@example.test', password: 'fixture-password' }),
});
const changeRequest = () => new NextRequest('http://localhost/api/auth/force-change-password', {
  method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', cookie: 'passwordChangeToken=fixture-token' },
  body: JSON.stringify({ newPassword: 'fixture-password-new' }),
});

for (const [name, value] of [
  ['missing', undefined],
  ['empty', ''],
  ['malformed', 'not-a-url'],
  ['unsupported protocol', 'file:///tmp/auth'],
  ['embedded credentials', 'http://user:password@example.test'],
  ['query string', 'http://auth.example?token=example'],
  ['fragment', 'http://auth.example#fragment'],
]) {
  test(`${name} authentication API URL returns uncached 503 from every Login relay without an upstream call`, async () => {
    delete process.env.AUTH_API_URL;
    if (value !== undefined) process.env.AUTH_API_URL = value;
    global.fetch = async () => { throw new Error('must not be called'); };

    assert.equal(configuredAuthApiUrl(), '');
    const responses = [
      await proxyAuthApiRequest(new NextRequest('http://localhost/health'), { params: Promise.resolve({ path: ['health'] }) }),
      await login.POST(loginRequest()),
      await changePassword.POST(changeRequest()),
    ];
    for (const response of responses) {
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.ok(await response.json());
    }
  });
}

test('MAIR-1238 the former BFF User variables no longer configure the upstream', async () => {
  delete process.env.AUTH_API_URL;
  process.env.BFF_USER_API_URL = 'http://bff-user.example';
  process.env.USER_BFF_URL = 'http://bff-user.example';
  global.fetch = async () => { throw new Error('must not be called'); };

  assert.equal(configuredAuthApiUrl(), '');
  assert.equal((await login.POST(loginRequest())).status, 503);
});

test('MAIR-1238 a trailing slash of AUTH_API_URL is dropped before the API paths are appended', async () => {
  process.env.AUTH_API_URL = 'http://auth.example/';
  let called;
  global.fetch = async (url) => { called = String(url); return new Response('Invalid credentials', { status: 401 }); };

  assert.equal(configuredAuthApiUrl(), 'http://auth.example');
  assert.equal((await login.POST(loginRequest())).status, 401);
  assert.equal(called, 'http://auth.example/api/v1/auth/login');
});
