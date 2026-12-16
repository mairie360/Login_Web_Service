const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { POST: forgotPassword } = requireTs('src/app/api/auth/forgot-password/route.ts');
const { POST: resetPassword } = requireTs('src/app/api/auth/reset-password/route.ts');
const handlers = { forgot_password: forgotPassword, reset_password: resetPassword };
const saved = Object.fromEntries(['AUTH_API_URL', 'LOGIN_FRONT_URL', 'NODE_ENV', 'COOKIE_DOMAIN', 'TRUST_INGRESS_IP_HEADERS'].map(key => [key, process.env[key]]));
const realFetch = global.fetch;
const token = '94a0c99b-e39c-4a8e-96e8-1c8caad20cab';
const valid = { token, newPassword: 'updated-password' };
let calls;
beforeEach(() => {
  process.env.AUTH_API_URL = 'https://auth.example.test';
  process.env.LOGIN_FRONT_URL = 'https://login.example.test';
  process.env.NODE_ENV = 'test';
  delete process.env.COOKIE_DOMAIN;
  calls = [];
  global.fetch = async (url, init) => { calls.push({ url, init }); return new Response(null); };
});
afterEach(() => {
  global.fetch = realFetch;
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
});
const request = (action, body, headers = {}) => new NextRequest(`https://login.example.test${action.startsWith('/') ? action : `/api/auth/${action.replace('_', '-')}`}`, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', origin: 'https://login.example.test', ...headers }, body: JSON.stringify(body) });
const handle = (action, body, headers) => handlers[action](request(action, body, headers));
const jwt = (seconds) => `head.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds })).toString('base64url')}.signature`;
// What the API answers a reset: the access JWT in `Authorization`, the refresh token in the body.
const session = (authorization = 'Bearer fixture-access', body = { refresh_token: 'fixture-refresh' }, status = 200) =>
  Response.json(body, { status, headers: authorization ? { authorization } : {} });

test('forgot password forwards only the email and returns a neutral message for the published empty response', async () => {
  const result = await handle('forgot_password', { email: ' agent@example.test ', token: 'must-not-forward' });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { success: true, message: 'Si un compte existe pour cette adresse, un lien de réinitialisation vient d’être envoyé.' });
  assert.equal(calls[0].url, 'https://auth.example.test/api/v1/auth/forgot_password');
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: 'agent@example.test' });
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(result.headers.get('set-cookie'), null);
});
test('reset consumes the session of the API without exposing credentials and preserves frontend scopes', async () => {
  process.env.NODE_ENV = 'production'; process.env.COOKIE_DOMAIN = '.mairie.example';
  const access = jwt(90);
  global.fetch = async (url, init) => { calls.push({ url, init }); return session(`Bearer ${access}`); };
  const result = await handle('reset_password', valid, { 'user-agent': 'Fixture browser' });
  assert.equal(result.status, 200); assert.deepEqual(await result.json(), { success: true });
  assert.equal(calls[0].url, 'https://auth.example.test/api/v1/auth/reset_password');
  assert.deepEqual(JSON.parse(calls[0].init.body), { token, new_password: 'updated-password', device_info: 'Fixture browser' });
  // MAIR-1287: host-only cookies on the Login host.
  assert.equal(result.cookies.get('__Host-accessToken').value, access);
  assert.equal(result.cookies.get('__Secure-refreshToken').value, 'fixture-refresh');
  for (const name of ['__Host-accessToken', '__Secure-refreshToken']) {
    const cookie = result.cookies.get(name);
    assert.equal(cookie.domain, undefined); assert.equal(cookie.secure, true); assert.equal(cookie.httpOnly, true); assert.equal(cookie.sameSite, 'strict');
  }
  assert.equal(result.cookies.get('__Host-accessToken').path, '/'); assert.ok(result.cookies.get('__Host-accessToken').maxAge <= 90);
  assert.equal(result.cookies.get('__Secure-refreshToken').path, '/api'); assert.equal(result.headers.get('cache-control'), 'no-store');
});
for (const action of ['forgot_password', 'reset_password']) {
  test(action + ' requires same-origin JSON before parsing or forwarding credentials', async () => {
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://evil.test' }, { 'sec-fetch-site': '' }]) {
      const result = await handle(action, valid, headers); assert.equal(result.status, 403); assert.equal(result.headers.get('set-cookie'), null);
    }
    const result = await handle(action, valid, { 'content-type': 'text/plain' }); assert.equal(result.status, 415);
    assert.equal(calls.length, 0);
  });
  test(action + ' handles malformed and non-object JSON before the API', async () => {
    for (const body of [null, [], {}, 'text', 42]) {
      const result = await handle(action, body); assert.equal(result.status, 400); assert.equal(result.headers.get('cache-control'), 'no-store');
    }
    const req = request(action, {}); req.json = async () => { throw new SyntaxError('invalid'); };
    assert.equal((await handlers[action](req)).status, 400);
    assert.equal(calls.length, 0);
  });
  test(action + ' fails closed on absent configuration and transport failures', async () => {
    const body = action === 'forgot_password' ? { email: 'agent@example.test' } : valid;
    delete process.env.AUTH_API_URL;
    assert.equal((await handle(action, body)).status, 503); assert.equal(calls.length, 0);
    process.env.AUTH_API_URL = 'https://auth.example.test';
    for (const [name, status] of [['TimeoutError', 504], ['TypeError', 502]]) {
      global.fetch = async () => { throw Object.assign(new Error('secret-sensitive-detail'), { name }); };
      const result = await handle(action, body); assert.equal(result.status, status); assert.equal(result.headers.get('set-cookie'), null); assert.doesNotMatch(JSON.stringify(await result.json()), /secret-sensitive-detail/);
    }
  });
}
test('invalid reset tokens and password boundaries never reach the API', async () => {
  for (const body of [{ ...valid, token: '' }, { ...valid, token: 'not-a-uuid' }, { ...valid, newPassword: 'short' }, { ...valid, newPassword: 'a'.repeat(256) }]) assert.equal((await handle('reset_password', body)).status, 400);
  assert.equal(calls.length, 0);
});
test('expired or reused reset tokens produce a safe retry message without setting any cookie', async () => {
  global.fetch = async () => new Response('Invalid or expired token ' + token, { status: 401, headers: { 'content-type': 'text/plain', 'set-cookie': 'accessToken=untrusted; Path=/' } });
  const result = await handle('reset_password', valid);
  assert.equal(result.status, 401); assert.match((await result.json()).message, /^Lien invalide ou expiré\. Demandez un nouveau lien pour continuer\.$/); assert.equal(result.headers.get('set-cookie'), null);
});
// MAIR-1417: the API refuses a password used recently with a 409 `password_reused` and does not spend the token.
test('MAIR-1417 a reused password is refused with its own message, keeps the reset token usable and sets no cookie', async () => {
  global.fetch = async (url, init) => { calls.push({ url, init }); return new Response('password_reused: this password was used recently, choose a new one.', { status: 409, headers: { 'content-type': 'text/plain; charset=utf-8' } }); };
  const result = await handle('reset_password', valid);
  assert.equal(result.status, 409);
  assert.deepEqual(await result.json(), { message: 'Ce mot de passe a déjà été utilisé, choisissez-en un nouveau.' });
  assert.equal(result.headers.get('set-cookie'), null);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  // The same link works again with another password.
  global.fetch = async (url, init) => { calls.push({ url, init }); return session(`Bearer ${jwt(90)}`); };
  const retried = await handle('reset_password', { ...valid, newPassword: 'another-updated-password' });
  assert.equal(retried.status, 200);
  assert.deepEqual(calls.map(call => JSON.parse(call.init.body).token), [token, token]);
});
for (const [status, body, message] of [
  [409, '', 'Le mot de passe n’a pas pu être modifié. Veuillez réessayer.'],
  [400, 'Invalid `new_password`: must not be a common password', 'Ce mot de passe n’est pas accepté : utilisez au moins 12 caractères, évitez les mots de passe courants et n’y mettez ni votre adresse e-mail, ni votre prénom, ni votre nom.'],
  [401, 'password_reused: not a 409', 'Lien invalide ou expiré. Demandez un nouveau lien pour continuer.'],
]) test(`MAIR-1417 a ${status} that is not password_reused keeps its former message`, async () => {
  global.fetch = async () => new Response(body, { status, headers: { 'content-type': 'text/plain' } });
  const result = await handle('reset_password', valid);
  assert.equal(result.status, status);
  assert.deepEqual(await result.json(), { message });
});
for (const [name, authorization, body, status] of [
  ['missing session', null, {}], ['partial session', 'Bearer partial', {}],
  ['invalid response', null, { refresh_token: 'fixture-refresh' }], ['expired session', `Bearer ${jwt(-10)}`, { refresh_token: 'fixture-refresh' }],
  ['a 202 that is not a second-factor answer', null, { status: 'other', token: 'login-token' }, 202],
  ['a second-factor body on a 200', null, { status: '2fa_required', token: 'login-token' }, 200],
]) test(name + ' cannot report reset success', async () => {
  global.fetch = async () => session(authorization, body, status);
  const result = await handle('reset_password', valid); assert.equal(result.status, 502); assert.equal(result.headers.get('set-cookie'), null);
});
// The API has already changed the password when it answers 202: reporting a failure would leave the agent with a
// spent link and a wrong message.
for (const status of ['2fa_required', '2fa_setup_required']) {
  test(`MAIR-1238 a reset answered 202 ${status} succeeds without a session and asks for a sign-in`, async () => {
    global.fetch = async (url, init) => { calls.push({ url, init }); return session(null, { status, token: 'login-token-fixture', policy: { totp_allowed: true, passkey_allowed: false, backup_codes_allowed: true } }, 202); };
    const result = await handle('reset_password', valid);
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.deepEqual(body, { success: true, signInRequired: true });
    assert.equal(result.headers.get('cache-control'), 'no-store');
    // No session, and the login token of the API stays on the server: neither a cookie nor the body carries it.
    assert.equal(result.headers.get('set-cookie'), null);
    assert.doesNotMatch(JSON.stringify(body), /login-token-fixture/);
    assert.equal(calls.length, 1);
  });
}
test('MAIR-1287 production reset needs no shared cookie domain', async () => {
  process.env.NODE_ENV = 'production';
  global.fetch = async (url, init) => { calls.push({ url, init }); return session(`Bearer ${jwt(90)}`); };
  const result = await handle('reset_password', valid); assert.equal(result.status, 200); assert.equal(calls.length, 1);
  assert.equal(result.cookies.get('__Host-accessToken').domain, undefined);
});
test('MAIR-757 an 11-character reset password is refused with the whole policy before reaching the API', async () => {
  const result = await resetPassword(request('/api/auth/reset-password', { ...valid, newPassword: 'Velo-2026-x' }));
  assert.equal(result.status, 400);
  assert.match((await result.json()).message, /au moins 12 caractères.*mots de passe courants.*adresse e-mail.*prénom.*nom/);
  assert.equal(calls.length, 0);
});
test('MAIR-757 a reset password refused by the API shows the whole policy', async () => {
  global.fetch = async () => new Response('Invalid `new_password`: must not be a common password', { status: 400, headers: { 'content-type': 'text/plain' } });
  const result = await resetPassword(request('/api/auth/reset-password', valid));
  assert.equal(result.status, 400);
  assert.match((await result.json()).message, /au moins 12 caractères.*mots de passe courants/);
  assert.equal(result.headers.get('set-cookie'), null);
});
test('API rejection never reveals registration or sensitive upstream details', async () => {
  for (const status of [400, 404, 429, 500]) {
    global.fetch = async () => new Response('registered-agent@example.test ' + token, { status, headers: { 'content-type': 'text/plain' } });
    const result = await handle('forgot_password', { email: 'agent@example.test' });
    assert.equal(result.status, status); assert.doesNotMatch(JSON.stringify(await result.json()), /registered-agent|94a0c99b/); assert.equal(result.headers.get('set-cookie'), null);
  }
});

test('the public reset endpoint rejects a session whose success body is not JSON', async () => {
  global.fetch = async () => new Response('sensitive malformed response', { headers: session().headers });
  const result = await resetPassword(request('/api/auth/reset-password', valid));
  assert.equal(result.status, 502);
  assert.match((await result.json()).message, /réponse invalide/);
  assert.equal(result.headers.get('set-cookie'), null);
});

test('the public reset endpoint translates refusal and throttling without accepting upstream cookies', async () => {
  for (const [status, message] of [[401, /^Lien invalide ou expiré\. Demandez un nouveau lien pour continuer\.$/], [403, /^Lien invalide ou expiré\. Demandez un nouveau lien pour continuer\.$/], [429, /Trop de demandes/], [503, /n’a pas pu être modifié/]]) {
    global.fetch = async () => new Response('sensitive upstream detail', { status, headers: { 'content-type': 'text/plain', authorization: 'Bearer fixture-access', 'set-cookie': 'accessToken=untrusted; Path=/' } });
    const result = await resetPassword(request('/api/auth/reset-password', valid));
    assert.equal(result.status, status);
    assert.match((await result.json()).message, message);
    assert.equal(result.headers.get('set-cookie'), null);
  }
});

test('the public reset endpoint supplies a bounded device description with its published payload', async () => {
  for (const userAgent of [undefined, 'x'.repeat(600)]) {
    global.fetch = async (url, init) => { calls.push({ url, init }); return session(); };
    const result = await resetPassword(request('/api/auth/reset-password', valid, userAgent === undefined ? {} : { 'user-agent': userAgent }));
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { success: true });
    assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
      token, new_password: valid.newPassword,
      device_info: userAgent === undefined ? 'Navigateur inconnu' : userAgent.slice(0, 512),
    });
  }
});

// MAIR-1261: the field messages of the mock-up (F1 to F4), shared by the sign-in, the first connection and the recovery.
test('MAIR-1261 field rules give the mock-up message per field, and nothing for a valid value', () => {
  const { emailFieldError, confirmationFieldError, focusField } = requireTs('src/lib/password-recovery-validation.ts');
  assert.equal(emailFieldError(''), 'Renseignez votre email professionnel.');
  assert.equal(emailFieldError('   '), 'Renseignez votre email professionnel.');
  assert.equal(emailFieldError('pas-un-email'), 'Saisissez une adresse e-mail valide, par exemple prenom.nom@mairie.fr.');
  assert.equal(emailFieldError(`${'a'.repeat(311)}@mairie.fr`), 'Saisissez une adresse e-mail valide, par exemple prenom.nom@mairie.fr.');
  assert.equal(emailFieldError(' camille.martin@mairie.fr '), '');
  assert.equal(confirmationFieldError('Rempart-Lagon-74', ''), 'Confirmez le mot de passe.');
  assert.equal(confirmationFieldError('Rempart-Lagon-74', 'Rempart-Lagon-75'), 'Les deux mots de passe ne correspondent pas.');
  assert.equal(confirmationFieldError('Rempart-Lagon-74', 'Rempart-Lagon-74'), '');
  const focused = [];
  focusField({ querySelector: selector => ({ focus: () => focused.push(selector) }) }, 'email');
  focusField(undefined, 'email');
  focusField({ querySelector: () => null }, 'email');
  assert.deepEqual(focused, ['#email']);
});
