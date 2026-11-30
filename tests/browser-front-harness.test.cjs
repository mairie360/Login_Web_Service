const assert = require('node:assert/strict');
const path = require('node:path');
const { after, before, beforeEach, test } = require('node:test');
const { OpenApiContract } = require('./support/openapi-contract.cjs');
const { ContractMockServer } = require('./support/contract-mock-server.cjs');
const { BrowserFront } = require('./support/browser-front.cjs');

// MAIR-1238: the page rendering tests (login-page-html.test.cjs) rely on this harness to prove that the browser
// only talks to its own origin. The page and the route handlers share one `fetch`: the harness tells them apart,
// so a page that called the authentication API directly would fail its test.
const contract = OpenApiContract.load(path.join(__dirname, '..', 'contracts', 'openapi.json'));
const api = new ContractMockServer('AUTH_API', contract);
const front = new BrowserFront(api);
const LOGIN = '/api/v1/auth/login';
const credentials = { email: 'alice@mairie.test', password: 'fixture-password' };

before(async () => { await api.start(); front.install(); });
after(async () => { front.uninstall(); await api.stop(); });
beforeEach(() => { api.reset(); front.reset(); });

test('MAIR-1238 a page call to the authentication API is refused and recorded, without reaching it', async () => {
  api.on('POST', LOGIN, { body: { refresh_token: 'refresh-fixture' }, headers: { Authorization: 'Bearer access-fixture' } });

  await assert.rejects(
    fetch(`${api.url}${LOGIN}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...credentials, device_info: 'page' }) }),
    TypeError,
  );

  assert.deepEqual(front.violations, [`browser call to the authentication API: POST ${LOGIN}`]);
  assert.equal(api.requests.length, 0);
  assert.deepEqual(front.browserCalls, []);
});

test('MAIR-1238 the same call issued by a route handler reaches the authentication API', async () => {
  api.on('POST', LOGIN, { body: { refresh_token: 'refresh-fixture' }, headers: { Authorization: 'Bearer access-fixture' } });

  const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(credentials) });

  assert.equal(response.status, 200);
  assert.deepEqual(front.violations, []);
  assert.deepEqual(api.violations, []);
  assert.deepEqual(front.browserCalls, [{ method: 'POST', path: '/api/auth/login' }]);
  assert.equal(api.calls(LOGIN, 'POST').length, 1);
  assert.equal(front.cookies.get('accessToken'), 'access-fixture');
});

test('MAIR-1238 a page call to any other origin is still refused', async () => {
  await assert.rejects(fetch('https://elsewhere.example/collect', { method: 'POST' }), TypeError);
  assert.deepEqual(front.violations, ['network call outside the authentication API: POST https://elsewhere.example/collect']);
});

test('MAIR-1238 a handler call started before a page call does not lend it its access', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  api.on('POST', LOGIN, { body: { refresh_token: 'refresh-fixture' }, headers: { Authorization: 'Bearer access-fixture' } });
  const previousReply = api.reply;
  api.reply = async function (...args) { await gate; return previousReply.apply(this, args); };
  try {
    const signIn = fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(credentials) });
    // While the handler waits for the API, the page tries to reach the API itself.
    await assert.rejects(fetch(`${api.url}/health`), TypeError);
    release();
    assert.equal((await signIn).status, 200);
  } finally {
    release();
    api.reply = previousReply;
  }
  assert.deepEqual(front.violations, ['browser call to the authentication API: GET /health']);
});
