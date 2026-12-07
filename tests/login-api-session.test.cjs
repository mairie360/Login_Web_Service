const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const login = requireTs('src/app/api/auth/login/route.ts');
const { readAuthApiSession } = requireTs('src/lib/auth-api-session.ts');

// MAIR-1238: the authentication API hands the session over in the `Authorization` response header (access JWT) and in
// the body (`refresh_token`). The Login front is the only place that turns it into cookies: nothing the API sets or
// says reaches the browser as it is.
const originalFetch = global.fetch;
const original = Object.fromEntries(['AUTH_API_URL', 'NODE_ENV', 'COOKIE_DOMAIN', 'LOGIN_FRONT_URL'].map(key => [key, process.env[key]]));
beforeEach(() => { process.env.AUTH_API_URL = 'https://auth.example.test'; process.env.NODE_ENV = 'test'; delete process.env.COOKIE_DOMAIN; delete process.env.LOGIN_FRONT_URL; });
afterEach(() => { global.fetch = originalFetch; for (const [key, value] of Object.entries(original)) value === undefined ? delete process.env[key] : process.env[key] = value; });
const request = () => new NextRequest('https://login.example.test/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ email: 'fixture@example.test', password: 'fixture-password' }) });
const apiResponse = ({ status = 200, body = { refresh_token: 'api-refresh' }, authorization = 'Bearer api-access', cookies = [] } = {}) => {
  const headers = new Headers();
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  if (authorization) headers.set('authorization', authorization);
  return Response.json(body, { status, headers });
};

test('MAIR-1238 a sign-in of the API creates the shared frontend session without exposing any token', async () => {
  process.env.NODE_ENV = 'production'; process.env.COOKIE_DOMAIN = '.mairie.example';
  global.fetch = async () => apiResponse();
  const response = await login.POST(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  // MAIR-1287: host-only cookies, never on the parent domain.
  const a = response.cookies.get('__Host-accessToken'), r = response.cookies.get('__Secure-refreshToken');
  assert.equal(a.value, 'api-access'); assert.equal(r.value, 'api-refresh');
  assert.deepEqual({ domain: a.domain, path: a.path, httpOnly: a.httpOnly, secure: a.secure, sameSite: a.sameSite }, { domain: undefined, path: '/', httpOnly: true, secure: true, sameSite: 'strict' });
  assert.deepEqual({ domain: r.domain, path: r.path, httpOnly: r.httpOnly, secure: r.secure, sameSite: r.sameSite, maxAge: r.maxAge }, { domain: undefined, path: '/api', httpOnly: true, secure: true, sameSite: 'strict', maxAge: 2592000 });
  assert.equal(response.headers.get('authorization'), null); assert.equal(response.headers.get('cache-control'), 'no-store');
});
test('MAIR-1238 cookies set by the upstream are never adopted nor forwarded', async () => {
  global.fetch = async () => apiResponse({ cookies: ['accessToken=upstream-access; Path=/; HttpOnly', 'refreshToken=upstream-refresh; Path=/auth; HttpOnly', 'unrelated=not-a-session; Path=/'] });
  const response = await login.POST(request()); assert.equal(response.status, 200);
  assert.equal(response.cookies.get('accessToken').value, 'api-access'); assert.equal(response.cookies.get('refreshToken').value, 'api-refresh'); assert.equal(response.cookies.get('unrelated'), undefined);
});
test('MAIR-1238 upstream cookies alone, without the Authorization header and the body token, open no session', async () => {
  global.fetch = async () => apiResponse({ authorization: null, body: { message: 'Signed in' }, cookies: ['accessToken=upstream-access; Path=/; HttpOnly', 'refreshToken=upstream-refresh; Path=/auth; HttpOnly'] });
  const response = await login.POST(request()); assert.equal(response.status, 502); assert.equal(response.headers.get('set-cookie'), null);
  assert.doesNotMatch(JSON.stringify(await response.json()), /upstream-access|upstream-refresh/);
});
test('MAIR-1238 the passkey offer of a password sign-in is relayed, never a credential', async () => {
  global.fetch = async () => apiResponse({ body: { refresh_token: 'api-refresh', passkey_offer: { allowed: true, registered: false } } });
  const response = await login.POST(request()); assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, passkeyOffer: { allowed: true, registered: false } });
});
for (const [name, reply] of [
  ['no Authorization header', { authorization: null }],
  ['an Authorization header that is not a Bearer', { authorization: 'Basic YWxhZGRpbg==' }],
  ['an empty Bearer', { authorization: 'Bearer ' }],
  ['a Bearer with a space inside', { authorization: 'Bearer api access' }],
  ['a Bearer with a cookie separator', { authorization: 'Bearer api;access' }],
  ['no body', { body: null }],
  ['an empty body object', { body: {} }],
  ['a refresh token that is not a string', { body: { refresh_token: 42 } }],
  ['a refresh token with a line break', { body: { refresh_token: 'api\nrefresh' } }],
  ['a refresh token with a cookie separator', { body: { refresh_token: 'api;refresh' } }],
]) test(`MAIR-1238 ${name} never opens a partial session`, async () => {
  global.fetch = async () => apiResponse(reply);
  const response = await login.POST(request()); assert.equal(response.status, 502); assert.equal(response.headers.get('set-cookie'), null);
  assert.deepEqual(await response.json(), { message: 'Le service de connexion a renvoyé une réponse invalide.' });
});
test('MAIR-1238 the session reader takes the JWT of the header and the refresh token of the body only', () => {
  const read = (headers, body) => readAuthApiSession(new Response(null, { headers }), body);
  assert.deepEqual(read({ Authorization: 'Bearer a.b.c' }, { refresh_token: 'r' }), { accessToken: 'a.b.c', refreshToken: 'r' });
  assert.deepEqual(read({ authorization: 'bearer   a.b.c' }, { refresh_token: 'r', backup_codes: ['x'] }), { accessToken: 'a.b.c', refreshToken: 'r' });
  for (const body of [null, undefined, 'r', [], { refreshToken: 'r' }, { refresh_token: '' }]) assert.equal(read({ Authorization: 'Bearer a.b.c' }, body), null);
  assert.equal(read({}, { refresh_token: 'r' }), null);
});
test('MAIR-1238 the JWT expiry bounds the local access cookie', async () => {
  const token = `head.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 120 })).toString('base64url')}.signature`;
  global.fetch = async () => apiResponse({ authorization: `Bearer ${token}` });
  const response = await login.POST(request()); assert.equal(response.status, 200); assert.ok(response.cookies.get('accessToken').maxAge > 0 && response.cookies.get('accessToken').maxAge <= 120);
});
for (const status of [400, 401, 403, 429, 500, 503]) test(`MAIR-1238 a plain-text ${status} of the API opens no session and shows none of its text`, async () => {
  global.fetch = async () => new Response('Invalid credentials: technical detail', { status, headers: { 'Content-Type': 'text/plain', Authorization: 'Bearer api-access', 'Set-Cookie': 'accessToken=upstream-access; Path=/' } });
  const response = await login.POST(request()); assert.equal(response.status, status); assert.equal(response.headers.get('set-cookie'), null);
  assert.doesNotMatch(JSON.stringify(await response.json()), /technical detail|api-access/);
});
test('MAIR-1238 first connection keeps its one-time-token flow and ignores a premature session', async () => {
  global.fetch = async () => apiResponse({ status: 412, body: { token: 'one-time-token', refresh_token: 'api-refresh' } });
  const response = await login.POST(request()); assert.equal(response.status, 200); assert.equal((await response.json()).requiresPasswordChange, true); assert.equal(response.cookies.get('passwordChangeToken').value, 'one-time-token'); assert.equal(response.cookies.get('accessToken'), undefined); assert.equal(response.cookies.get('refreshToken'), undefined);
});
