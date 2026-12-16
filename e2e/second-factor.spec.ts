import { expect, test, type Page } from '@playwright/test';
import { declinePasskeyOffer, expectSignedIn, openSignIn, PASSWORD, serveDestination, sessionCookieOf, signIn, signOutLocally, AUTHENTICATOR_SEED, totpCode, totpStep } from './support/journeys';

// Second step of the sign-in (mock-up F6) on the real stack: accounts whose authenticator factor the
// stack sealed at start-up (seed/seal-totp.mjs) get no session from their password; the code of the
// application or a backup code opens it through /api/auth/login/2fa. Wrong codes are refused, and the
// fifth one ends the login session: the agent starts again from the password.
//
// The API's rate limit (429 with Retry-After, « Trop de tentatives. ») is off in this stack
// (RATE_LIMIT_ENABLED=false, every journey comes from one address): tests/login-two-factor.test.cjs and
// TwoFactorStep.test.jsx cover that answer.

const TOTP_ACCOUNT = 'agent-totp@mairie360.fr';
const BACKUP_ACCOUNT = 'agent-secours@mairie360.fr';
const LOCKED_OUT_ACCOUNT = 'agent-code-errone@mairie360.fr';
// Seeded for BACKUP_ACCOUNT (seed/init-e2e.sql), one per attempt: a retry cannot reuse a spent code.
const BACKUP_CODES = ['SEC2-ABCD', 'SEC3-WXYZ'];

test.beforeEach(async ({ page }) => {
  await declinePasskeyOffer(page);
  await serveDestination(page);
  await openSignIn(page);
});

/** Correct password of a protected account: no session, the code step instead. */
async function passwordStep(page: Page, email: string) {
  const response = await signIn(page, email, PASSWORD);
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ requiresTwoFactor: true });
  expect(await sessionCookieOf(response)).toBeUndefined();
  await expect(page.getByRole('heading', { name: 'Code de vérification', level: 1 })).toBeVisible();
}

async function submitCode(page: Page, label: string, code: string) {
  await page.getByLabel(label, { exact: true }).fill(code);
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/login/2fa');
  await page.getByRole('button', { name: 'Vérifier' }).click();
  return response;
}

/**
 * A code of the application the API has not seen yet. It refuses a time step already used, and accepts one
 * step of drift: a retried attempt (same 30 seconds) takes the next step.
 */
function freshCode(retry: number) {
  return totpCode(AUTHENTICATOR_SEED, totpStep() + retry);
}

test('MAIR-1324 an account protected by an authenticator application signs in with its code', async ({ page }, testInfo) => {
  await passwordStep(page, TOTP_ACCOUNT);

  const response = await submitCode(page, 'Code de vérification', freshCode(testInfo.retry));
  expect(response.status()).toBe(200);
  expect(await sessionCookieOf(response)).toBeTruthy();
  await expectSignedIn(page);
});

test('MAIR-1324 a backup code opens the session once, then is refused as already used', async ({ page }, testInfo) => {
  const code = BACKUP_CODES[testInfo.retry] ?? BACKUP_CODES[BACKUP_CODES.length - 1];
  await passwordStep(page, BACKUP_ACCOUNT);
  await page.getByRole('button', { name: 'Utiliser un code de secours' }).click();
  await expect(page.getByRole('heading', { name: 'Code de secours', level: 1 })).toBeVisible();

  const response = await submitCode(page, 'Code de secours', code);
  expect(response.status()).toBe(200);
  expect(await sessionCookieOf(response)).toBeTruthy();
  await expectSignedIn(page);

  // Same code at the next sign-in: refused with its own message, no session.
  await signOutLocally(page);
  await openSignIn(page);
  await passwordStep(page, BACKUP_ACCOUNT);
  await page.getByRole('button', { name: 'Utiliser un code de secours' }).click();
  const reused = await submitCode(page, 'Code de secours', code);
  expect(reused.status()).toBe(401);
  expect(await sessionCookieOf(reused)).toBeUndefined();
  const alert = page.getByRole('alert').filter({ hasText: 'Ce code de secours a déjà été utilisé.' });
  await expect(alert).toContainText('Utilisez un autre code de secours.');
  await expect(page.getByRole('heading', { name: 'Code de secours', level: 1 })).toBeVisible();
});

test('MAIR-1324 wrong codes are refused and the fifth one sends the agent back to the password', async ({ page }, testInfo) => {
  await passwordStep(page, LOCKED_OUT_ACCOUNT);
  // A six-digit code no step around now accepts (the API checks the current step and its neighbours).
  const step = totpStep();
  const accepted = new Set([-1, 0, 1, 2].map((delta) => totpCode(AUTHENTICATOR_SEED, step + delta)));
  let wrong = 0;
  while (accepted.has(String(wrong).padStart(6, '0'))) wrong += 1;
  const wrongCode = String(wrong).padStart(6, '0');

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const refused = await submitCode(page, 'Code de vérification', wrongCode);
    expect(refused.status(), `attempt ${attempt}`).toBe(401);
    expect(await refused.json()).toEqual({ message: 'Code incorrect.', reason: 'wrong-code' });
    expect(await sessionCookieOf(refused)).toBeUndefined();
    await expect(page.getByRole('alert').filter({ hasText: 'Code incorrect.' }))
      .toContainText('Vérifiez que l’heure de votre téléphone est juste, puis saisissez le nouveau code.');
  }

  // Fifth wrong code: the API burns the login token, the front sends the agent back to the password.
  const burnt = await submitCode(page, 'Code de vérification', wrongCode);
  expect(burnt.status()).toBe(401);
  expect(await burnt.json()).toMatchObject({ restartLogin: true });
  await expect(page.getByRole('heading', { name: 'Connexion', level: 1 })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Votre session de connexion a expiré.' }))
    .toContainText('Saisissez de nouveau votre email et votre mot de passe.');

  // Only that login is over, not the account: the password then a right code open the session.
  await passwordStep(page, LOCKED_OUT_ACCOUNT);
  const response = await submitCode(page, 'Code de vérification', freshCode(testInfo.retry));
  expect(response.status()).toBe(200);
  await expectSignedIn(page);
});
