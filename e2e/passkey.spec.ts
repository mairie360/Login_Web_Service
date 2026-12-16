import { expect, test, type Page } from '@playwright/test';
import { expectSignedIn, openSignIn, PASSWORD, serveDestination, sessionCookieOf, signIn, signOutLocally } from './support/journeys';

// Passkeys on the real stack (mock-ups F8 and F5), with a virtual authenticator of Chromium standing for the
// agent's device: after a password sign-in the screen proposes a passkey, the agent creates and names it
// (/api/passkeys/options, /api/passkeys, /api/passkeys/name), then signs in with it alone
// (/api/auth/passkey/options, /api/auth/passkey). The relying party of the authentication API is the origin
// the browser opens (WEBAUTHN_RP_ID / WEBAUTHN_RP_ORIGIN of docker-compose-e2e.yml).
//
// The mandatory enrolment routes (/api/auth/passkey/setup*) only serve an instance that makes the second
// factor mandatory for every account, which would change every other journey: they are not played here.

// One account per attempt: once the first attempt saved a passkey, the screen no longer proposes one.
const ACCOUNTS = ['agent-passkey@mairie360.fr', 'agent-passkey-bis@mairie360.fr'];
const PASSKEY_NAME = 'Clé du poste e2e';

/**
 * The device: a platform authenticator that keeps discoverable credentials and verifies the user. The
 * browser's own shortcuts are turned off so the screens under test drive every ceremony: no silent
 * creation after the password (the proposal screen shows its choice) and no autofill sign-in (the button).
 */
async function useVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.addInitScript(() => {
    const credential = window.PublicKeyCredential as unknown as Record<string, unknown> | undefined;
    if (!credential) return;
    Object.defineProperty(credential, 'getClientCapabilities', { configurable: true, value: async () => ({ conditionalCreate: false }) });
    Object.defineProperty(credential, 'isConditionalMediationAvailable', { configurable: true, value: async () => false });
  });
}

test.beforeEach(async ({ page }) => {
  await useVirtualAuthenticator(page);
  await serveDestination(page);
  await openSignIn(page);
});

test('MAIR-1324 a passkey created after a password sign-in then signs the agent in on its own', async ({ page }, testInfo) => {
  const account = ACCOUNTS[testInfo.retry] ?? ACCOUNTS[ACCOUNTS.length - 1];

  // The mairie accepts passkeys and the account has none: the password sign-in proposes one.
  const response = await signIn(page, account, PASSWORD);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ success: true, passkeyOffer: { allowed: true, registered: false } });
  await expect(page.getByRole('heading', { name: 'Connectez-vous plus vite avec une passkey', level: 1 })).toBeVisible();

  const registered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/passkeys' && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Créer une passkey' }).click();
  expect((await registered).status()).toBeLessThan(300);
  await expect(page.getByRole('heading', { name: 'Passkey enregistrée', level: 1 })).toBeVisible();
  await expect(page.getByText('Votre passkey est prête.')).toBeVisible();

  await page.getByLabel('Nom de la passkey').fill(PASSKEY_NAME);
  const renamed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/passkeys/name');
  await page.getByRole('button', { name: 'Continuer' }).click();
  expect((await renamed).status()).toBeLessThan(300);
  await expectSignedIn(page);

  // Next visit, without a session: the passkey alone opens it, no password nor code.
  await signOutLocally(page);
  await openSignIn(page);
  const passkeySignIn = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/passkey');
  await page.getByRole('button', { name: 'Se connecter avec une passkey' }).click();
  const passkeyResponse = await passkeySignIn;
  expect(passkeyResponse.status()).toBe(200);
  expect(await sessionCookieOf(passkeyResponse)).toBeTruthy();
  await expectSignedIn(page);
});
