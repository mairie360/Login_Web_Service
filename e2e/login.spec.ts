import { expect, test } from '@playwright/test';

// Critical journeys of the Login front, on the real stack of docker-compose-e2e.yml (authentication
// API, seeded database): a returning agent signs in and is sent to the requested front, the session is
// renewed then closed, a first sign-in asks for a new password, wrong credentials and a sign-in posted
// from another site are refused. The texts asserted are the French ones displayed on screen.

// Seeded users of init-test.sql, both with the template password of the Database repository.
const PASSWORD = 'password_template';
const RETURNING_AGENT = 'perf-tester@mairie360.fr';
const FIRST_SIGN_IN = 'membre-lecteur@mairie360.fr';
// Front the agent asked for: not part of the stack, the browser request is answered here.
const DESTINATION = process.env.E2E_DASHBOARD_URL ?? 'http://dashboard.e2e.invalid/';

test.beforeEach(async ({ page }) => {
  await page.route(`${DESTINATION}**`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Tableau de bord</h1>' }));
  await page.goto(`/?redirect=${encodeURIComponent(DESTINATION)}`);
  await expect(page.getByRole('heading', { name: 'Connexion', level: 1 })).toBeVisible();
});

async function signIn(page: import('@playwright/test').Page, email: string, password: string) {
  await page.getByLabel('Email professionnel').fill(email);
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/login');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  return response;
}

test('a returning agent signs in and is sent to the requested front', async ({ page, baseURL }) => {
  const response = await signIn(page, RETURNING_AGENT, PASSWORD);
  expect(response.status()).toBe(200);
  // The shared session cookie the other fronts read, out of reach of scripts. Browser responses
  // only expose Set-Cookie through headerValue / allHeaders.
  const setCookie = (await response.headerValue('set-cookie')) ?? '';
  expect(setCookie).toMatch(/accessToken=[^;]+/);
  expect(setCookie).toMatch(/HttpOnly/i);
  // ...and the browser actually keeps it for the fronts' origin (COOKIE_DOMAIN matches it).
  const stored = (await page.context().cookies()).find((cookie) => cookie.name === 'accessToken');
  expect(stored?.httpOnly).toBe(true);
  // Compared with the Login origin, not page.url(): the page may already be on the destination front.
  expect(stored?.domain.replace(/^\./, '')).toBe(new URL(baseURL!).hostname);

  await page.waitForURL(DESTINATION);
  await expect(page.getByRole('heading', { name: 'Tableau de bord' })).toBeVisible();
});

test('a first sign-in asks for a new password before opening a session', async ({ page }) => {
  const response = await signIn(page, FIRST_SIGN_IN, PASSWORD);
  expect(response.status()).toBe(200);
  expect((await response.headerValue('set-cookie')) ?? '').not.toMatch(/accessToken=/);

  await expect(page.getByRole('heading', { name: 'Nouveau mot de passe', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Modifier le mot de passe' })).toBeVisible();
  expect(new URL(page.url()).origin).not.toBe(new URL(DESTINATION).origin);
});

test('wrong credentials are refused without a session', async ({ page }) => {
  const response = await signIn(page, RETURNING_AGENT, 'not-the-password');
  expect(response.status()).toBeGreaterThanOrEqual(400);
  expect((await response.headerValue('set-cookie')) ?? '').not.toMatch(/accessToken=/);

  await expect(page.getByRole('alert').filter({ hasText: 'Identifiants incorrects.' })).toContainText('Vérifiez votre email et votre mot de passe.');
  await expect(page.getByRole('heading', { name: 'Connexion', level: 1 })).toBeVisible();
});

test('a sign-in posted from another site is refused', async ({ request }) => {
  const response = await request.post('/api/auth/login', {
    headers: { Origin: 'https://attaquant.example', 'Sec-Fetch-Site': 'cross-site' },
    data: { email: RETURNING_AGENT, password: PASSWORD },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(403);
  expect(response.headers()['set-cookie'] ?? '').not.toMatch(/accessToken=/);
});

// MAIR-1238: the front calls the authentication API directly. The session it opens is the shared one: the
// refresh cookie renews it at the API (a new pair of cookies), and the logout ends it there for good.
test('MAIR-1238 the session opened without a BFF is renewed, then closed at the authentication API', async ({ page, request, baseURL }) => {
  const response = await signIn(page, RETURNING_AGENT, PASSWORD);
  expect(response.status()).toBe(200);
  const cookies = (await response.headersArray()).filter((header) => header.name.toLowerCase() === 'set-cookie').map((header) => header.value);
  const cookie = (name: string) => new RegExp(`^${name}=([^;]+)`).exec(cookies.find((value) => value.startsWith(`${name}=`)) ?? '')?.[1];
  const access = cookie('accessToken');
  const refresh = cookie('refreshToken');
  expect(access).toBeTruthy();
  expect(refresh).toBeTruthy();
  // The tokens never reach the page: the sign-in answer only says it succeeded.
  expect(JSON.stringify(await response.json())).not.toContain(refresh!);

  const owner = { Origin: new URL(baseURL!).origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' };
  const renewed = await request.post('/api/auth/refresh', { headers: { ...owner, Cookie: `refreshToken=${refresh}` }, data: {}, maxRedirects: 0 });
  expect(renewed.status()).toBe(200);
  const renewedCookies = renewed.headersArray().filter((header) => header.name.toLowerCase() === 'set-cookie').map((header) => header.value);
  const rotated = /^refreshToken=([^;]+)/.exec(renewedCookies.find((value) => value.startsWith('refreshToken=')) ?? '')?.[1];
  const renewedAccess = /^accessToken=([^;]+)/.exec(renewedCookies.find((value) => value.startsWith('accessToken=')) ?? '')?.[1];
  expect(rotated).toBeTruthy();
  expect(rotated).not.toBe(refresh);
  expect(renewedAccess).toBeTruthy();

  const closed = await request.post('/api/auth/logout', { headers: { ...owner, Cookie: `accessToken=${renewedAccess}; refreshToken=${rotated}` }, data: {}, maxRedirects: 0 });
  expect(closed.status()).toBe(200);
  expect((await closed.json()).session_revoked).toBe(true);

  // The session is closed at the API: its refresh token no longer renews anything.
  const afterLogout = await request.post('/api/auth/refresh', { headers: { ...owner, Cookie: `refreshToken=${rotated}` }, data: {}, maxRedirects: 0 });
  expect(afterLogout.status()).toBe(401);
});

// The relay of Login only serves the probes of the authentication API: no route that hands out tokens, and
// none of the business routes the former BFF relayed.
test('MAIR-1238 the relay serves the probes only, even with a session', async ({ page, request }) => {
  const response = await signIn(page, RETURNING_AGENT, PASSWORD);
  expect(response.status()).toBe(200);
  // The token Login issued, sent explicitly: the check does not depend on the browser cookie jar.
  const token = /accessToken=([^;]+)/.exec((await response.headerValue('set-cookie')) ?? '')?.[1];
  expect(token).toBeTruthy();

  for (const route of ['/me', '/session/me', '/admin/roles', '/admin/users', '/auth/login', '/api/v1/auth/jwks', '/api/v1/sessions/refresh']) {
    const withSession = await request.get(route, { headers: { Cookie: `accessToken=${token}`, Accept: 'application/json' }, maxRedirects: 0 });
    expect(withSession.status(), route).toBe(404);
    const anonymous = await request.get(route, { headers: { Accept: 'application/json' }, maxRedirects: 0 });
    expect(anonymous.status(), route).toBe(404);
  }
  for (const probe of ['/health', '/ready']) {
    const answered = await request.get(probe, { maxRedirects: 0 });
    expect(answered.status(), probe).toBe(200);
  }
});
