// MAIR-811 F8: the passkey creation of the agent who just signed in with a password, and the name kept afterwards.
const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { POST: options } = requireTs('src/app/api/passkeys/options/route.ts');
const { POST: register } = requireTs('src/app/api/passkeys/route.ts');
const { POST: rename } = requireTs('src/app/api/passkeys/name/route.ts');
const { readPasskeyOffer } = requireTs('src/lib/passkey-offer.ts');
const originalFetch = global.fetch;
const originalApiUrl = process.env.AUTH_API_URL;
beforeEach(() => { process.env.AUTH_API_URL = 'http://auth.example'; });
afterEach(() => {
  global.fetch = originalFetch;
  if (originalApiUrl === undefined) delete process.env.AUTH_API_URL; else process.env.AUTH_API_URL = originalApiUrl;
});

const SESSION = 'accessToken=access-fixture';
const post = (url, body, cookie = SESSION, site = 'same-origin') => new NextRequest(`http://localhost${url}`, {
  method: 'POST',
  headers: { 'Sec-Fetch-Site': site, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { cookie } : {}) },
  ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
});
const PROOF = { currentPassword: 'Signed-in-password-1' };
const CREDENTIAL = { id: 'cred', rawId: 'AQ', type: 'public-key', response: { attestationObject: 'Ag', clientDataJSON: 'Aw' } };
// The API refuses in text/plain, with a technical English text the interface never shows.
const apiError = (status, text = 'Technical english refusal.', extra = {}) => new Response(text, { status, ...extra, headers: { 'Content-Type': 'text/plain', ...extra.headers } });

test('MAIR-811 the password sign-ins pass the passkey offer only when it is two booleans', () => {
  assert.deepEqual(readPasskeyOffer({ message: 'ok', passkey_offer: { allowed: true, registered: false } }), { allowed: true, registered: false });
  for (const body of [null, 'x', {}, { passkey_offer: null }, { passkey_offer: { allowed: 'yes', registered: false } }, { passkey_offer: { allowed: true } }]) {
    assert.equal(readPasskeyOffer(body), undefined);
  }
});

test('MAIR-811 options: the session of the cookie goes as a Bearer to the API, only the options come back', async () => {
  let sent;
  global.fetch = async (url, init) => { sent = { url: String(url), method: init.method, auth: init.headers.Authorization, body: JSON.parse(init.body) }; return Response.json({ options: { publicKey: { challenge: 'AQID' } }, extra: 'dropped' }); };
  const result = await options(post('/api/passkeys/options', PROOF));
  assert.deepEqual(sent, { url: 'http://auth.example/api/v1/user/me/passkeys/options/', method: 'POST', auth: 'Bearer access-fixture', body: { current_password: 'Signed-in-password-1' } });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { options: { publicKey: { challenge: 'AQID' } } });
  assert.equal(result.headers.get('cache-control'), 'no-store');
});

test('MAIR-1286 options: the proof is measured in code points, as the sign-in contract measures the password', async () => {
  let calls = 0;
  global.fetch = async () => { calls += 1; return Response.json({ options: { publicKey: { challenge: 'AQID' } } }); };
  // 130 code points, 260 UTF-16 units: a password the sign-in accepts is a valid proof.
  const astral = '😀'.repeat(130);
  assert.equal((await options(post('/api/passkeys/options', { currentPassword: astral }))).status, 200);
  const tooLong = await options(post('/api/passkeys/options', { currentPassword: '😀'.repeat(256) }));
  assert.deepEqual([tooLong.status, (await tooLong.json()).reason], [400, 'proof']);
  assert.equal(calls, 1);
});

test('MAIR-811 options: no session, no API or a cross-site request never reaches the API', async () => {
  let called = false;
  global.fetch = async () => { called = true; return Response.json({}); };
  const none = await options(post('/api/passkeys/options', PROOF, ''));
  assert.deepEqual([none.status, (await none.json()).reason], [401, 'session']);
  assert.ok((await options(post('/api/passkeys/options', PROOF, SESSION, 'cross-site'))).status >= 400);
  delete process.env.AUTH_API_URL;
  assert.equal((await options(post('/api/passkeys/options', PROOF))).status, 503);
  assert.equal(called, false);
});

test('MAIR-811 options and creation: the refusals of the API keep their status with a French message', async () => {
  const reasons = { 401: 'session', 403: 'not-accepted', 409: 'already-registered', 503: 'unavailable' };
  for (const status of [401, 403, 409, 429, 500, 503]) {
    global.fetch = async () => apiError(status, undefined, status === 429 ? { headers: { 'Retry-After': '9' } } : {});
    for (const result of [await options(post('/api/passkeys/options', PROOF)), await register(post('/api/passkeys', { label: 'x', credential: CREDENTIAL }))]) {
      const body = await result.json();
      assert.equal(result.status, status);
      assert.doesNotMatch(body.message, /Upstream|error/i);
      if (reasons[status]) assert.equal(body.reason, reasons[status]);
      if (status === 429) assert.equal(body.retryAfter, 9);
    }
  }
  global.fetch = async () => Response.json({});
  assert.equal((await options(post('/api/passkeys/options', PROOF))).status, 502, 'an answer without options');
});

test('MAIR-1286 options: a session alone never starts a passkey registration', async () => {
  let called = false;
  global.fetch = async () => { called = true; return Response.json({ options: {} }); };
  for (const body of [undefined, {}, { currentPassword: '' }, { currentPassword: 42 }, { currentPassword: 'x'.repeat(256) }, 'not json']) {
    // eslint-disable-next-line no-await-in-loop -- one request per refused body, in order
    const result = await options(post('/api/passkeys/options', body));
    assert.ok([400, 415].includes(result.status), JSON.stringify(body));
  }
  assert.equal(called, false);
});

test('MAIR-1286 options: a password the API refuses is told apart from passkeys not accepted', async () => {
  global.fetch = async () => apiError(422, 'The current password or the code is incorrect.');
  const refused = await options(post('/api/passkeys/options', PROOF));
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { message: 'Le mot de passe n’a pas pu être vérifié.', reason: 'proof' });
  global.fetch = async () => apiError(403, 'Passkeys are not allowed on this instance.');
  assert.equal((await (await options(post('/api/passkeys/options', PROOF))).json()).reason, 'not-accepted');
});

test('MAIR-811 creation: the provisional name and the browser answer go to the API, the id and the manager come back', async () => {
  let sent;
  global.fetch = async (url, init) => {
    sent = { url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) };
    return Response.json({ id: 7, label: 'Passkey Mairie 360', provider: 'Gestionnaire de mots de passe Google', created_at: 'x', last_used_at: null }, { status: 201 });
  };
  const result = await register(post('/api/passkeys', { label: '  Passkey Mairie 360 ', credential: CREDENTIAL }));
  assert.deepEqual(sent, { url: 'http://auth.example/api/v1/user/me/passkeys/', auth: 'Bearer access-fixture', body: { label: 'Passkey Mairie 360', credential: CREDENTIAL } });
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), { id: 7, label: 'Passkey Mairie 360', provider: 'Gestionnaire de mots de passe Google' });

  global.fetch = async () => Response.json({ id: 8, label: 'x', provider: null }, { status: 201 });
  assert.equal((await (await register(post('/api/passkeys', { label: 'x', credential: CREDENTIAL }))).json()).provider, null);
  global.fetch = async () => apiError(400);
  const refused = await register(post('/api/passkeys', { label: 'x', credential: CREDENTIAL }));
  assert.deepEqual([refused.status, (await refused.json()).reason], [400, 'refused']);
  global.fetch = async () => Response.json({ label: 'x' }, { status: 201 });
  assert.equal((await register(post('/api/passkeys', { label: 'x', credential: CREDENTIAL }))).status, 502, 'an answer without id');
});

test('MAIR-811 creation: an invalid body is refused before the API', async () => {
  let called = false;
  global.fetch = async () => { called = true; return Response.json({}); };
  for (const body of ['{', [], { credential: CREDENTIAL }, { label: '  ', credential: CREDENTIAL }, { label: 'x'.repeat(101), credential: CREDENTIAL }, { label: 'x' }, { label: 'x', credential: [] }]) {
    assert.equal((await register(post('/api/passkeys', body))).status, 400, JSON.stringify(body));
  }
  assert.equal((await register(post('/api/passkeys', { label: 'x', credential: CREDENTIAL }, ''))).status, 401);
  assert.equal(called, false);
});

test('MAIR-811 name: the name the agent keeps goes to the API as a PATCH of the passkey', async () => {
  let sent;
  global.fetch = async (url, init) => { sent = { url: String(url), method: init.method, auth: init.headers.Authorization, body: JSON.parse(init.body) }; return Response.json({ id: 7, label: 'Ordinateur de la mairie', provider: null, created_at: 'x', last_used_at: null }); };
  const result = await rename(post('/api/passkeys/name', { id: 7, label: ' Ordinateur de la mairie ' }));
  assert.deepEqual(sent, { url: 'http://auth.example/api/v1/user/me/passkeys/7/', method: 'PATCH', auth: 'Bearer access-fixture', body: { label: 'Ordinateur de la mairie' } });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { label: 'Ordinateur de la mairie' });
});

test('MAIR-811 name: invalid id or name, no session and the refusals of the API', async () => {
  let called = false;
  global.fetch = async () => { called = true; return Response.json({}); };
  for (const body of ['{', { label: 'x' }, { id: '7', label: 'x' }, { id: 0, label: 'x' }, { id: 1.5, label: 'x' }, { id: 2147483648, label: 'x' }]) {
    assert.equal((await rename(post('/api/passkeys/name', body))).status, 400, JSON.stringify(body));
  }
  const blank = await rename(post('/api/passkeys/name', { id: 7, label: ' ' }));
  assert.deepEqual([blank.status, (await blank.json()).reason], [400, 'label']);
  assert.equal((await rename(post('/api/passkeys/name', { id: 7, label: 'x' }, ''))).status, 401);
  assert.equal(called, false);

  global.fetch = async () => apiError(404);
  const gone = await rename(post('/api/passkeys/name', { id: 7, label: 'x' }));
  assert.deepEqual([gone.status, (await gone.json()).reason], [404, 'not-found']);
  global.fetch = async () => apiError(502);
  assert.match((await (await rename(post('/api/passkeys/name', { id: 7, label: 'x' }))).json()).message, /indisponible/);
  global.fetch = async () => { throw new TypeError('fetch failed'); };
  assert.equal((await rename(post('/api/passkeys/name', { id: 7, label: 'x' }))).status, 502);
});
