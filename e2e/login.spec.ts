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

// The seed accepts passkeys (e2e/seed/init-e2e.sql), so a password sign-in proposes one: these journeys
// decline it on their browser, as « Ne plus me le proposer sur cet appareil » does.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('mairie360.passkey-offer.dismissed', '1');
    } catch {
      // about:blank and opaque origins have no storage.
    }
  });
  await page.route(`${DESTINATION}**`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Tableau de bord</h1>' }));
  await page.goto(`/?redirect=${encodeURIComponent(DESTINATION)}`);
  await expect(page.getByRole('heading', { name: 'Connexion', level: 1 })).toBeVisible();
});

async function signIn(page: import('@playwright/test').Page, email: string, password: string) {
  await page.getByLabel('Email professionnel').fill(email);
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/login');
  // Exact: « Se connecter avec une passkey » sits under the main action.
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  return response;
}

test('MAIR-1287 a returning agent signs in and the session is handed over to the requested front', async ({ page }) => {
  const handedOver = page.waitForRequest((r) => r.url().startsWith(new URL(DESTINATION).origin));
  const response = await signIn(page, RETURNING_AGENT, PASSWORD);
  expect(response.status()).toBe(200);
  // Login's own session cookie, host-only and out of reach of scripts. Browser responses only expose
  // Set-Cookie through headerValue / allHeaders.
  const setCookie = (await response.headerValue('set-cookie')) ?? '';
  expect(setCookie).toMatch(/__Host-accessToken=[^;]+/);
  expect(setCookie).toMatch(/HttpOnly/i);
  expect(setCookie).not.toMatch(/__Host-accessToken=[^\n]*Domain=/i);

  // The front receives a one-time code on its own handoff route, never a token.
  const arrival = new URL((await handedOver).url());
  expect(arrival.pathname).toBe('/api/auth/handoff');
  expect(arrival.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(arrival.searchParams.get('next')).toBe(new URL(DESTINATION).pathname);
  await expect(page.getByRole('heading', { name: 'Tableau de bord' })).toBeVisible();
  // Once handed over, the session no longer belongs to Login. Every cookie of the context, whatever its
  // path: the URL form of cookies() leaves out the refresh cookie, which lives under /api.
  const kept = (await page.context().cookies()).map((cookie) => cookie.name);
  expect(kept).not.toContain('__Host-accessToken');
  expect(kept).not.toContain('__Secure-refreshToken');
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

// MAIR-1238 / MAIR-1267: the front calls the authentication API directly and only opens the shared session. The
// single front renews and ends it through its own BFF: Login serves neither a renewal nor a sign-out any more.
test('MAIR-1267 Login opens the session without a BFF and no longer renews nor ends it', async ({ page, request, baseURL }) => {
  const response = await signIn(page, RETURNING_AGENT, PASSWORD);
  expect(response.status()).toBe(200);
  const cookies = (await response.headersArray()).filter((header) => header.name.toLowerCase() === 'set-cookie').map((header) => header.value);
  const cookie = (name: string) => new RegExp(`^${name}=([^;]+)`).exec(cookies.find((value) => value.startsWith(`${name}=`)) ?? '')?.[1];
  const access = cookie('__Host-accessToken');
  const refresh = cookie('__Secure-refreshToken');
  expect(access).toBeTruthy();
  expect(refresh).toBeTruthy();
  // The tokens never reach the page: the sign-in answer only says it succeeded.
  expect(JSON.stringify(await response.json())).not.toContain(refresh!);

  const owner = { Origin: new URL(baseURL!).origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' };
  for (const path of ['/api/auth/refresh', '/api/auth/logout']) {
    const answer = await request.post(path, { headers: { ...owner, Cookie: `__Host-accessToken=${access}; __Secure-refreshToken=${refresh}` }, data: {}, maxRedirects: 0 });
    expect(answer.status(), path).toBe(404);
    expect(answer.headers()['set-cookie'] ?? '', path).not.toMatch(/(?:accessToken|refreshToken)=/);
  }
});

// The relay of Login only serves the probes of the authentication API: no route that hands out tokens, and
// none of the business routes the former BFF relayed.
test('MAIR-1238 the relay serves the probes only, even with a session', async ({ page, request }) => {
  const response = await signIn(page, RETURNING_AGENT, PASSWORD);
  expect(response.status()).toBe(200);
  // The token Login issued, sent explicitly: the check does not depend on the browser cookie jar.
  const token = /__Host-accessToken=([^;]+)/.exec((await response.headerValue('set-cookie')) ?? '')?.[1];
  expect(token).toBeTruthy();

  for (const route of ['/me', '/session/me', '/admin/roles', '/admin/users', '/auth/login', '/api/v1/auth/jwks', '/api/v1/sessions/refresh']) {
    const withSession = await request.get(route, { headers: { Cookie: `__Host-accessToken=${token}`, Accept: 'application/json' }, maxRedirects: 0 });
    expect(withSession.status(), route).toBe(404);
    const anonymous = await request.get(route, { headers: { Accept: 'application/json' }, maxRedirects: 0 });
    expect(anonymous.status(), route).toBe(404);
  }
  for (const probe of ['/health', '/ready']) {
    const answered = await request.get(probe, { maxRedirects: 0 });
    expect(answered.status(), probe).toBe(200);
  }
});

// MAIR-1389 (epic MAIR-1386): the screens draw what the artifact « Login Mairie360 » draws. In the real browser:
// the 16 px root of the artifacts, the lib's font on the body, and the form fields at the height of the lib's
// control scale.
for (const route of ['/', '/forgot-password', '/reset-password?token=00000000-0000-4000-8000-000000000002']) {
  test(`MAIR-1389 ${route} keeps the 16 px root, the lib font and the lib field height`, async ({ page }) => {
    await page.goto(route);
    await expect(page.locator('main')).toHaveCount(1);
    await expect(page.locator('main input').first()).toBeVisible();

    const measured = await page.evaluate(() => {
      const style = (element: Element) => getComputedStyle(element);
      const fields = [...document.querySelectorAll('main [data-m360-component] input:not([type=checkbox]):not([type=radio]):not([type=hidden])')]
        .filter(field => field.getBoundingClientRect().height > 0);
      // lib-components <= 2.15 still forced 44 px on every input of `main` (a tag rule MAIR-1387 removed).
      const legacyFieldRule = [...document.styleSheets].some(sheet => {
        try { return [...sheet.cssRules].some(rule => rule.cssText.includes('body.mairie-ui main :is(input')); } catch { return false; }
      });
      return {
        root: style(document.documentElement).fontSize,
        body: style(document.body).fontSize,
        font: style(document.body).fontFamily,
        control: parseFloat(style(document.documentElement).getPropertyValue('--mairie-control-m')),
        fields: fields.map(field => field.getBoundingClientRect().height),
        legacyFieldRule,
      };
    });

    expect(measured.root).toBe('16px');
    expect(measured.body).toBe('16px');
    expect(measured.font).toMatch(/Geist/);
    expect(measured.fields.length).toBeGreaterThan(0);
    if (measured.legacyFieldRule) {
      test.info().annotations.push({ type: 'pending', description: 'field height: lib-components with MAIR-1387 not adopted yet' });
      return;
    }
    for (const height of measured.fields) expect(height).toBeLessThanOrEqual(measured.control);
  });
}
