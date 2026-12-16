import { expect, type APIRequestContext, type Page, type Response } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Helpers of the journeys other than login.spec.ts: the seeded accounts (seed/init-e2e.sql), the
// destination front, the password form, the authenticator codes and the journal of the fake Resend.

/** Template password of the Database repository: every seeded account starts with it. */
export const PASSWORD = 'password_template';
/** Front the agent asked for: not part of the stack, the browser request is answered by the journey. */
export const DESTINATION = process.env.E2E_DASHBOARD_URL ?? 'http://dashboard.e2e.invalid/';
/** Request journal of the fake Resend of docker-compose-e2e.yml (published on 8025 for host runs). */
export const FAKE_RESEND_URL = process.env.E2E_FAKE_RESEND_URL ?? 'http://localhost:8025';
/** « Ne plus me le proposer sur cet appareil » of the passkey proposal, as the screen stores it. */
const OFFER_DISMISSED_STORAGE_ENTRY = 'mairie360.passkey-offer.dismissed';

const secondFactor = JSON.parse(readFileSync(path.join(__dirname, '..', 'seed', 'second-factor.json'), 'utf8')) as { seedBase32: string; accounts: string[] };
/** Authenticator secret (base32) of the accounts of seed/second-factor.json. */
export const AUTHENTICATOR_SEED = secondFactor.seedBase32;

/**
 * The seed accepts passkeys, so every password sign-in proposes one (F8). The journeys that are not about
 * passkeys decline it on their browser, as an agent would with « Ne plus me le proposer sur cet appareil ».
 */
export async function declinePasskeyOffer(page: Page) {
  await page.addInitScript((entry) => {
    try {
      window.localStorage.setItem(entry, '1');
    } catch {
      // about:blank and opaque origins have no storage.
    }
  }, OFFER_DISMISSED_STORAGE_ENTRY);
}

/** Answers the destination front in the browser: it does not run in the stack. */
export async function serveDestination(page: Page) {
  await page.route(`${DESTINATION}**`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Tableau de bord</h1>' }));
}

/** Opens the sign-in page with the destination as `redirect`. */
export async function openSignIn(page: Page) {
  await page.goto(`/?redirect=${encodeURIComponent(DESTINATION)}`);
  await expect(page.getByRole('heading', { name: 'Connexion', level: 1 })).toBeVisible();
}

/** Submits the password form and returns the answer of the front's sign-in route. */
export async function signIn(page: Page, email: string, password: string): Promise<Response> {
  await page.getByLabel('Email professionnel').fill(email);
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/login');
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  return response;
}

/**
 * The access cookie a response of the front sets, `undefined` when it sets none. MAIR-1287: in production
 * the cookie is host-only and named `__Host-accessToken`.
 */
export async function sessionCookieOf(response: Response): Promise<string | undefined> {
  return /(?:^|\n)(?:__Host-)?accessToken=([^;]+)/.exec((await response.headerValue('set-cookie')) ?? '')?.[1];
}

/** The agent reached the requested front, with the shared session cookie kept by the browser. */
export async function expectSignedIn(page: Page) {
  // MAIR-1287: the session reaches the requested front through its handoff route, with a one-time code
  // (never a token), and Login keeps no session cookie once it is handed over.
  const destination = new URL(DESTINATION);
  await page.waitForURL((url) => url.origin === destination.origin);
  const arrival = new URL(page.url());
  expect(arrival.pathname).toBe('/api/auth/handoff');
  expect(arrival.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(arrival.searchParams.get('next')).toBe(destination.pathname);
  await expect(page.getByRole('heading', { name: 'Tableau de bord' })).toBeVisible();
  // Every cookie of the context, whatever its path (the refresh cookie lives under /api).
  const kept = (await page.context().cookies()).map((cookie) => cookie.name);
  expect(kept.filter((name) => /accessToken|refreshToken/.test(name))).toEqual([]);
}

/** Leaves the session: the next sign-in starts from a browser without cookies. */
export async function signOutLocally(page: Page) {
  await page.context().clearCookies();
}

function base32Decode(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let buffer = 0;
  const bytes: number[] = [];
  for (const char of value.replace(/=+$/, '').toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error(`invalid base32 character ${char}`);
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/** 30-second time step of RFC 6238 at `now`, the one the API checks (it accepts one step of drift). */
export function totpStep(now = Date.now()): number {
  return Math.floor(now / 1000 / 30);
}

/** RFC 6238 code (HMAC-SHA1, 6 digits) of `secret` for `step`, as an authenticator application shows it. */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(binary % 1_000_000).padStart(6, '0');
}

// `/__admin/requests/find` answers the logged requests themselves; `/__admin/requests` wraps each one in `request`.
type LoggedRequest = { body: string; loggedDate: number };
type JournalEntry = LoggedRequest | { request: LoggedRequest };
const loggedRequest = (entry: JournalEntry): LoggedRequest => ('request' in entry ? entry.request : entry);

/**
 * The newest password reset link the API e-mailed to `email`: the `RESET_URL` variable of the
 * `account-password-reset` template, read from the request journal of the fake Resend.
 */
export async function readResetLink(request: APIRequestContext, email: string): Promise<string> {
  let link = '';
  await expect.poll(async () => {
    const found = await request.post(`${FAKE_RESEND_URL}/__admin/requests/find`, {
      data: { method: 'POST', url: '/emails', bodyPatterns: [{ matchesJsonPath: `$.to[?(@ == '${email}')]` }] },
    });
    if (!found.ok()) return '';
    const entries = ((await found.json()) as { requests?: JournalEntry[] }).requests ?? [];
    link = entries
      .map(loggedRequest)
      .map((entry) => ({ at: entry.loggedDate, body: JSON.parse(entry.body) as { template?: { variables?: Record<string, unknown> } } }))
      .map(({ at, body }) => ({ at, url: body.template?.variables?.RESET_URL }))
      .filter((mail): mail is { at: number; url: string } => typeof mail.url === 'string' && /[?&]token=[0-9a-f-]{36}/.test(mail.url))
      .sort((a, b) => b.at - a.at)[0]?.url ?? '';
    return link;
  }, { message: `a reset e-mail to ${email} in the fake Resend`, timeout: 15_000 }).not.toBe('');
  return link;
}
