// MAIR-1512: the link of the e-mail change confirmation (`/confirm-email?token=…`) and its route to
// `POST /api/v1/auth/confirm_email`. The token works once: every refusal must say what the agent can still do.
const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { POST } = requireTs('src/app/api/auth/confirm-email/route.ts');
const { confirmEmailFailure } = requireTs('src/lib/email-confirmation.ts');

const saved = Object.fromEntries(['AUTH_API_URL', 'LOGIN_FRONT_URL', 'TRUST_INGRESS_IP_HEADERS'].map(key => [key, process.env[key]]));
const realFetch = global.fetch;
const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'];
const realConsole = Object.fromEntries(consoleMethods.map(name => [name, console[name]]));
const token = '00000000-0000-4000-8000-000000000003';
let calls;
let logged;
beforeEach(() => {
  process.env.AUTH_API_URL = 'https://auth.example.test';
  process.env.LOGIN_FRONT_URL = 'https://login.example.test';
  delete process.env.TRUST_INGRESS_IP_HEADERS;
  calls = []; logged = [];
  for (const name of consoleMethods) console[name] = (...args) => logged.push(args.map(String).join(' '));
});
afterEach(() => {
  global.fetch = realFetch;
  Object.assign(console, realConsole);
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
});
const answer = make => { global.fetch = async (url, init) => { calls.push({ url, init }); return make(); }; };
const confirm = (body = { token }, headers = {}) => POST(new NextRequest('https://login.example.test/api/auth/confirm-email', {
  method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', origin: 'https://login.example.test', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
}));

test('MAIR-1512 the confirmation sends the token alone, in the body, and leaves the cookies as they are', async () => {
  answer(() => new Response(null, { status: 200, headers: { 'set-cookie': 'accessToken=untrusted; Path=/' } }));
  const result = await confirm({ token, email: 'must-not-forward@example.test' }, { cookie: 'accessToken=open-session' });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { success: true });
  assert.equal(result.headers.get('set-cookie'), null);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://auth.example.test/api/v1/auth/confirm_email');
  assert.deepEqual(JSON.parse(calls[0].init.body), { token });
  assert.doesNotMatch(JSON.stringify(calls[0].init.headers), /open-session/);
});

test('MAIR-1512 a missing or malformed token, or a body that is not JSON, never reaches the API', async () => {
  answer(() => new Response(null));
  for (const body of [null, [], {}, 'not json', { token: '' }, { token: 42 }, { token: 'not-a-uuid' }, { token: `${token}0` }]) {
    const result = await confirm(body);
    assert.equal(result.status, 400);
    assert.equal(result.headers.get('cache-control'), 'no-store');
  }
  assert.equal(calls.length, 0);
});

for (const [status, message, description] of [
  [400, 'Lien expiré ou déjà utilisé.', /refaites la demande depuis Paramètres/],
  [401, 'Lien expiré ou déjà utilisé.', /connectez-vous avec votre nouvelle adresse.*refaites la demande depuis Paramètres/],
  [409, 'Adresse e-mail déjà utilisée.', /Un autre compte.*autre adresse depuis Paramètres/],
  [500, 'La confirmation n’a pas abouti.', /Réessayez/],
]) test(`MAIR-1512 a ${status} of the API keeps its status and gets its own French message, without the API's text`, async () => {
  answer(() => new Response(`upstream detail ${token}`, { status, headers: { 'content-type': 'text/plain', 'set-cookie': 'accessToken=untrusted; Path=/' } }));
  const result = await confirm();
  assert.equal(result.status, status);
  const body = await result.json();
  assert.equal(body.message, message);
  assert.match(body.description, description);
  assert.doesNotMatch(JSON.stringify(body), /upstream detail/);
  assert.equal(result.headers.get('set-cookie'), null);
  assert.deepEqual(logged, []);
});

test('MAIR-1512 a 429 keeps the Retry-After of the API', async () => {
  answer(() => new Response('Too many requests, please try again later.', { status: 429, headers: { 'retry-after': '840' } }));
  const result = await confirm();
  assert.equal(result.status, 429);
  assert.equal(result.headers.get('retry-after'), '840');
  assert.deepEqual(await result.json(), { message: 'Trop de tentatives.', retryAfter: 840 });
});

test('MAIR-1512 an absent configuration, a timeout and a network failure are controlled, and nothing is logged', async () => {
  delete process.env.AUTH_API_URL;
  assert.equal((await confirm()).status, 503);
  process.env.AUTH_API_URL = 'https://auth.example.test';
  for (const [name, status] of [['TimeoutError', 504], ['TypeError', 502]]) {
    global.fetch = async () => { throw Object.assign(new Error(`failed for ${token}`), { name }); };
    const result = await confirm();
    assert.equal(result.status, status);
    const body = await result.json();
    assert.equal(body.message, 'La confirmation n’a pas abouti.');
    assert.doesNotMatch(JSON.stringify(body), new RegExp(token));
  }
  assert.deepEqual(logged, []);
});

test('MAIR-1512 the client address reaches the API, which rate limits per address, only behind a trusted ingress', async () => {
  answer(() => new Response(null));
  await confirm(undefined, { 'x-forwarded-for': '203.0.113.7' });
  process.env.TRUST_INGRESS_IP_HEADERS = 'true';
  await confirm(undefined, { 'x-forwarded-for': '203.0.113.7' });
  assert.deepEqual(calls.map(({ init }) => init.headers['x-forwarded-for']), [undefined, '203.0.113.7']);
});

test('MAIR-1512 only a failure that may leave the link valid offers another try, and the delay is in minutes', () => {
  assert.deepEqual([400, 401, 409, 429, 500, 502, 503, 504].map(status => confirmEmailFailure(status).retryable), [false, false, false, true, true, true, true, true]);
  for (const [seconds, text] of [[undefined, 'quelques minutes'], [30, 'une minute'], [61, '2 minutes'], [840, '14 minutes']]) {
    assert.match(confirmEmailFailure(429, seconds).description, new RegExp(`dans ${text}\\.$`));
  }
  // The API spends the token before it writes: neither a failure nor the 401 or 429 that may follow says that
  // the address or the link is untouched.
  for (const status of [401, 429, 500, 504]) assert.doesNotMatch(confirmEmailFailure(status).description, /pas changé|pas été utilisé/);
});
