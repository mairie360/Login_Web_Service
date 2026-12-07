import { expect, test } from '@playwright/test';
import { declinePasskeyOffer, DESTINATION, expectSignedIn, openSignIn, PASSWORD, serveDestination, signIn, signOutLocally } from './support/journeys';

// Unusual activity (mock-up F9) on the real stack: the database recorded a use of a stolen session of the
// agent (seed/init-e2e.sql, session_security_alerts). The next sign-in shows it before the requested front
// (/api/security-alert), « J’ai compris, continuer » marks it read (/api/security-alert/acknowledge) and
// goes on, and the sign-in after that no longer shows it.

// One account per attempt: the first attempt may have acknowledged its alert before failing.
const ACCOUNTS = ['agent-alerte@mairie360.fr', 'agent-alerte-bis@mairie360.fr'];

test.beforeEach(async ({ page }) => {
  await declinePasskeyOffer(page);
  await serveDestination(page);
  await openSignIn(page);
});

test('MAIR-1324 a pending security alert is shown at sign-in, acknowledged, and not shown again', async ({ page }, testInfo) => {
  const account = ACCOUNTS[testInfo.retry] ?? ACCOUNTS[ACCOUNTS.length - 1];

  const alertRead = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/security-alert');
  const response = await signIn(page, account, PASSWORD);
  expect(response.status()).toBe(200);
  const pending = (await (await alertRead).json()) as { alert: { id: number; level: string } | null };
  expect(pending.alert).toMatchObject({ level: 'certain' });

  await expect(page.getByRole('heading', { name: 'Activité inhabituelle sur votre compte', level: 1 })).toBeVisible();
  await expect(page.getByText('Quelqu’un a essayé d’utiliser votre session depuis un autre appareil.')).toBeVisible();
  await expect(page.getByText('Par précaution, cette session a été fermée.')).toBeVisible();
  // The address is masked, the device described from its user agent.
  await expect(page.getByText('92.184.xxx.xxx')).toBeVisible();
  await expect(page.getByText('92.184.12.34')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ce n’était pas moi : changer mon mot de passe' })).toBeVisible();
  // The requested front waits until the agent has read the alert.
  expect(new URL(page.url()).origin).not.toBe(new URL(DESTINATION).origin);

  const acknowledged = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/security-alert/acknowledge');
  await page.getByRole('button', { name: 'J’ai compris, continuer' }).click();
  const acknowledgement = await acknowledged;
  expect(acknowledgement.status()).toBe(204);
  expect(acknowledgement.request().postDataJSON()).toEqual({ id: pending.alert!.id });
  await expectSignedIn(page);

  // The alert is read: the next sign-in goes straight to the requested front.
  await signOutLocally(page);
  await openSignIn(page);
  const nextRead = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/security-alert');
  expect((await signIn(page, account, PASSWORD)).status()).toBe(200);
  expect(await (await nextRead).json()).toEqual({ alert: null });
  await expectSignedIn(page);
  await expect(page.getByRole('heading', { name: 'Activité inhabituelle sur votre compte' })).toHaveCount(0);
});
