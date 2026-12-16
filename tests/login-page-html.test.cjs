const assert = require('node:assert/strict');
const path = require('node:path');
const { after, afterEach, before, beforeEach, test } = require('node:test');
const { requireTs } = require('./support/load-ts.cjs');
const { installReactRuntime, mount, stubModule } = require('./support/server-view.cjs');

// HTML of the sign-in page (src/app/page.tsx → src/components/Login/Login.tsx) rendered with react-dom/server
// against the mocked authentication API: the real component is rendered, the hook state is kept between render passes
// (tests/support/server-view.cjs), the form submissions go through the real route handlers of src/app/api/auth
// (tests/support/browser-front.cjs) and the markup reflects what the API answered.

installReactRuntime();
const React = require('react');
// `next/image` computes its `src` through the Next.js image loader configuration, which only exists inside a
// Next.js runtime: the logo is rendered as the plain <img> the optimiser would wrap.
stubModule('next/image', { __esModule: true, default: ({ src, alt, width, height, className }) => React.createElement('img', { src, alt, width, height, className }) });
const { OpenApiContract } = require('./support/openapi-contract.cjs');
const { ContractMockServer } = require('./support/contract-mock-server.cjs');
const { BrowserFront, USER_AGENT } = require('./support/browser-front.cjs');

const contract = OpenApiContract.load(path.join(__dirname, '..', 'contracts', 'openapi.json'));
const api = new ContractMockServer('AUTH_API', contract);
const front = new BrowserFront(api);
// The session cookies are host-only: after a sign-in the page goes through Login's handoff route towards the front.
const handoff = (url) => `/api/auth/handoff?${new URLSearchParams({ redirect: url })}`;
let Home;
let RootLayout;
let resolveLoginRedirect;
let view;
let window;
const fontRequests = [];
const savedDashboardUrl = process.env.DASHBOARD_FRONT_URL;
const savedProjectUrl = process.env.PROJECT_FRONT_URL;

before(async () => {
  await api.start();
  front.install();
  stubModule(path.join(__dirname, '..', 'src/app/globals.css'), {});
  stubModule(path.join(__dirname, '..', 'src/app/municipal-theme.css'), {});
  stubModule('next/font/google', { Geist: (options) => { fontRequests.push(options); return { variable: 'font-geist' }; } });
  stubModule('next/headers', { cookies: async () => ({ get: () => undefined }) });
  RootLayout = requireTs('src/app/layout.tsx').default;
  Home = requireTs('src/app/page.tsx').default;
  resolveLoginRedirect = requireTs('src/lib/login-redirect.ts').resolveLoginRedirect;
});
after(async () => {
  front.uninstall();
  await api.stop();
});
beforeEach(() => {
  process.env.DASHBOARD_FRONT_URL = 'https://dashboard.mairie.test/';
  process.env.PROJECT_FRONT_URL = 'https://projects.mairie.test/';
  api.reset();
  // MAIR-773: every session opened by the page first asks for a pending security alert; none by default.
  // The package only types the 2XX alert: the 204 "none" is out of the orval contract.
  api.on('GET', ALERT, { status: 204, outOfContract: true });
  front.reset();
  window = { location: { assigned: [], assign(href) { this.assigned.push(href); } } };
  global.window = window;
});
afterEach(() => {
  if (savedDashboardUrl === undefined) delete process.env.DASHBOARD_FRONT_URL;
  else process.env.DASHBOARD_FRONT_URL = savedDashboardUrl;
  if (savedProjectUrl === undefined) delete process.env.PROJECT_FRONT_URL;
  else process.env.PROJECT_FRONT_URL = savedProjectUrl;
  if (view) assertStandalone(view.html);
  view?.unmount();
  view = undefined;
  delete global.window;
  assert.deepEqual([...api.violations, ...front.violations], []);
});

const LOGIN = '/api/v1/auth/login';
const FORCE_CHANGE = '/api/v1/auth/force_change_password';
const ALERT = '/api/v1/user/me/security-alert/';
const ACKNOWLEDGE = '/api/v1/user/me/security-alert/{alertId}/acknowledge/';

/** Refusal of the authentication API: `text/plain`, a status the orval contract does not type. */
const apiError = (status, message) => ({ status, raw: message, contentType: 'text/plain', outOfContract: true });

/**
 * Successful sign-in of the authentication API: the access JWT in the `Authorization` response header and the
 * refresh token in the body (LoginResponseView).
 */
const sessionReply = (accessToken, extra = {}) => ({
  body: { refresh_token: 'refresh-token' },
  headers: { Authorization: `Bearer ${accessToken}` },
  ...extra,
});
/** First connection: `412` with the one-time token, a status the orval contract does not type. */
const firstConnection = () => ({ status: 412, body: { token: '00000000-0000-4000-8000-000000000001' }, outOfContract: true });
const upstream = () => api.requests.map((request) => `${request.method} ${request.template} ${request.headers.cookie ? 'cookie' : 'no-cookie'}`);
const typeInto = (id, value) => view.fire((props) => props.id === id, 'onChange', { target: { value } });
const submit = () => view.fire((props, text, tag) => tag === 'form', 'onSubmit');
// The only footer is the legal one (MAIR-292): links to the legal notice and the privacy policy,
// no application navigation.
const LEGAL_FOOTER = /<footer\b[^>]*role="contentinfo"[^>]*>(?:(?!<\/footer>).)*<nav aria-label="Liens du pied de page"[^>]*><a href="\/mentions-legales"[^>]*>Mentions légales<\/a>(?:(?!<\/footer>).)*<a href="\/accessibilite"[^>]*>Accessibilité : non conforme<\/a>(?:(?!<\/footer>).)*<a href="\/confidentialite"[^>]*>Politique de confidentialité<\/a><\/nav><\/footer>/s;
const alertTexts = (html) => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(html);
  try { return [...dom.window.document.querySelectorAll('[role="alert"]')].map((node) => node.textContent); } finally { dom.window.close(); }
};
const assertErrorMessage = (html, expected) => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(html);
  try {
    const errors = [...dom.window.document.querySelectorAll('[role="alert"]')];
    assert.equal(errors.length, 1, 'The form announces its error once');
    assert.equal(errors[0].textContent, expected);
  } finally { dom.window.close(); }
};
const assertStandalone = (html) => {
  // MAIR-1261 (artifact): the body is the full-height column and main grows in it, so the footer is on screen.
  assert.match(html, /<body[^>]*flex min-h-dvh flex-col/);
  assert.match(html, /<main[^>]*flex-1/);
  assert.doesNotMatch(html, /<main[^>]*min-h-dvh/);
  assert.match(html, LEGAL_FOOTER);
  assert.doesNotMatch(html.replace(LEGAL_FOOTER, ''), /<(header|aside|nav|footer)\b|aria-label="(Navigation principale|Menu principal)"|data-slot="dropdown-menu"/);
  assert.doesNotMatch(html, /Version undefined|Version null/);
};
const renderLogin = async (searchParams = {}) => {
  view = mount(await RootLayout({ children: await Home({ searchParams: Promise.resolve(searchParams) }) }));
};

test('the standalone document exposes a skip target before the real login form and shares the font configuration', async () => {
  await renderLogin();
  const { JSDOM } = require('jsdom');
  const document = new JSDOM(view.html).window.document;
  const main = document.querySelector('main');
  const skip = document.querySelector('a');
  assert.equal(document.documentElement.lang, 'fr');
  assert.equal(document.querySelectorAll('main').length, 1);
  assert.equal(skip.textContent, 'Aller au contenu');
  assert.equal(document.querySelector(skip.getAttribute('href')), main);
  assert.equal(main.tabIndex, -1);
  assert.equal(main.querySelector('h1').textContent, 'Connexion');
  assert.ok(main.querySelector('label[for="email"]'));
  assert.ok(main.querySelector('label[for="password"]'));
  assert.equal(document.body.classList.contains('mairie-ui'), true);
  assert.equal(document.body.classList.contains('font-geist'), true);
  assert.deepEqual(fontRequests, [{ variable: '--font-geist-sans', subsets: ['latin'] }]);
});

const assertPending = (ids) => {
  assert.match(view.html, /<form[^>]*aria-busy="true"/);
  for (const id of ids) {
    const [input] = view.hostElements((props, _text, tag) => tag === 'input' && props.id === id);
    assert.equal(input?.props.disabled, true, `${id} must be locked while a request is pending`);
  }
  const [button] = view.hostElements((props, _text, tag) => tag === 'button' && props.type === 'submit');
  assert.equal(button?.props.disabled, true);
};

const validatedError = apiError;

// Hold a validated HTTP mock reply without racing a timer; never alter a product handler.
const holdMockReply = (pathname) => {
  const previousReply = api.reply;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  api.reply = async function (req, res, method, reply) {
    if (new URL(req.url, this.url).pathname === pathname) await gate;
    return previousReply.call(this, req, res, method, reply);
  };
  return { release, restore() { release(); api.reply = previousReply; } };
};

test('pending sign-in locks credentials, ignores repeated submissions and allows only an explicit retry', async () => {
  const gate = holdMockReply(LOGIN);
  api.on('POST', LOGIN, validatedError(401, 'Refused disposable login'));
  await renderLogin();
  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'wrong');
  const first = submit();
  try {
    await view.waitFor((html) => html.includes('aria-busy="true"'));
    assertPending(['email', 'password']);
    await submit();
    assert.equal(front.browserCalls.length, 1);
  } finally {
    gate.release();
    try { await first; } finally { gate.restore(); }
  }
  assert.match(view.html, /Identifiants incorrects\./);
  assert.match(view.html, /aria-busy="false"/);
  assert.equal(view.hostElements((props) => props.id === 'email')[0].props.disabled, false);
  assert.equal(api.requests.length, 1);
  assert.deepEqual(window.location.assigned, []);
  api.on('POST', LOGIN, sessionReply('access-token'));
  await submit();
  assert.equal(front.browserCalls.length, 3);
  assert.equal(api.requests.length, 3);
  assert.deepEqual(window.location.assigned, [handoff('https://dashboard.mairie.test/')]);
});

test('a browser transport failure releases sign-in and supports a subsequent explicit attempt', async () => {
  const originalFetch = front.fetch;
  front.fetch = async function (input, init) {
    if (input === '/api/auth/login') {
      this.browserCalls.push({ method: init.method, path: input });
      throw new TypeError('Disposable browser transport failure before reaching the frontend handler');
    }
    return originalFetch.call(this, input, init);
  };
  try {
    await renderLogin();
    await typeInto('email', 'alice@mairie.test');
    await typeInto('password', 'temporary');
    await submit();
    assert.match(view.html, /Impossible de joindre le service de connexion/);
    assert.doesNotMatch(view.html, /role="status"/);
    assert.match(view.html, /aria-busy="false"/);
    assert.equal(front.browserCalls.length, 1);
    assert.deepEqual(api.requests, []);
    assert.deepEqual(window.location.assigned, []);
  } finally {
    front.fetch = originalFetch;
  }
  api.on('POST', LOGIN, sessionReply('access-token'));
  await submit();
  assert.equal(front.browserCalls.length, 3);
  assert.equal(api.requests.length, 2);
  assert.deepEqual(window.location.assigned, [handoff('https://dashboard.mairie.test/')]);
});

test('an empty first-password submission is rejected without locking or sending a mutation', async () => {
  api.on('POST', LOGIN, firstConnection());
  await renderLogin();
  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'temporary');
  await submit();
  await submit();
  // MAIR-1261: each field says what is missing, under itself (F2 Cas 2 and Cas 3).
  assert.match(view.text(), /Utilisez au moins 12 caractères\./);
  assert.match(view.text(), /Confirmez le mot de passe\./);
  assert.match(view.html, /aria-busy="false"/);
  assert.equal(front.browserCalls.length, 1);
  assert.equal(api.requests.length, 1);
  assert.equal(view.hostElements((props) => props.id === 'new-password')[0].props.disabled, false);
});

// Defensive browser-response tests, not API fixtures: real frontend handlers always supply a message.
test('sign-in without an error message keeps generic feedback and unlocks the form', async () => {
  const originalFetch = front.fetch;
  front.fetch = async function (input, init) {
    if (input === '/api/auth/login') {
      this.browserCalls.push({ method: init.method, path: input });
      return Response.json({}, { status: 400 });
    }
    return originalFetch.call(this, input, init);
  };
  try {
    await renderLogin();
    await typeInto('email', 'alice@mairie.test');
    await typeInto('password', 'temporary');
    await submit();
    assert.match(view.text(), /La connexion a échoué\./);
    assert.match(view.html, /role="alert"/);
    assert.doesNotMatch(view.html, /role="status"/);
    assert.match(view.html, /aria-busy="false"/);
    assert.equal(view.hostElements((props) => props.id === 'password')[0].props.disabled, false);
    assert.equal(front.browserCalls.length, 1);
    assert.deepEqual(api.requests, []);
    assert.deepEqual(window.location.assigned, []);
  } finally {
    front.fetch = originalFetch;
  }
});

test('first-password refusal without a message keeps the draft for an explicit retry', async () => {
  api.on('POST', LOGIN, firstConnection());
  await renderLogin();
  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'temporary');
  await submit();
  await typeInto('new-password', 'N3w-secret-pass');
  await typeInto('new-password-confirmation', 'N3w-secret-pass');
  const originalFetch = front.fetch;
  front.fetch = async function (input, init) {
    if (input === '/api/auth/force_change_password') {
      this.browserCalls.push({ method: init.method, path: input });
      return Response.json({}, { status: 400 });
    }
    return originalFetch.call(this, input, init);
  };
  try {
    await submit();
    assert.match(view.text(), /Le mot de passe n’a pas pu être modifié\./);
    assert.match(view.html, /role="alert"/);
    assert.doesNotMatch(view.html, /role="status"/);
    assert.match(view.html, /aria-busy="false"/);
    for (const id of ['new-password', 'new-password-confirmation']) {
      const [input] = view.hostElements((props) => props.id === id);
      assert.equal(input.props.value, 'N3w-secret-pass');
      assert.equal(input.props.disabled, false);
    }
    assert.equal(front.cookies.get('passwordChangeToken'), '00000000-0000-4000-8000-000000000001');
    assert.equal(front.browserCalls.length, 2);
    assert.equal(api.requests.length, 1, 'the faulty browser response never reached the handler');
    assert.deepEqual(window.location.assigned, []);
  } finally {
    front.fetch = originalFetch;
  }
  api.on('POST', FORCE_CHANGE, { status: 200 });
  api.on('POST', LOGIN, sessionReply('fresh-access-token'));
  await submit();
  assert.equal(front.browserCalls.length, 5);
  assert.deepEqual(api.requests.map((request) => request.template), [LOGIN, FORCE_CHANGE, LOGIN, ALERT]);
  assert.equal(front.cookies.get('passwordChangeToken'), undefined);
  assert.match(view.text(), /Connexion réussie\./);
  assert.deepEqual(window.location.assigned, [handoff('https://dashboard.mairie.test/')]);
});

test('a refused first-password mutation keeps the draft, and an expired token returns to standalone sign-in', async () => {
  api.on('POST', LOGIN, firstConnection());
  api.on('POST', FORCE_CHANGE, validatedError(400, 'Disposable refusal'));
  await renderLogin();
  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'temporary');
  await submit();
  await typeInto('new-password', 'N3w-secret-pass');
  await typeInto('new-password-confirmation', 'N3w-secret-pass');
  await submit();
  // MAIR-757: the screen does not parse which rule the API refused, so the whole policy is shown.
  // MAIR-1261 (F2 Cas 4): « Mot de passe refusé. » with the policy as description, announced once.
  assertErrorMessage(view.html, 'Mot de passe refusé.Ce mot de passe n’est pas accepté : utilisez au moins 12 caractères, évitez les mots de passe courants et n’y mettez ni votre adresse e-mail, ni votre prénom, ni votre nom.');
  assert.equal(view.hostElements((props) => props.id === 'new-password')[0].props.value, 'N3w-secret-pass');
  assert.equal(view.hostElements((props) => props.id === 'new-password-confirmation')[0].props.value, 'N3w-secret-pass');
  assert.equal(front.cookies.get('passwordChangeToken'), '00000000-0000-4000-8000-000000000001');
  assert.equal(front.browserCalls.length, 2);
  assert.deepEqual(window.location.assigned, []);
  api.on('POST', FORCE_CHANGE, validatedError(403, 'Disposable expired token'));
  await submit();
  assert.match(view.html, /<h1[^>]*>Connexion<\/h1>/);
  assert.match(view.html, /role="alert"/);
  assert.match(view.text(), /Le lien de changement de mot de passe est invalide ou expiré\. Reconnectez-vous\./);
  assert.doesNotMatch(view.text(), /Mot de passe refusé|n’est pas accepté/, 'the previous refusal leaves no description behind');
  assert.doesNotMatch(view.html, /id="new-password"|N3w-secret-pass/);
  assert.equal(front.cookies.get('passwordChangeToken'), undefined);
  assert.equal(front.browserCalls.length, 3);
  assert.equal(api.requests.length, 3);
  assert.deepEqual(window.location.assigned, []);
});

test('one lock spans first-password confirmation and lost reconnection without stale success feedback or replay', async () => {
  const confirmation = holdMockReply(FORCE_CHANGE);
  const originalFetch = front.fetch;
  let release;
  const reconnect = new Promise((resolve) => { release = resolve; });
  let logins = 0;
  front.fetch = async function (input, init) {
    if (input === '/api/auth/login' && ++logins === 2) {
      this.browserCalls.push({ method: init.method, path: input });
      await reconnect;
      throw new TypeError('Disposable browser transport failure on dependent reconnection');
    }
    return originalFetch.call(this, input, init);
  };
  let pending;
  try {
    api.on('POST', LOGIN, firstConnection());
    api.on('POST', FORCE_CHANGE, { status: 200 });
    await renderLogin();
    await typeInto('email', 'alice@mairie.test');
    await typeInto('password', 'temporary');
    await submit();
    await typeInto('new-password', 'N3w-secret-pass');
    await typeInto('new-password-confirmation', 'N3w-secret-pass');
    pending = submit();
    await view.waitFor((html) => html.includes('Modification…'));
    assertPending(['new-password', 'new-password-confirmation']);
    await submit();
    assert.equal(front.browserCalls.length, 2);
    confirmation.release();
    await view.waitFor((html) => html.includes('Mot de passe modifié. Connexion en cours…'));
    assertPending(['email', 'password']);
    await submit();
    assert.equal(front.browserCalls.length, 3);
    release();
    await pending;
    assert.match(view.html, /Impossible de joindre le service de connexion/);
    assert.doesNotMatch(view.html, /role="status"/);
    assert.match(view.html, /aria-busy="false"/);
    assert.equal(api.requests.length, 2, 'lost browser transport never reached the API mock');
    assert.deepEqual(window.location.assigned, []);
  } finally {
    confirmation.release();
    release();
    try { await pending; } finally {
      confirmation.restore();
      front.fetch = originalFetch;
    }
  }
  api.on('POST', LOGIN, sessionReply('fresh-access-token'));
  await submit();
  assert.equal(front.browserCalls.length, 5);
  assert.equal(api.requests.length, 4);
  assert.deepEqual(api.requests.map((request) => request.template), [LOGIN, FORCE_CHANGE, LOGIN, ALERT]);
  assert.deepEqual(window.location.assigned, [handoff('https://dashboard.mairie.test/')]);
});

test('missing or invalid default destinations render an unavailable state without a sign-in form', async () => {
  for (const value of [undefined, '', '  ', 'http://%', 'ftp://dashboard.mairie.test/', 'https://user:password@dashboard.mairie.test/']) {
    if (value === undefined) delete process.env.DASHBOARD_FRONT_URL;
    else process.env.DASHBOARD_FRONT_URL = value;
    await renderLogin();
    assert.match(view.text(), /Connexion temporairement indisponible/);
    assertStandalone(view.html);
    assert.doesNotMatch(view.html, /<form|localhost/);
    assert.deepEqual(front.browserCalls, []);
    view.unmount();
    view = undefined;
  }
});

test('MAIR-830 F0: without a destination the Connexion indisponible screen shows the lib warning', async () => {
  delete process.env.DASHBOARD_FRONT_URL;
  await renderLogin();
  assert.match(view.html, /<h1[^>]*>Connexion indisponible<\/h1>/);
  assert.match(view.html, /<img[^>]*data-size="xl"/);
  assert.match(view.html, /data-m360-component="Card"/);
  assert.match(view.html, /Connexion temporairement indisponible\./);
  assert.match(view.html, /Veuillez contacter votre administrateur pour rétablir l’accès à Mairie360\./);
  assert.doesNotMatch(view.html, /<form/);
  assertStandalone(view.html);
  view.unmount();
  view = undefined;
});

test('MAIR-318 the shared card reflows within 320px under enlarged text spacing', async () => {
  delete process.env.DASHBOARD_FRONT_URL;
  await renderLogin();
  // Long words such as "temporairement" overflowed a 320px viewport (340px document) once the
  // letter spacing reached .12em: the card wraps them, with the reduced mobile padding.
  const layout = view.html.match(/<div class="([^"]*max-w-lg[^"]*)"/);
  assert.ok(layout, 'the shared layout must render');
  assert.match(layout[1], /(^| )px-4( |$)/);
  const card = view.html.match(/<section class="([^"]*)"[^>]*data-m360-component="Card"/);
  assert.ok(card, 'the shared card must render');
  assert.match(card[1], /\[overflow-wrap:anywhere\]/);
  assert.match(card[1], /(^| )p-4( |$)/);
  assert.match(card[1], /(^| )sm:p-6( |$)/);
  view.unmount();
  view = undefined;
});

test('an explicitly allowed return destination works even without a default Dashboard URL', async () => {
  const previous = process.env.CALENDAR_FRONT_URL;
  delete process.env.DASHBOARD_FRONT_URL;
  process.env.CALENDAR_FRONT_URL = '  https://calendar.mairie.test/  ';
  try {
    const target = 'https://calendar.mairie.test/events?id=42';
    assert.equal(resolveLoginRedirect(target), target);
    await renderLogin({ redirect: target });
    assert.match(view.html, /<form/);
    process.env.CALENDAR_FRONT_URL = 'https://user:password@calendar.mairie.test/';
    assert.equal(resolveLoginRedirect(target), undefined);
  } finally {
    if (previous === undefined) delete process.env.CALENDAR_FRONT_URL;
    else process.env.CALENDAR_FRONT_URL = previous;
  }
});

test('the page renders the sign-in form, ready to post to the same origin', async () => {
  await renderLogin();

  assert.equal(view.passes, 1);
  assert.match(view.html, /<img[^>]*alt="Logo Mairie360" data-size="xl"/);
  assert.doesNotMatch(view.html, /src="\/logo\.png"/, 'the logo comes from lib-components, not from a local image');
  assert.match(view.html, /<section[^>]*data-m360-component="Card"/);
  assertStandalone(view.html);
  assert.match(view.html, /<form[^>]*method="post"/);
  assert.match(view.html, /<h1[^>]*>Connexion<\/h1>/);
  assert.match(view.html, /<label for="email"[^>]*>Email professionnel<\/label>/);
  assert.match(view.html, /<input[^>]*id="email"[^>]*type="email"/);
  assert.match(view.html, /<input[^>]*autoComplete="username webauthn"[^>]*placeholder="exemple@domaine\.com"[^>]*required=""[^>]*name="email" value=""/);
  assert.match(view.html, /<input[^>]*id="password"[^>]*type="password"/);
  assert.match(view.html, /<input[^>]*autoComplete="current-password"[^>]*required=""[^>]*name="password" value=""/);
  assert.match(view.html, /<a[^>]*href="\/forgot-password\?redirect=[^"]*"[^>]*>Mot de passe oublié \?<\/a>/);
  // The lib Divider under the brand block (MAIR-1102) is the only separator: none inside the form.
  assert.doesNotMatch(/<form[\s\S]*<\/form>/.exec(view.html)[0], /<hr|role="separator"/, 'no « ou » separator without a passkey button');
  assert.match(view.html, /<button[^>]*type="submit" data-variant="solid" data-tone="primary"[^>]*>(?:(?!<\/button>)[\s\S])*?Se connecter(?:(?!<\/button>)[\s\S])*<\/button>/);
  assert.doesNotMatch(view.html, /role="(alert|status)"/);
});

test('configured module URLs do not add application navigation to Login', async () => {
  const previousAdmin = process.env.ADMINISTRATION_FRONT_URL;
  const previousMessages = process.env.MESSAGE_FRONT_URL;
  process.env.ADMINISTRATION_FRONT_URL = 'https://admin.mairie.test/';
  process.env.MESSAGE_FRONT_URL = 'javascript:alert(1)';
  try {
    await renderLogin();
    assertStandalone(view.html);
    assert.doesNotMatch(view.html, /Tableau de bord|Projets|Messagerie|Administration|javascript:alert/);
    assert.deepEqual(window.location.assigned, []);
    assert.deepEqual(front.browserCalls, []);
  } finally {
    if (previousAdmin === undefined) delete process.env.ADMINISTRATION_FRONT_URL;
    else process.env.ADMINISTRATION_FRONT_URL = previousAdmin;
    if (previousMessages === undefined) delete process.env.MESSAGE_FRONT_URL;
    else process.env.MESSAGE_FRONT_URL = previousMessages;
  }
});

test('redirect only accepts an absolute URL on a configured front origin', () => {
  const previous = process.env.CALENDAR_FRONT_URL;
  process.env.CALENDAR_FRONT_URL = 'https://calendar.mairie.test/';
  try {
    const fallback = 'https://dashboard.mairie.test/';
    assert.equal(resolveLoginRedirect('https://calendar.mairie.test/events?id=42'), 'https://calendar.mairie.test/events?id=42');
    for (const candidate of [undefined, ['https://calendar.mairie.test/'], '//evil.com', 'javascript:alert(1)', 'http://%', 'https://evil.com/', 'https://calendar.mairie.test.evil.com/', 'https://user@calendar.mairie.test/']) {
      assert.equal(resolveLoginRedirect(candidate), fallback);
    }
  } finally {
    if (previous === undefined) delete process.env.CALENDAR_FRONT_URL;
    else process.env.CALENDAR_FRONT_URL = previous;
  }
});

test('Dashboard remains the default when Projects is not configured', async () => {
  delete process.env.PROJECT_FRONT_URL;
  assert.equal(resolveLoginRedirect(undefined), 'https://dashboard.mairie.test/');
  await renderLogin();
  assert.match(view.html, /<form/);
});

test('invalid configured front URLs never authorize a redirect', () => {
  const previousCalendar = process.env.CALENDAR_FRONT_URL;
  const previousEmail = process.env.EMAIL_FRONT_URL;
  const previousDashboard = process.env.DASHBOARD_FRONT_URL;
  process.env.CALENDAR_FRONT_URL = 'http://%';
  process.env.EMAIL_FRONT_URL = 'ftp://files.mairie.test/';
  try {
    const fallback = 'https://dashboard.mairie.test/';
    assert.equal(resolveLoginRedirect('https://calendar.mairie.test/events'), fallback);
    assert.equal(resolveLoginRedirect('https://files.mairie.test/'), fallback);
    process.env.DASHBOARD_FRONT_URL = 'http://%';
    assert.equal(resolveLoginRedirect('https://calendar.mairie.test/events'), undefined);
  } finally {
    if (previousCalendar === undefined) delete process.env.CALENDAR_FRONT_URL;
    else process.env.CALENDAR_FRONT_URL = previousCalendar;
    if (previousEmail === undefined) delete process.env.EMAIL_FRONT_URL;
    else process.env.EMAIL_FRONT_URL = previousEmail;
    if (previousDashboard === undefined) delete process.env.DASHBOARD_FRONT_URL;
    else process.env.DASHBOARD_FRONT_URL = previousDashboard;
  }
});

test('a successful sign-in returns to the requested page', async () => {
  const previous = process.env.CALENDAR_FRONT_URL;
  process.env.CALENDAR_FRONT_URL = 'https://calendar.mairie.test/';
  try {
    api.on('POST', LOGIN, sessionReply('access-token'));
    await renderLogin({ redirect: 'https://calendar.mairie.test/events?id=42' });
    await typeInto('email', 'alice@mairie.test');
    await typeInto('password', 'S3cret!');
    await submit();
    await view.waitFor((current) => current.includes('Connexion réussie.'));
    assert.deepEqual(window.location.assigned, [handoff('https://calendar.mairie.test/events?id=42')]);
  } finally {
    if (previous === undefined) delete process.env.CALENDAR_FRONT_URL;
    else process.env.CALENDAR_FRONT_URL = previous;
  }
});

for (const { name, params, destination } of [
  { name: 'the Calendar returnUrl keeps its path and query', params: { returnUrl: 'https://calendar.mairie.test/events?id=42' }, destination: 'https://calendar.mairie.test/events?id=42' },
  { name: 'the Projects returnUrl keeps its path and query', params: { returnUrl: 'https://projects.mairie.test/projects?view=board' }, destination: 'https://projects.mairie.test/projects?view=board' },
  { name: 'redirect takes precedence over returnUrl', params: { redirect: 'https://projects.mairie.test/projects', returnUrl: 'https://calendar.mairie.test/events' }, destination: 'https://projects.mairie.test/projects' },
  { name: 'a foreign returnUrl uses Dashboard', params: { returnUrl: 'https://outside.mairie.test/events' }, destination: 'https://dashboard.mairie.test/' },
  { name: 'a malformed returnUrl uses Dashboard', params: { returnUrl: '//calendar.mairie.test/events' }, destination: 'https://dashboard.mairie.test/' },
  { name: 'repeated returnUrl parameters use Dashboard', params: { returnUrl: ['https://calendar.mairie.test/events', 'https://projects.mairie.test/projects'] }, destination: 'https://dashboard.mairie.test/' },
  { name: 'an invalid explicit redirect cannot fall through to returnUrl', params: { redirect: 'https://outside.mairie.test/', returnUrl: 'https://calendar.mairie.test/events' }, destination: 'https://dashboard.mairie.test/' },
]) {
  test(`a successful sign-in handles ${name}`, async () => {
    const previous = process.env.CALENDAR_FRONT_URL;
    process.env.CALENDAR_FRONT_URL = 'https://calendar.mairie.test/';
    try {
      api.on('POST', LOGIN, sessionReply('access-token'));
      await renderLogin(params);
      await typeInto('email', 'alice@mairie.test');
      await typeInto('password', 'S3cret!');
      await submit();
      await view.waitFor((current) => current.includes('Connexion réussie.'));
      assert.deepEqual(window.location.assigned, [handoff(destination)]);
    } finally {
      if (previous === undefined) delete process.env.CALENDAR_FRONT_URL;
      else process.env.CALENDAR_FRONT_URL = previous;
    }
  });
}

test('an empty submission is refused in the page without any network call', async () => {
  await renderLogin();

  await submit();

  // MAIR-1261 (F1 Cas 2): the mock-up's field messages, one under each field, and no page alert.
  assert.deepEqual(alertTexts(view.html), ['Renseignez votre email professionnel.', 'Renseignez votre mot de passe.']);
  assert.match(view.html, /<input[^>]*id="email"[^>]*aria-invalid="true"/);
  assert.deepEqual(front.browserCalls, []);
  assert.deepEqual(api.requests, []);
});

test('valid credentials sign the user in: the cookie is set, the success is rendered and the browser leaves', async () => {
  api.on('POST', LOGIN, sessionReply('access-token'));
  await renderLogin();

  await typeInto('email', '  alice@mairie.test ');
  await typeInto('password', 'S3cret!');
  assert.match(view.html, /<input[^>]*id="email"[^>]*value="  alice@mairie\.test "/);
  assert.match(view.html, /<input[^>]*id="password"[^>]*value="S3cret!"/);

  await submit();
  const html = await view.waitFor((current) => current.includes('role="status"'));

  assert.match(html, /<div[^>]*role="status" data-tone="success"[\s\S]*?Connexion réussie\./);
  assert.match(html, /<input[^>]*id="password"[^>]*value=""/, 'the password is cleared once sent');
  assert.match(html, /<button[^>]*type="submit" data-variant="solid" data-tone="primary"[^>]*>(?:(?!<\/button>)[\s\S])*?Se connecter(?:(?!<\/button>)[\s\S])*<\/button>/);
  assert.deepEqual(front.browserCalls, [{ method: 'POST', path: '/api/auth/login' }, { method: 'GET', path: '/api/security-alert' }]);
  assert.deepEqual(upstream(), ['POST /api/v1/auth/login no-cookie', 'GET /api/v1/user/me/security-alert/ no-cookie']);
  assert.deepEqual(api.requests[0].body, { email: 'alice@mairie.test', password: 'S3cret!', device_info: USER_AGENT });
  assert.equal(front.cookies.get('accessToken'), 'access-token');
  assert.deepEqual(window.location.assigned, [handoff('https://dashboard.mairie.test/')]);
});

// MAIR-773 F9: a session of the agent was used from another device; the next sign-in shows it before the module.
const pendingAlert = (level) => ({ id: 12, level, ip_address: '92.184.10.1', device_info: USER_AGENT, created_at: '2026-11-23T08:12:00+00:00' });

test('MAIR-773 a pending alert shows « Activité inhabituelle », then « J’ai compris » marks it read and opens the module', async () => {
  api.on('POST', LOGIN, sessionReply('access-token'));
  api.on('GET', ALERT, { body: pendingAlert('certain') });
  api.on('POST', ACKNOWLEDGE, { status: 204, outOfContract: true });
  await renderLogin();
  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'S3cret!');
  await submit();

  const html = await view.waitFor((current) => current.includes('Activité inhabituelle sur votre compte'));
  assert.match(html, /Quelqu’un a essayé d’utiliser votre session depuis un autre appareil\./);
  assert.match(html, /92\.184\.xxx\.xxx/);
  assert.doesNotMatch(html, /92\.184\.10\.1/);
  assert.deepEqual(window.location.assigned, [], 'the module waits until the alert is read');

  await view.click((props, text, tag) => tag === 'button' && text.includes('J’ai compris, continuer'));
  await view.waitFor(() => window.location.assigned.length > 0);
  assert.deepEqual(upstream(), ['POST /api/v1/auth/login no-cookie', 'GET /api/v1/user/me/security-alert/ no-cookie', 'POST /api/v1/user/me/security-alert/{alertId}/acknowledge/ no-cookie']);
  assert.equal(api.requests[2].headers.authorization, 'Bearer access-token');
  assert.deepEqual(window.location.assigned, [handoff('https://dashboard.mairie.test/')]);
});

test('MAIR-773 « Ce n’était pas moi » marks the alert read and opens the forgotten-password page with the e-mail', async () => {
  api.on('POST', LOGIN, sessionReply('access-token'));
  api.on('GET', ALERT, { body: pendingAlert('possible') });
  api.on('POST', ACKNOWLEDGE, { status: 204, outOfContract: true });
  await renderLogin();
  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'S3cret!');
  await submit();

  const html = await view.waitFor((current) => current.includes('Activité inhabituelle sur votre compte'));
  assert.match(html, /peut-être vous après un changement de réseau/);
  await view.click((props, text, tag) => tag === 'button' && text.includes('Ce n’était pas moi'));
  await view.waitFor(() => window.location.assigned.length > 0);
  assert.equal(api.requests.at(-1).template, ACKNOWLEDGE);
  assert.deepEqual(window.location.assigned, ['/forgot-password?email=alice%40mairie.test&redirect=https%3A%2F%2Fdashboard.mairie.test%2F']);
});

test('refused credentials are rendered as the page message, without a session', async () => {
  api.on('POST', LOGIN, apiError(401, 'Invalid credentials'));
  await renderLogin();

  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'wrong');
  await submit();
  const html = await view.waitFor((current) => current.includes('role="alert"'));

  // MAIR-1261 (F1 Cas 1): « Identifiants incorrects. » with the hint as description, once.
  assertErrorMessage(html, 'Identifiants incorrects.Vérifiez votre email et votre mot de passe.');
  assert.equal(front.cookies.get('accessToken'), undefined);
  assert.deepEqual(window.location.assigned, []);
  assert.match(html, /<button[^>]*type="submit" data-variant="solid" data-tone="primary"[^>]*>(?:(?!<\/button>)[\s\S])*?Se connecter(?:(?!<\/button>)[\s\S])*<\/button>/);
});

test('a first connection switches to the password change form, then signs in with the new password', async () => {
  let logins = 0;
  api.on('POST', LOGIN, () => (logins++ === 0
    ? firstConnection()
    : sessionReply('fresh-access-token')));
  api.on('POST', FORCE_CHANGE, { status: 200 });
  await renderLogin({ redirect: 'https://projects.mairie.test/projects?view=board' });

  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'temporary');
  await submit();
  const change = await view.waitFor((current) => current.includes('Nouveau mot de passe'));

  assert.match(change, /<h1[^>]*>Nouveau mot de passe<\/h1>/);
  assertStandalone(change);
  assert.match(change, /Pour finaliser votre première connexion, choisissez un nouveau mot de passe\./);
  assert.match(change, /<input[^>]*id="new-password"[^>]*type="password"/);
  assert.match(change, /<input[^>]*id="new-password-confirmation"[^>]*type="password"/);
  assert.match(change, /<button[^>]*type="submit" data-variant="solid" data-tone="primary"[^>]*>(?:(?!<\/button>)[\s\S])*?Modifier le mot de passe(?:(?!<\/button>)[\s\S])*<\/button>/);
  assert.doesNotMatch(change, /id="email"/);
  assert.equal(front.cookies.get('passwordChangeToken'), '00000000-0000-4000-8000-000000000001', 'the one-time token stays in an HttpOnly cookie');
  assert.equal(front.cookies.get('accessToken'), undefined);

  // MAIR-875 F2, MAIR-757: the 12-character rule is checked before the confirmation and before any call (Core API
  // checks the common passwords and the identity; there is no digits-and-letters rule any more).
  assert.match(change, /12 caractères minimum\. Évitez les mots de passe courants, votre e-mail, votre prénom et votre nom\./);
  for (const weak of ['court1', 'onze-signes']) {
    await typeInto('new-password', weak);
    await typeInto('new-password-confirmation', weak);
    await submit();
    assert.match(view.text(), /Utilisez au moins 12 caractères\./);
    assert.deepEqual(upstream(), ['POST /api/v1/auth/login no-cookie']);
  }

  await typeInto('new-password', 'N3w-secret-pass');
  await typeInto('new-password-confirmation', 'other');
  await submit();
  // MAIR-1261 (F2 Cas 3): the mismatch is said under the confirmation field.
  assert.deepEqual(alertTexts(view.html), ['Les deux mots de passe ne correspondent pas.']);
  assert.match(view.html, /<input[^>]*id="new-password-confirmation"[^>]*aria-invalid="true"/);
  assert.deepEqual(upstream(), ['POST /api/v1/auth/login no-cookie']);

  await typeInto('new-password-confirmation', 'N3w-secret-pass');
  await submit();
  const html = await view.waitFor((current) => current.includes('Connexion réussie.'));

  assert.match(html, /<h1[^>]*>Connexion<\/h1>/);
  assert.match(html, /<div[^>]*role="status" data-tone="success"[\s\S]*?Connexion réussie\./);
  assert.deepEqual(front.browserCalls.map((call) => call.path), ['/api/auth/login', '/api/auth/force_change_password', '/api/auth/login', '/api/security-alert']);
  assert.deepEqual(upstream(), ['POST /api/v1/auth/login no-cookie', 'POST /api/v1/auth/force_change_password no-cookie', 'POST /api/v1/auth/login no-cookie', 'GET /api/v1/user/me/security-alert/ no-cookie']);
  assert.equal(api.requests[2].body.password, 'N3w-secret-pass');
  assert.equal(front.cookies.get('accessToken'), 'fresh-access-token');
  assert.deepEqual(window.location.assigned, [handoff('https://projects.mairie.test/projects?view=board')]);
});

test('a first connection without a requested page ends on Dashboard', async () => {
  let logins = 0;
  api.on('POST', LOGIN, () => (logins++ === 0
    ? firstConnection()
    : sessionReply('fresh-access-token')));
  api.on('POST', FORCE_CHANGE, { status: 200 });
  await renderLogin();
  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'temporary');
  await submit();
  await view.waitFor((current) => current.includes('Nouveau mot de passe'));
  await typeInto('new-password', 'N3w-secret-pass');
  await typeInto('new-password-confirmation', 'N3w-secret-pass');
  await submit();
  await view.waitFor((current) => current.includes('Connexion réussie.'));
  assert.deepEqual(window.location.assigned, [handoff('https://dashboard.mairie.test/')]);
});

// MAIR-1417: the API refuses a password used recently with a 409 `password_reused` and keeps the one-time token.
test('MAIR-1417 a reused first password shows its own message, keeps the screen, the input and the token, then a new one signs in', async () => {
  let logins = 0;
  let changes = 0;
  api.on('POST', LOGIN, () => (logins++ === 0 ? firstConnection() : sessionReply('fresh-access-token')));
  api.on('POST', FORCE_CHANGE, () => (changes++ === 0
    ? apiError(409, 'password_reused: this password was used recently, choose a new one.')
    : { status: 200 }));
  await renderLogin();
  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'temporary');
  await submit();
  await view.waitFor((current) => current.includes('Nouveau mot de passe'));
  await typeInto('new-password', 'N3w-secret-pass');
  await typeInto('new-password-confirmation', 'N3w-secret-pass');
  await submit();
  const refused = await view.waitFor((current) => current.includes('déjà été utilisé'));

  assertErrorMessage(refused, 'Ce mot de passe a déjà été utilisé, choisissez-en un nouveau.');
  assert.match(refused, /<h1[^>]*>Nouveau mot de passe<\/h1>/);
  for (const id of ['new-password', 'new-password-confirmation']) {
    const [input] = view.hostElements((props) => props.id === id);
    assert.equal(input.props.value, 'N3w-secret-pass');
  }
  assert.equal(front.cookies.get('passwordChangeToken'), '00000000-0000-4000-8000-000000000001', 'the one-time token is kept for a retry');
  assert.equal(front.cookies.get('accessToken'), undefined);
  assert.deepEqual(window.location.assigned, []);

  await typeInto('new-password', 'An0ther-secret-pass');
  await typeInto('new-password-confirmation', 'An0ther-secret-pass');
  await submit();
  await view.waitFor((current) => current.includes('Connexion réussie.'));
  assert.deepEqual(api.calls(FORCE_CHANGE, 'POST').map((call) => call.body), [
    { new_password: 'N3w-secret-pass', token: '00000000-0000-4000-8000-000000000001' },
    { new_password: 'An0ther-secret-pass', token: '00000000-0000-4000-8000-000000000001' },
  ]);
  assert.equal(front.cookies.get('accessToken'), 'fresh-access-token');
  assert.deepEqual(window.location.assigned, [handoff('https://dashboard.mairie.test/')]);
});

test('an unreachable API is rendered as the unavailable-service message', async () => {
  api.on('POST', LOGIN, { dropConnection: true });
  await renderLogin();

  await typeInto('email', 'alice@mairie.test');
  await typeInto('password', 'S3cret!');
  await submit();
  const html = await view.waitFor((current) => current.includes('role="alert"'));

  assertErrorMessage(html, 'Le service de connexion est indisponible.');
  assert.equal(front.cookies.get('accessToken'), undefined);
});

test('MAIR-895: the sign-in screen offers no single-account sign-in and ignores keycloakError', async () => {
  await renderLogin({ redirect: 'https://projects.mairie.test/', keycloakError: 'account' });
  assert.doesNotMatch(view.html, /compte unique|keycloak/i);
  assert.doesNotMatch(view.html, /role="alert"/);
  assert.match(view.html, /<button[^>]*type="submit"[^>]*>Se connecter<\/button>/);
  assert.deepEqual(upstream(), []);
});

test('MAIR-900: resumeSession is ignored, the form is shown and no renewal is requested', async () => {
  const previous = process.env.LOGIN_FRONT_URL;
  process.env.LOGIN_FRONT_URL = 'https://login.mairie.test/';
  try {
    await renderLogin({ redirect: 'https://projects.mairie.test/', resumeSession: '1' });
    assert.doesNotMatch(view.text(), /Reprise de votre session/);
    assert.match(view.html, /<button[^>]*type="submit"[^>]*>Se connecter<\/button>/);
    assert.deepEqual(upstream(), []);
  } finally {
    if (previous === undefined) delete process.env.LOGIN_FRONT_URL;
    else process.env.LOGIN_FRONT_URL = previous;
  }
});

test('MAIR-900 / MAIR-1267: the logout page, the Logout component and the session owner handlers are gone', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  assert.equal(fs.existsSync(path.join(root, 'src/app/logout')), false);
  assert.equal(fs.existsSync(path.join(root, 'src/components/Logout')), false);
  // The single front renews and ends its session through its own BFF: Login only opens sessions.
  assert.equal(fs.existsSync(path.join(root, 'src/app/api/auth/logout')), false);
  assert.equal(fs.existsSync(path.join(root, 'src/app/api/auth/refresh')), false);
  assert.equal(fs.existsSync(path.join(root, 'src/lib/server-session.ts')), false);
});
