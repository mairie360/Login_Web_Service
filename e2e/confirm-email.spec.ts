import { expect, test, type Page } from '@playwright/test';
import { declinePasskeyOffer, PASSWORD, serveDestination, signIn } from './support/journeys';

// Confirmation of a new e-mail address on the real stack: the agent asked for it in Paramètres (the business API,
// not in this stack: seed/email-changes.sh records the requests the way it does), opens the e-mailed link and
// confirms. The authentication API then signs the agent in with the new address only. The link works once.

const link = (token: string) => `/confirm-email?token=${token}`;
const CHANGES = [
  { account: 'agent-adresse@mairie360.fr', address: 'agent-adresse@nouvelle.test', token: '00000000-0000-4000-8000-000000000012' },
  { account: 'agent-adresse-bis@mairie360.fr', address: 'agent-adresse-bis@nouvelle.test', token: '00000000-0000-4000-8000-000000000013' },
];
const TAKEN = [
  { account: 'agent-adresse-prise@mairie360.fr', token: '00000000-0000-4000-8000-000000000014' },
  { account: 'agent-adresse-prise-bis@mairie360.fr', token: '00000000-0000-4000-8000-000000000015' },
];

/** Opens the link. The page removes the token from the URL once it is hydrated: a click before that is lost. */
async function openLink(page: Page, token: string) {
  await page.goto(link(token));
  await expect(page.getByRole('heading', { name: 'Confirmer l’adresse e-mail', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has('token')).toBe(false);
}

/** Follows « Se connecter ». The passkey button comes with the hydrated form: what is typed before that is lost. */
async function followSignInLink(page: Page) {
  await page.getByRole('link', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: 'Connexion', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Se connecter avec une passkey' })).toBeVisible();
}

async function confirm(page: Page) {
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/confirm-email');
  await page.getByRole('button', { name: 'Confirmer l’adresse' }).click();
  return response;
}

test.beforeEach(async ({ page }) => {
  await declinePasskeyOffer(page);
  await serveDestination(page);
});

test('MAIR-1512 the e-mailed link confirms the new address on a click, once, and the agent signs in with it', async ({ page, request }, testInfo) => {
  const { account, address, token } = CHANGES[testInfo.retry] ?? CHANGES[CHANGES.length - 1];
  const posts: string[] = [];
  page.on('request', (sent) => { if (sent.method() === 'POST') posts.push(new URL(sent.url()).pathname); });

  // A mail scanner opens the link first: nothing is spent.
  const scanned = await request.get(link(token));
  expect(scanned.status()).toBe(200);
  expect(scanned.headers()['referrer-policy']).toBe('no-referrer');
  expect(scanned.headers()['cache-control']).toContain('no-store');

  await openLink(page, token);
  await page.waitForLoadState('networkidle');
  expect(posts).toEqual([]);

  expect((await confirm(page)).status()).toBe(200);
  await expect(page.getByRole('status')).toContainText('Adresse e-mail confirmée.');

  // Opened again, the link is refused.
  await openLink(page, token);
  expect((await confirm(page)).status()).toBe(401);
  await expect(page.getByRole('alert').filter({ hasText: 'Lien expiré ou déjà utilisé.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmer l’adresse' })).toHaveCount(0);

  // The former address no longer signs in, the new one does (the handoff that follows belongs to login.spec.ts).
  await followSignInLink(page);
  expect((await signIn(page, account, PASSWORD)).status()).toBe(401);
  expect((await signIn(page, address, PASSWORD)).status()).toBe(200);
});

test('MAIR-1512 an address another account took meanwhile is refused and the account keeps its own', async ({ page }, testInfo) => {
  const { account, token } = TAKEN[testInfo.retry] ?? TAKEN[TAKEN.length - 1];
  await openLink(page, token);
  expect((await confirm(page)).status()).toBe(409);
  await expect(page.getByRole('alert').filter({ hasText: 'Adresse e-mail déjà utilisée.' })).toBeVisible();
  await followSignInLink(page);
  expect((await signIn(page, account, PASSWORD)).status()).toBe(200);
});
