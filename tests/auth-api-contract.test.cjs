const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { OpenApiContract } = require('./support/openapi-contract.cjs');
const { ContractMockServer, unreachableUrl } = require('./support/contract-mock-server.cjs');

// The route handlers and the proxy run as they are, with the real `fetch`, against a fake authentication API
// served over HTTP and driven by contracts/openapi.json, rebuilt from the published package
// @mairie360/auth-api-openapi (tests/package-contract.test.cjs checks that match): any request outside the
// contract (path, method, parameter, body) or any mocked reply that does not conform is a violation, and a
// test fails as soon as a network call leaves for another origin than this fake API.

const contract = OpenApiContract.load(path.join(__dirname, '..', 'contracts', 'openapi.json'));
const api = new ContractMockServer('AUTH_API', contract);

const COOKIE_DOMAIN = '.mairie360.test';
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';
const originalTrustIngressIpHeaders = process.env.TRUST_INGRESS_IP_HEADERS;
const realFetch = global.fetch;
const outgoing = [];
let allowedOrigins = [];
let login;
let forceChangePassword;
let forceChangePasswordAlias;
let catchAll;
let proxy;

before(async () => {
  await api.start();
  // The sign-in and sign-out requests use the same test cookie domain.
  process.env.AUTH_API_URL = `${api.url}/`;
  if (originalTrustIngressIpHeaders === undefined) delete process.env.TRUST_INGRESS_IP_HEADERS;
  else process.env.TRUST_INGRESS_IP_HEADERS = originalTrustIngressIpHeaders;
  process.env.COOKIE_DOMAIN = COOKIE_DOMAIN;
  global.fetch = (input, init) => {
    outgoing.push(new URL(input instanceof Request ? input.url : String(input)));
    return realFetch(input, init);
  };
  login = requireTs('src/app/api/auth/login/route.ts');
  forceChangePassword = requireTs('src/app/api/auth/force-change-password/route.ts');
  forceChangePasswordAlias = requireTs('src/app/api/auth/force_change_password/route.ts');
  catchAll = requireTs('src/app/[...path]/route.ts');
  proxy = requireTs('src/lib/auth-api-proxy.ts');
});

after(async () => {
  global.fetch = realFetch;
  await api.stop();
});

afterEach(() => {
  const escaped = outgoing.filter((url) => ![api.url, ...allowedOrigins].includes(url.origin));
  const violations = [...api.violations];
  outgoing.length = 0;
  allowedOrigins = [];
  api.reset();
  process.env.AUTH_API_URL = `${api.url}/`;
  if (originalTrustIngressIpHeaders === undefined) delete process.env.TRUST_INGRESS_IP_HEADERS;
  else process.env.TRUST_INGRESS_IP_HEADERS = originalTrustIngressIpHeaders;
  assert.deepEqual(escaped.map(String), [], 'network call outside the authentication API');
  assert.deepEqual(violations, [], 'exchange outside the contract of the authentication API');
});

const loginRequest = (body, headers = {}) => new NextRequest('http://localhost:5000/api/auth/login', {
  method: 'POST',
  headers: Object.fromEntries(Object.entries({ 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT, ...headers }).filter(([, value]) => value !== null)),
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const changeRequest = (body, token = '00000000-0000-4000-8000-000000000001', url = 'http://localhost:5000/api/auth/force-change-password', extraHeaders = {}) => new NextRequest(url, {
  method: 'POST',
  headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...(token ? { cookie: `passwordChangeToken=${token}` } : {}), ...extraHeaders },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const LOGIN = '/api/v1/auth/login';
const FORCE_CHANGE = '/api/v1/auth/force_change_password';

/**
 * Refusal of the authentication API: a `text/plain` body holding a technical English message. The orval output
 * of the package only types the success of an operation, so every refusal is outside the operation contract.
 */
function apiError(status, message) {
  return { status, raw: message, contentType: 'text/plain', outOfContract: true };
}

/**
 * Successful sign-in of the authentication API: the access JWT is in the `Authorization` response header and the
 * refresh token in the body (LoginResponseView). Neither reaches the browser: the handlers turn them into cookies.
 */
const sessionReply = (accessToken, extra = {}) => ({
  body: { refresh_token: 'refresh-token' },
  headers: { Authorization: `Bearer ${accessToken}` },
  ...extra,
});

/** First connection: `412` with the one-time token (LoginFirstConnectionResponseView), a status orval does not type. */
const firstConnectionReply = (token) => {
  const body = { token };
  assert.deepEqual(contract.validate(contract.schema('LoginFirstConnectionResponseView'), body), []);
  return { status: 412, body, outOfContract: true };
};

describe('trusted ingress client IP headers', () => {
  const ipHeaders = { 'X-Forwarded-For': '198.51.100.20, 203.0.113.9', 'X-Real-IP': '203.0.113.9' };

  test('direct requests cannot spoof the client IP the API rate limits on', async () => {
    delete process.env.TRUST_INGRESS_IP_HEADERS;
    api.on('POST', LOGIN, apiError(401, 'Invalid credentials'));

    await login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'incorrect' }, ipHeaders));

    const [call] = api.calls(LOGIN, 'POST');
    assert.equal(call.headers['x-forwarded-for'], undefined);
    assert.equal(call.headers['x-real-ip'], undefined);
  });

  test('an explicitly trusted ingress chain reaches login, password change and the relayed probe', async () => {
    process.env.TRUST_INGRESS_IP_HEADERS = 'true';
    api.on('POST', LOGIN, sessionReply('access-token'));
    api.on('POST', FORCE_CHANGE, { status: 200 });
    api.on('GET', '/health', { status: 200, raw: 'OK', contentType: 'text/plain' });

    await login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'MotDePasse123' }, ipHeaders));
    await forceChangePassword.POST(changeRequest({ newPassword: 'nouveau-mot-de-passe' }, '00000000-0000-4000-8000-000000000001', undefined, ipHeaders));
    await catchAll.GET(new NextRequest('http://localhost:5000/health', {
      headers: { 'Sec-Fetch-Site': 'same-origin', ...ipHeaders },
    }), { params: Promise.resolve({ path: ['health'] }) });

    for (const route of [LOGIN, FORCE_CHANGE, '/health']) {
      const [call] = api.calls(route, route === '/health' ? 'GET' : 'POST');
      assert.equal(call.headers['x-forwarded-for'], ipHeaders['X-Forwarded-For'], route);
      assert.equal(call.headers['x-real-ip'], ipHeaders['X-Real-IP'], route);
    }
  });
});

/** Shortens the timeouts of the route handlers to simulate a slow API without waiting 10 s. */
async function withShortTimeouts(run) {
  const original = AbortSignal.timeout;
  AbortSignal.timeout = () => original.call(AbortSignal, 50);
  try {
    return await run();
  } finally {
    AbortSignal.timeout = original;
  }
}

describe('POST /api/auth/login → POST /api/v1/auth/login', () => {
  test('MAIR-1287 stores the Authorization access token in a host-only cookie and sends a contract-valid LoginView', async () => {
    api.on('POST', LOGIN, sessionReply('access-token'));

    const response = await login.POST(loginRequest({ email: '  alice.dupont@mairie360.fr ', password: 'MotDePasse123', device_info: 'ignored' }, { cookie: 'accessToken=stale' }));

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true });
    const cookie = response.cookies.get('accessToken');
    assert.equal(cookie.value, 'access-token');
    assert.deepEqual({ httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, path: cookie.path, maxAge: cookie.maxAge, domain: cookie.domain }, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: 3600, domain: undefined });
    const refreshCookie = response.cookies.get('refreshToken');
    assert.deepEqual({ value: refreshCookie.value, httpOnly: refreshCookie.httpOnly, sameSite: refreshCookie.sameSite, path: refreshCookie.path, maxAge: refreshCookie.maxAge, domain: refreshCookie.domain }, {
      value: 'refresh-token', httpOnly: true, sameSite: 'strict', path: '/api', maxAge: 2592000, domain: undefined,
    });
    const [call] = api.calls(LOGIN, 'POST');
    assert.equal(api.requests.length, 1);
    assert.deepEqual(call.body, { email: 'alice.dupont@mairie360.fr', password: 'MotDePasse123', device_info: USER_AGENT });
    assert.equal(call.headers['content-type'], 'application/json');
    assert.equal(call.headers.cookie, undefined);
    assert.equal(call.headers.authorization, undefined);
  });

  for (const [name, userAgent] of [['no', null], ['an empty', '']]) {
    test(`falls back to a readable device_info when the browser sends ${name} user-agent`, async () => {
      api.on('POST', LOGIN, sessionReply('access-token'));

      const response = await login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'MotDePasse123' }, { 'User-Agent': userAgent }));

      assert.equal(response.status, 200);
      assert.equal(api.calls(LOGIN)[0].body.device_info, 'Navigateur inconnu');
    });
  }

  test('first connection (412) keeps the one-time token in a short-lived HttpOnly cookie', async () => {
    api.on('POST', LOGIN, firstConnectionReply('00000000-0000-4000-8000-000000000001'));

    const response = await login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'MotDePasse123' }));

    assert.equal(response.status, 200);
    assert.equal((await response.json()).requiresPasswordChange, true);
    const cookie = response.cookies.get('passwordChangeToken');
    assert.deepEqual({ value: cookie.value, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, path: cookie.path, maxAge: cookie.maxAge }, { value: '00000000-0000-4000-8000-000000000001', httpOnly: true, sameSite: 'strict', path: '/api/auth', maxAge: 600 });
    assert.equal(response.cookies.get('accessToken'), undefined);
  });

  // MAIR-1261: the refused sign-in carries the mock-up's title and hint (F1 « Identifiants incorrects »).
  for (const [status, message, description] of [[400, 'Les informations saisies sont invalides.'], [401, 'Identifiants incorrects.', 'Vérifiez votre email et votre mot de passe.'], [500, 'Le service de connexion est indisponible. Veuillez réessayer.'], [502, 'Le service de connexion est indisponible. Veuillez réessayer.']]) {
    test(`${status} errors keep their status, show a French message instead of the API one, and open no session`, async () => {
      api.on('POST', LOGIN, apiError(status, 'Invalid credentials'));

      const response = await login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'mauvais' }));

      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), description ? { message, description } : { message });
      assert.equal(response.cookies.get('accessToken'), undefined);
    });
  }

  for (const [status, message] of [[412, 'Votre mot de passe doit être modifié lors de cette première connexion.'], [403, 'La connexion a échoué. Veuillez réessayer.'], [503, 'Le service de connexion est indisponible. Veuillez réessayer.']]) {
    test(`a ${status} without a usable body still gets a French message`, async () => {
      api.on('POST', LOGIN, apiError(status, 'upstream failure'));

      const response = await login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'MotDePasse123' }));

      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { message });
    });
  }

  test('a 200 without the Authorization header never becomes a session', async () => {
    // The orval output does not keep the response headers: only the body can be checked against the contract.
    api.on('POST', LOGIN, { body: { refresh_token: 'refresh-token' } });

    const response = await login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'MotDePasse123' }));

    assert.equal(response.status, 502);
    assert.equal(response.cookies.get('accessToken'), undefined);
    assert.equal(response.cookies.get('refreshToken'), undefined);
  });

  for (const [name, body] of [['invalid JSON', '{'], ['missing password', { email: 'alice.dupont@mairie360.fr' }], ['blank email', { email: '   ', password: 'x' }], ['non-string credentials', { email: 42, password: true }], ['an email without a domain extension', { email: 'alice@mairie360', password: 'x' }], ['an email with a space', { email: 'alice dupont@mairie360.fr', password: 'x' }]]) {
    test(`${name} is rejected before any API call`, async () => {
      const response = await login.POST(loginRequest(body));

      assert.equal(response.status, 400);
      assert.equal(typeof (await response.json()).message, 'string');
      assert.equal(api.requests.length, 0);
    });
  }

  test('an unreachable API yields 502 and a slow one 504', async () => {
    api.on('POST', LOGIN, { dropConnection: true });
    const dropped = await login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'MotDePasse123' }));
    assert.equal(dropped.status, 502);
    assert.deepEqual(await dropped.json(), { message: 'Le service de connexion est indisponible.' });

    api.on('POST', LOGIN, sessionReply('late', { delayMs: 500 }));
    const slow = await withShortTimeouts(() => login.POST(loginRequest({ email: 'alice.dupont@mairie360.fr', password: 'MotDePasse123' })));
    assert.equal(slow.status, 504);
    assert.equal(slow.cookies.get('accessToken'), undefined);
  });
});

describe('POST /api/auth/force-change-password → POST /api/v1/auth/force_change_password', () => {
  test('the underscore URL called by Login.tsx is the same handler', () => {
    assert.equal(forceChangePasswordAlias.POST, forceChangePassword.POST);
  });

  test('maps newPassword to a contract-valid ForceChangePasswordView and clears the one-time cookie', async () => {
    api.on('POST', FORCE_CHANGE, { status: 200 });

    const response = await forceChangePasswordAlias.POST(changeRequest({ newPassword: 'nouveau-mot-de-passe' }, '00000000-0000-4000-8000-000000000001', 'http://localhost:5000/api/auth/force_change_password'));

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true });
    assert.deepEqual(api.calls(FORCE_CHANGE, 'POST').map((call) => call.body), [{ new_password: 'nouveau-mot-de-passe', token: '00000000-0000-4000-8000-000000000001' }]);
    const cookie = response.cookies.get('passwordChangeToken');
    assert.deepEqual({ value: cookie.value, path: cookie.path, maxAge: cookie.maxAge }, { value: '', path: '/api/auth', maxAge: 0 });
  });

  for (const [name, body, token] of [['missing token cookie', { newPassword: 'nouveau-mot-de-passe' }, null], ['missing new password', {}, '00000000-0000-4000-8000-000000000001']]) {
    test(`${name} asks to restart the login without calling the API`, async () => {
      const response = await forceChangePassword.POST(changeRequest(body, token));

      assert.equal(response.status, 400);
      assert.equal((await response.json()).restartLogin, true);
      assert.equal(api.requests.length, 0);
    });
  }

  test('invalid JSON is rejected before any API call', async () => {
    const response = await forceChangePassword.POST(changeRequest('{'));

    assert.equal(response.status, 400);
    assert.equal(api.requests.length, 0);
  });

  for (const [status, apiMessage] of [[401, 'Invalid token'], [403, 'Forbidden: the user is not in the first connection state.']]) {
    test(`a refused token (${status}) restarts the login, clears the cookie and shows a French message`, async () => {
      api.on('POST', FORCE_CHANGE, apiError(status, apiMessage));

      const response = await forceChangePassword.POST(changeRequest({ newPassword: 'nouveau-mot-de-passe' }));

      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { message: 'Le lien de changement de mot de passe est invalide ou expiré. Reconnectez-vous.', restartLogin: true });
      assert.equal(response.cookies.get('passwordChangeToken').maxAge, 0);
    });
  }

  // MAIR-1261: a password the API refused is « Mot de passe refusé. » with the whole policy as description (F2 Cas 4).
  for (const [status, message, description] of [[400, 'Mot de passe refusé.', 'Ce mot de passe n’est pas accepté : utilisez au moins 12 caractères, évitez les mots de passe courants et n’y mettez ni votre adresse e-mail, ni votre prénom, ni votre nom.'], [500, 'Le service de changement de mot de passe est indisponible. Veuillez réessayer.'], [502, 'Le service de changement de mot de passe est indisponible. Veuillez réessayer.']]) {
    test(`${status} errors keep their status, show a French message and keep the cookie for a retry`, async () => {
      api.on('POST', FORCE_CHANGE, apiError(status, 'Invalid `new_password`: must not be a common password'));

      const response = await forceChangePassword.POST(changeRequest({ newPassword: 'nouveau-mot-de-passe' }));

      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), description ? { message, description } : { message });
      assert.equal(response.cookies.get('passwordChangeToken'), undefined);
    });
  }

  // MAIR-1417: a password used recently is not a spent token: the cookie stays, no restart of the sign-in.
  test('MAIR-1417 a reused password (409 password_reused) keeps the cookie and asks for another password', async () => {
    api.on('POST', FORCE_CHANGE, apiError(409, 'password_reused: this password was used recently, choose a new one.'));

    const response = await forceChangePasswordAlias.POST(changeRequest({ newPassword: 'nouveau-mot-de-passe' }, '00000000-0000-4000-8000-000000000001', 'http://localhost:5000/api/auth/force_change_password'));

    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { message: 'Ce mot de passe a déjà été utilisé, choisissez-en un nouveau.' });
    assert.equal(response.cookies.get('passwordChangeToken'), undefined);
    assert.equal(response.headers.get('set-cookie'), null);
  });

  test('an unexpected status gets a generic French message', async () => {
    api.on('POST', FORCE_CHANGE, { status: 409, raw: '', outOfContract: true });

    const response = await forceChangePassword.POST(changeRequest({ newPassword: 'nouveau-mot-de-passe' }));

    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { message: 'Le mot de passe n’a pas pu être modifié.' });
  });

  test('an unreachable API yields 502 and a slow one 504', async () => {
    api.on('POST', FORCE_CHANGE, { dropConnection: true });
    const dropped = await forceChangePassword.POST(changeRequest({ newPassword: 'nouveau-mot-de-passe' }));
    assert.equal(dropped.status, 502);

    api.on('POST', FORCE_CHANGE, { status: 200, delayMs: 500 });
    const slow = await withShortTimeouts(() => forceChangePassword.POST(changeRequest({ newPassword: 'nouveau-mot-de-passe' })));
    assert.equal(slow.status, 504);
  });
});

describe('catch-all proxy → the probes of the authentication API only', () => {
  const { isRelayedPath } = requireTs('src/lib/relayed-paths.ts');
  const context = (pathname) => ({ params: Promise.resolve({ path: pathname.split('/').filter(Boolean).map(decodeURIComponent) }) });
  const concretePath = (template) => template.replace(/\{[^}]+\}/g, '1');

  test('the App Router catch-all exports the proxy for every method', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) assert.equal(catchAll[method], proxy.proxyAuthApiRequest, `${method} is not exported by src/app/[...path]/route.ts`);
  });

  test('MAIR-1238 the allow-list is the two probes, nothing that opens, renews or ends a session', () => {
    assert.deepEqual(Object.keys(contract.document.paths).filter((template) => isRelayedPath(template)).sort(), ['/health', '/ready']);
  });

  for (const template of ['/health', '/ready']) {
    test(`GET ${template} reaches the API unchanged and its response comes back`, async () => {
      api.on('GET', template, { status: 200, raw: 'OK', contentType: 'text/plain' });

      const result = await catchAll.GET(new NextRequest(`http://localhost:5000${template}`, {
        headers: { 'Sec-Fetch-Site': 'same-origin', cookie: 'other=1', 'x-nonce': 'page-nonce' },
      }), context(template));

      assert.equal(result.status, 200);
      assert.equal(await result.text(), 'OK');
      assert.equal(result.headers.get('cache-control'), 'no-store');
      const calls = api.calls(template, 'GET');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].headers.cookie, undefined);
      assert.equal(calls[0].headers['x-nonce'], undefined);
      assert.equal(calls[0].headers.authorization, undefined);
    });
  }

  test('methods absent from the contract are refused with Allow before reaching the API', async () => {
    for (const template of ['/health', '/ready']) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const result = await catchAll[method](new NextRequest(`http://localhost:5000${template}`, { method }), context(template));
        assert.equal(result.status, 405, `${method} ${template}`);
        assert.deepEqual(result.headers.get('allow').split(', ').sort(), ['GET', 'HEAD']);
      }
    }
    assert.equal(api.requests.length, 0);
  });

  test('MAIR-1238 every other operation of the contract answers 404 without reaching the API', async () => {
    const refused = contract.operations().filter((operation) => !isRelayedPath(operation.template));
    for (const template of [LOGIN, '/api/v1/sessions/refresh', '/api/v1/auth/logout', '/api/v1/auth/login/2fa', '/api/v1/auth/passkey']) {
      assert.ok(refused.some((operation) => operation.template === template), template);
    }
    for (const operation of refused) {
      const pathname = concretePath(operation.template);
      const result = await catchAll[operation.method](new NextRequest(`http://localhost:5000${pathname}`, {
        method: operation.method,
        headers: { 'Sec-Fetch-Site': 'same-origin', cookie: 'accessToken=session-token; refreshToken=refresh-token', 'Content-Type': 'application/json' },
        ...(operation.method === 'GET' || operation.method === 'HEAD' ? {} : { body: '{}' }),
      }), context(pathname));
      assert.equal(result.status, 404, `${operation.method} ${operation.template}`);
      assert.equal(result.headers.get('set-cookie'), null);
    }
    assert.equal(api.requests.length, 0);
  });

  test('MAIR-1267 Login no longer renews nor ends a session: its former owner routes answer 404 without reaching the API', async () => {
    for (const pathname of ['/api/auth/refresh', '/api/auth/logout']) {
      const result = await catchAll.POST(new NextRequest(`http://localhost:5000${pathname}`, {
        method: 'POST',
        headers: { Origin: 'http://localhost:5000', 'Sec-Fetch-Site': 'same-origin', cookie: 'accessToken=session-token; refreshToken=refresh-token', 'Content-Type': 'application/json' },
        body: '{}',
      }), context(pathname));
      assert.equal(result.status, 404, pathname);
      assert.equal(result.headers.get('set-cookie'), null);
    }
    assert.equal(api.requests.length, 0);
  });

  test('paths absent from the contract or with dot segments never reach the API', async () => {
    for (const pathname of ['/unknown', '/auth/login', '/me', '/session/me', '/check_apis', '/admin/users', '/api/v1/user/me/', '/api/v1/auth/login/extra']) {
      const result = await catchAll.GET(new NextRequest(`http://localhost:5000${pathname}`), context(pathname));
      assert.equal(result.status, 404, pathname);
    }
    const traversal = await catchAll.GET(new NextRequest('http://localhost:5000/health'), { params: Promise.resolve({ path: ['api', '..', 'health'] }) });
    assert.equal(traversal.status, 400);
    assert.equal(api.requests.length, 0);
  });

  test('HEAD is forwarded as the declared GET without a body', async () => {
    api.on('GET', '/health', { status: 200, raw: 'OK', contentType: 'text/plain' });

    const result = await catchAll.HEAD(new NextRequest('http://localhost:5000/health', { method: 'HEAD', headers: { 'Sec-Fetch-Site': 'same-origin' } }), context('/health'));

    assert.equal(result.status, 200);
    assert.equal(await result.text(), '');
    assert.equal(api.calls('/health', 'HEAD').length, 1);
  });

  for (const document of ['openapi.json', 'swagger.json']) {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      test(`${method} /${document} never exposes undeclared API metadata, even with session credentials`, async () => {
        for (const headers of [{}, { cookie: 'accessToken=disposable-session' }, { authorization: 'Bearer disposable-session' }]) {
          const result = await catchAll[method](new NextRequest(`http://localhost:5000/${document}?download=1`, { method, headers }), context(`/${document}`));
          assert.equal(result.status, 404);
          assert.equal(result.headers.get('cache-control'), 'no-store');
          assert.equal(result.headers.get('set-cookie'), null);
        }
        assert.equal(api.requests.length, 0);
      });
    }
  }

  test('a failing probe keeps its status and cannot clear session cookies', async () => {
    api.on('GET', '/ready', { ...apiError(503, 'Not ready: redis'), headers: { 'Set-Cookie': 'accessToken=; Max-Age=0; Path=/; HttpOnly' } });
    const result = await catchAll.GET(new NextRequest('http://localhost:5000/ready', { headers: { 'Sec-Fetch-Site': 'same-origin', cookie: 'accessToken=session-token' } }), context('/ready'));
    assert.equal(result.status, 503);
    assert.equal(await result.text(), 'Not ready: redis');
    assert.equal(result.headers.get('set-cookie'), null);
  });

  test('an unreachable or dropping API yields a controlled 502', async () => {
    api.on('GET', '/health', { dropConnection: true });
    const dropped = await catchAll.GET(new NextRequest('http://localhost:5000/health'), context('/health'));
    assert.equal(dropped.status, 502);
    assert.deepEqual(await dropped.json(), { error: { message: 'Le service est indisponible.' } });

    const offline = await unreachableUrl();
    allowedOrigins = [offline];
    process.env.AUTH_API_URL = offline;
    const refused = await catchAll.GET(new NextRequest('http://localhost:5000/health'), context('/health'));
    assert.equal(refused.status, 502);
  });
});

describe('recovery handlers → published authentication API contract', () => {
  const resetToken = '00000000-0000-4000-8000-000000000002';
  test('forgot password consumes the real empty response', async () => {
    api.on('POST', '/api/v1/auth/forgot_password', { status: 200 });
    const result = await requireTs('src/app/api/auth/forgot-password/route.ts').POST(loginRequest({ email: 'agent@example.test' }));
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { success: true, message: 'Si un compte existe pour cette adresse, un lien de réinitialisation vient d’être envoyé.' });
    assert.deepEqual(api.calls('/api/v1/auth/forgot_password')[0].body, { email: 'agent@example.test' });
    assert.equal(result.headers.get('set-cookie'), null);
  });
  test('reset opens a shared cookie session from the real response', async () => {
    api.on('POST', '/api/v1/auth/reset_password', sessionReply('reset-access-token'));
    const result = await requireTs('src/app/api/auth/reset-password/route.ts').POST(loginRequest({ token: resetToken, newPassword: 'Updated-password' }));
    assert.equal(result.status, 200); assert.deepEqual(await result.json(), { success: true });
    assert.deepEqual(api.calls('/api/v1/auth/reset_password')[0].body, { token: resetToken, new_password: 'Updated-password', device_info: USER_AGENT });
    assert.equal(result.cookies.get('accessToken').value, 'reset-access-token');
    assert.equal(result.cookies.get('refreshToken').value, 'refresh-token');
    assert.equal(result.cookies.get('refreshToken').path, '/api');
  });
});

describe('MAIR-1512 e-mail change confirmation → published authentication API contract', () => {
  const token = '00000000-0000-4000-8000-000000000003';
  const confirm = () => requireTs('src/app/api/auth/confirm-email/route.ts').POST(loginRequest({ token }));
  test('the token goes to confirm_email and the empty 200 is a success without a cookie', async () => {
    api.on('POST', '/api/v1/auth/confirm_email', { status: 200 });
    const result = await confirm();
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { success: true });
    assert.equal(result.headers.get('set-cookie'), null);
    assert.deepEqual(api.calls('/api/v1/auth/confirm_email').map(({ body }) => body), [{ token }]);
  });
  test('the journey of a link: confirmed once, then refused when it is used again', async () => {
    api.on('POST', '/api/v1/auth/confirm_email', { status: 200 });
    assert.equal((await confirm()).status, 200);
    api.on('POST', '/api/v1/auth/confirm_email', apiError(401, 'Unknown token'));
    const reused = await confirm();
    assert.equal(reused.status, 401);
    assert.equal((await reused.json()).message, 'Lien expiré ou déjà utilisé.');
  });
});

describe('MAIR-1417 reset with a password used recently', () => {
  test('the 409 password_reused of the API is a French message, no session and the link stays usable', async () => {
    api.on('POST', '/api/v1/auth/reset_password', apiError(409, 'password_reused: this password was used recently, choose a new one.'));
    const result = await requireTs('src/app/api/auth/reset-password/route.ts').POST(loginRequest({ token: '00000000-0000-4000-8000-000000000002', newPassword: 'Updated-password' }));
    assert.equal(result.status, 409);
    assert.deepEqual(await result.json(), { message: 'Ce mot de passe a déjà été utilisé, choisissez-en un nouveau.' });
    assert.equal(result.headers.get('set-cookie'), null);
  });
});

describe('MAIR-1238 reset of an account protected by a second factor', () => {
  test('the 202 of the contract (TwoFactorRequiredView) is a success that asks for a sign-in, with no session', async () => {
    const body = { status: '2fa_required', token: 'login-token' };
    assert.deepEqual(contract.validate(contract.schema('TwoFactorRequiredView'), body), []);
    api.on('POST', '/api/v1/auth/reset_password', { status: 202, body });
    const result = await requireTs('src/app/api/auth/reset-password/route.ts').POST(loginRequest({ token: '00000000-0000-4000-8000-000000000002', newPassword: 'Updated-password' }));
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { success: true, signInRequired: true });
    assert.equal(result.headers.get('set-cookie'), null);
  });
});

// MAIR-1238: every server handler of the sign-in sends the authentication API a request its published contract
// accepts (path, method, body), and reads the session the way the API hands it over.
describe('MAIR-1238 sign-in handlers → published authentication API contract', () => {
  const post = (url, body, cookie) => new NextRequest(`http://localhost:5000${url}`, {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT, ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const CREDENTIAL = { id: 'k3m9x7p2', rawId: 'k3m9x7p2', type: 'public-key', response: { clientDataJSON: 'eyJ0', authenticatorData: 'SZYN', signature: 'MEUC' } };
  const OPTIONS = { publicKey: { challenge: 'q1w2e3r4', rpId: 'mairie360.test' } };
  const sessionOf = (response) => [response.cookies.get('accessToken')?.value, response.cookies.get('refreshToken')?.value];

  test('second step: token and code go out, the session of the header and the body comes back as cookies', async () => {
    api.on('POST', '/api/v1/auth/login/2fa', { ...sessionReply('second-step-access'), body: { refresh_token: 'refresh-token', passkey_offer: { allowed: true, registered: false } } });
    const response = await requireTs('src/app/api/auth/login/2fa/route.ts').POST(post('/api/auth/login/2fa', { code: '492039' }, 'twoFactorToken=login-token'));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, passkeyOffer: { allowed: true, registered: false } });
    assert.deepEqual(api.calls('/api/v1/auth/login/2fa')[0].body, { token: 'login-token', code: '492039' });
    assert.deepEqual(sessionOf(response), ['second-step-access', 'refresh-token']);
  });

  for (const [text, expected] of [['Invalid verification code.', { status: 401, reason: 'wrong-code' }], ['Backup code already used.', { status: 401, reason: 'spent-backup-code' }], ['Invalid or expired login token.', { status: 401, restartLogin: true }]]) {
    test(`second step: the plain-text 401 « ${text} » is told apart`, async () => {
      api.on('POST', '/api/v1/auth/login/2fa', apiError(401, text));
      const response = await requireTs('src/app/api/auth/login/2fa/route.ts').POST(post('/api/auth/login/2fa', { code: '492039' }, 'twoFactorToken=login-token'));
      const body = await response.json();
      assert.deepEqual({ status: response.status, ...(body.reason ? { reason: body.reason } : {}), ...(body.restartLogin ? { restartLogin: true } : {}) }, expected);
    });
  }

  test('mandatory enrolment by application: setup then confirm, with the ten backup codes', async () => {
    api.on('POST', '/api/v1/auth/2fa/setup', { body: { secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Mairie360:agent?secret=JBSWY3DPEHPK3PXP' } });
    const started = await requireTs('src/app/api/auth/2fa/setup/route.ts').POST(post('/api/auth/2fa/setup', undefined, 'twoFactorSetupToken=enrolment-token'));
    assert.deepEqual(await started.json(), { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Mairie360:agent?secret=JBSWY3DPEHPK3PXP' });
    assert.deepEqual(api.calls('/api/v1/auth/2fa/setup')[0].body, { token: 'enrolment-token' });

    const codes = Array.from({ length: 10 }, (_, index) => `K3M9-X7P${index}`);
    api.on('POST', '/api/v1/auth/2fa/confirm', { ...sessionReply('enrolled-access'), body: { refresh_token: 'refresh-token', backup_codes: codes } });
    const confirmed = await requireTs('src/app/api/auth/2fa/confirm/route.ts').POST(post('/api/auth/2fa/confirm', { code: '492039' }, 'twoFactorSetupToken=enrolment-token'));
    assert.deepEqual(await confirmed.json(), { success: true, backupCodes: codes });
    assert.deepEqual(api.calls('/api/v1/auth/2fa/confirm')[0].body, { token: 'enrolment-token', code: '492039' });
    assert.deepEqual(sessionOf(confirmed), ['enrolled-access', 'refresh-token']);
  });

  test('an enrolment token that is over sends the agent back to the password on every enrolment route', async () => {
    for (const [template, route, url, body] of [
      ['/api/v1/auth/2fa/setup', 'src/app/api/auth/2fa/setup/route.ts', '/api/auth/2fa/setup', undefined],
      ['/api/v1/auth/2fa/confirm', 'src/app/api/auth/2fa/confirm/route.ts', '/api/auth/2fa/confirm', { code: '492039' }],
      ['/api/v1/auth/passkey/setup/options', 'src/app/api/auth/passkey/setup/options/route.ts', '/api/auth/passkey/setup/options', undefined],
      ['/api/v1/auth/passkey/setup', 'src/app/api/auth/passkey/setup/route.ts', '/api/auth/passkey/setup', { label: 'Ordinateur', credential: CREDENTIAL }],
    ]) {
      api.on('POST', template, apiError(401, 'Invalid or expired enrolment token.'));
      const response = await requireTs(route).POST(post(url, body, 'twoFactorSetupToken=enrolment-token'));
      assert.equal(response.status, 401, template);
      assert.equal((await response.json()).restartLogin, true, template);
      assert.equal(response.cookies.get('twoFactorSetupToken').maxAge, 0, template);
    }
  });

  test('passkey sign-in: the challenge is asked without a body, the signed answer opens the session', async () => {
    api.on('POST', '/api/v1/auth/passkey/options', { body: { id: 'ceremony-id', options: OPTIONS } });
    const challenge = await requireTs('src/app/api/auth/passkey/options/route.ts').POST(post('/api/auth/passkey/options'));
    assert.deepEqual(await challenge.json(), { id: 'ceremony-id', options: OPTIONS });
    assert.equal(api.calls('/api/v1/auth/passkey/options')[0].rawBody.length, 0);

    api.on('POST', '/api/v1/auth/passkey', sessionReply('passkey-access'));
    const signedIn = await requireTs('src/app/api/auth/passkey/route.ts').POST(post('/api/auth/passkey', { id: 'ceremony-id', credential: CREDENTIAL }));
    assert.deepEqual(await signedIn.json(), { success: true });
    assert.deepEqual(api.calls('/api/v1/auth/passkey')[0].body, { id: 'ceremony-id', credential: CREDENTIAL, device_info: USER_AGENT });
    assert.deepEqual(sessionOf(signedIn), ['passkey-access', 'refresh-token']);
  });

  test('mandatory enrolment by passkey: options then the browser answer, the session opens without backup codes', async () => {
    api.on('POST', '/api/v1/auth/passkey/setup/options', { body: { options: OPTIONS } });
    const challenge = await requireTs('src/app/api/auth/passkey/setup/options/route.ts').POST(post('/api/auth/passkey/setup/options', undefined, 'twoFactorSetupToken=enrolment-token'));
    assert.deepEqual(await challenge.json(), { options: OPTIONS });
    assert.deepEqual(api.calls('/api/v1/auth/passkey/setup/options')[0].body, { token: 'enrolment-token' });

    api.on('POST', '/api/v1/auth/passkey/setup', sessionReply('passkey-enrolled-access'));
    const enrolled = await requireTs('src/app/api/auth/passkey/setup/route.ts').POST(post('/api/auth/passkey/setup', { label: ' Ordinateur de la mairie ', credential: CREDENTIAL }, 'twoFactorSetupToken=enrolment-token'));
    assert.deepEqual(await enrolled.json(), { success: true });
    assert.deepEqual(api.calls('/api/v1/auth/passkey/setup')[0].body, { token: 'enrolment-token', label: 'Ordinateur de la mairie', credential: CREDENTIAL });
    assert.deepEqual(sessionOf(enrolled), ['passkey-enrolled-access', 'refresh-token']);
    assert.equal(enrolled.cookies.get('twoFactorSetupToken').maxAge, 0);
  });
});
