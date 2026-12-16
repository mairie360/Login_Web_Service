import { expect, test } from '@playwright/test';
import { declinePasskeyOffer, expectSignedIn, openSignIn, PASSWORD, readResetLink, serveDestination, sessionCookieOf, signIn, signOutLocally } from './support/journeys';

// Forgotten password (mock-ups F3 and F4) on the real stack: the agent asks for a link on /forgot-password,
// the authentication API e-mails it (read back from the fake Resend), the agent picks a new password on
// /reset-password, then signs in with it while the former one is refused. The link works once.

const ACCOUNT = 'agent-recuperation@mairie360.fr';

test.beforeEach(async ({ page }) => {
  await declinePasskeyOffer(page);
  await serveDestination(page);
});

test('MAIR-1324 a forgotten password is reset from the e-mailed link, then the agent signs in with the new one', async ({ page, request, baseURL }) => {
  // A new password per attempt: a retried run starts from the password the first attempt chose.
  const replacement = `Lanterne-ocre-${Date.now()}`;

  await openSignIn(page);
  await page.getByRole('link', { name: 'Mot de passe oublié ?' }).click();
  await expect(page.getByRole('heading', { name: 'Mot de passe oublié', level: 1 })).toBeVisible();
  await page.getByLabel('Email professionnel').fill(ACCOUNT);
  const requested = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/forgot-password');
  await page.getByRole('button', { name: 'Envoyer le lien' }).click();
  expect((await requested).status()).toBe(200);
  await expect(page.getByText('Lien envoyé.')).toBeVisible();
  await expect(page.getByText('Si un compte existe pour cette adresse, un lien de réinitialisation vient d’être envoyé.')).toBeVisible();

  // The link of the e-mail opens this front, the one-time token in its query.
  const link = await readResetLink(request, ACCOUNT);
  expect(link.startsWith(`${new URL(baseURL!).origin}/reset-password?token=`)).toBe(true);

  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Réinitialiser le mot de passe', level: 1 })).toBeVisible();
  // The token leaves the address bar (and the history) before anything is submitted.
  await expect.poll(() => new URL(page.url()).searchParams.has('token')).toBe(false);
  await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(replacement);
  await page.getByLabel('Confirmer le mot de passe', { exact: true }).fill(replacement);
  const reset = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/reset-password');
  await page.getByRole('button', { name: 'Modifier le mot de passe' }).click();
  const resetResponse = await reset;
  expect(resetResponse.status()).toBe(200);
  // No second factor on this account: the reset opens the session, like a sign-in, and hands it over to
  // the requested front at once (the success message only shows until that navigation commits, so it is
  // checked by the component tests, not here).
  expect(await sessionCookieOf(resetResponse)).toBeTruthy();
  await expectSignedIn(page);

  // The link is spent: opened again, it is refused as invalid or expired.
  await page.goto(link);
  await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(`${replacement}-bis`);
  await page.getByLabel('Confirmer le mot de passe', { exact: true }).fill(`${replacement}-bis`);
  const reused = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/reset-password');
  await page.getByRole('button', { name: 'Modifier le mot de passe' }).click();
  const reusedResponse = await reused;
  expect(reusedResponse.status()).toBe(401);
  expect(await sessionCookieOf(reusedResponse)).toBeUndefined();
  await expect(page.getByText('Lien invalide ou expiré.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Demander un nouveau lien' })).toBeVisible();

  // The former password no longer opens a session; the new one does.
  await signOutLocally(page);
  await openSignIn(page);
  const former = await signIn(page, ACCOUNT, PASSWORD);
  expect(former.status()).toBe(401);
  await expect(page.getByRole('alert').filter({ hasText: 'Identifiants incorrects.' })).toBeVisible();

  const response = await signIn(page, ACCOUNT, replacement);
  expect(response.status()).toBe(200);
  expect(await sessionCookieOf(response)).toBeTruthy();
  await expectSignedIn(page);
});
