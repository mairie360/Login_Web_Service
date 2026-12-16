# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Next.js 16 (App Router, React 19, TypeScript, Tailwind 4) web service for Mairie360 hosting the sign-in page, which issues the `accessToken` cookie used by every other front. The browser only talks to this app's own origin; the Next.js server calls the **authentication API** (`Auth_API`, `../../APIs/Auth_API`) directly: this front has **no BFF**, and the authentication API is its only upstream. UI building blocks come from the private package `@mairie360/lib-components`. Docs are bilingual: `docs/en|fr/module.md` (functional) and `docs/en|fr/technical.md` (routes, config, troubleshooting) — update both languages together. `BFF.md` / `BACKEND.md` / `README_BFF.md` are historical notes from the time BFF User stood in between; the OpenAPI snapshot is the source of truth for implemented behaviour.

## Commands

Private `@mairie360/*` packages come from GitHub Packages: `.npmrc` reads `NODE_AUTH_TOKEN`, so export a token with `read:packages` before installing or building images.

```bash
npm ci
npm run dev -- --port 5000         # needs the authentication API reachable, see "Architecture" below
npm run build && npm run start -- --port 5000
npm run lint                             # next lint (next/core-web-vitals + next/typescript)
npm test                                 # node:test on tests/*.test.cjs + lcov in coverage/lcov.info (what CI runs)
npm run test:contracts                   # same tests, no coverage
node --test --test-name-pattern="<name>" tests/proxy.test.cjs   # single test
```

Tests under `tests/` are plain CommonJS `node:test` files; the co-located `src/**/*.test.jsx` run under Vitest + jsdom (`npm run test:components`). `tests/support/load-ts.cjs` (`requireTs`) transpiles `src/**/*.ts` on the fly with `typescript.transpileModule` through a temporary `require.extensions['.ts']` hook (the older suites inline the same hook). No Jest/Vitest, no DOM tests; new tests must match `tests/*.test.cjs`. The hook does not resolve the `@/*` tsconfig alias, so a module loaded by a test must use relative runtime imports (`import type … from '@/…'` is fine: `transpileModule` erases it). That is why `src/app/[...path]/route.ts` imports `../../lib/auth-api-proxy`.

`npm test` fails below 60% lines/branches/functions, but Node only counts modules a test actually loads. A new server module under `src/` must be required by a test, or it is silently left out of coverage. `src/components/Login/Login.tsx` is loaded and measured by `tests/login-page-html.test.cjs` only.

Suites:
- `auth-api-contract.test.cjs` is the main one. It loads the route handlers and the catch-all route, and runs them with the **real** `fetch` against a fake authentication API. The fake API is `tests/support/contract-mock-server.cjs`, a real HTTP server on `127.0.0.1:0` driven by `contracts/openapi.json` through `tests/support/openapi-contract.cjs` (CommonJS ports of `BFFs/BFF_user/tests/support/*.ts`, shared by the fronts). The mock records a violation for any request outside the contract (path, method, path/query parameter, JSON body) and for any mocked success whose status is undeclared or whose body doesn't match its schema. `afterEach` fails the test on any violation, or when `fetch` reached an origin other than the mock. The package-derived contract only types `2XX`, so every refusal must say `outOfContract: true`: use the `apiError(status, text)` helper, which answers what the API answers (`text/plain`), and `firstConnectionReply()` for the `412`. `sessionReply(accessToken)` is a sign-in of the API: the JWT in the `Authorization` response header, the refresh token in the body. The last block runs every sign-in handler (second step, enrolment by application and by passkey, passkey sign-in) against the contract.
- Mock-server gotchas:
  - The login route reads `COOKIE_DOMAIN` when the module loads, so it is required in `before()`. The API URL is resolved per request by `src/lib/auth-api.ts`.
  - Timeouts are simulated by shortening `AbortSignal.timeout` together with `delayMs`, and network failures with `dropConnection`.
  - HEAD is validated as the matching GET.
- `login-page-html.test.cjs` renders the real page (`src/app/page.tsx` → `Login.tsx`) through `tests/support/server-view.cjs` (`react-dom/server` with hook state kept between passes, same file in every front, see `../CLAUDE.md`) and `tests/support/browser-front.cjs`, which dispatches the page's same-origin `fetch` to the real `src/app/api/*` handlers with a cookie jar and lets them reach only the mock API. The harness tells the page from the handlers (`AsyncLocalStorage` around each handler call): a `fetch` to the API origin issued by the page itself is refused and recorded as a violation (`browser-front-harness.test.cjs`). Typing (`view.fire(id, 'onChange')`), submitting, the success/error messages, the `accessToken` cookie, the first-connection password change and the redirect (`window.location.assign`) are asserted on the HTML.
- `network-calls.test.cjs` walks the TypeScript AST of `src/**` and fails on any network API other than `fetch`. Each `fetch` must be one of:
  - `fetch(authApiUrl(authApiOperations.get…Url()), { method: '<LIT>' })` hitting a contract operation;
  - a same-origin literal (`fetch('/api/…')`) matching an existing `src/app/**/route.ts` export or a contract operation.

  The expected server and browser call lists are pinned, so adding a network call means updating this test. The same file checks that the authentication API is the only upstream: `AUTH_API_URL` is the only upstream variable, read only in `src/lib/auth-api.ts`, no variable naming a BFF is read, and the proxy forwards to `configuredAuthApiUrl()`.
- `package-contract.test.cjs` checks four things:
  - `@mairie360/auth-api-openapi` is pinned to an exact version (`scripts/contract-version.mjs`), and the installed and locked versions match it;
  - it is the only `@mairie360/*-openapi` dependency (no BFF contract package);
  - `contracts/openapi.json` equals the contract rebuilt from the installed package;
  - every `docker-compose*.yml` starts `auth-api` on `${UPSTREAM_TAG:-dev}`, points the front at it (`AUTH_API_URL: http://auth-api:3000`) and starts no BFF.
- `login-api-session.test.cjs` pins how a session of the API becomes cookies (header + body only, upstream cookies never adopted); `auth-api-configuration.test.cjs` the `AUTH_API_URL` rules.
- `proxy.test.cjs` and `login.test.cjs` are older `global.fetch` stub tests (relay of the probes, basic cookie rules). `security-headers.test.cjs` covers the middleware nonce CSP, the dev-only `'unsafe-eval'` and the static headers in `next.config.ts`.

### Local dev stack

`source ./stack_secrets.sh && docker compose watch` (needs `NODE_AUTH_TOKEN` exported, passed as a build secret) starts Postgres + Liquibase and Redis, the authentication API (host 3007, published `auth-api:${UPSTREAM_TAG:-dev}` image, overridable with `AUTH_API_IMAGE`) and this front built from `development.Dockerfile` in `next dev` mode, published on host **3001** (container port 3000), with `./src` synced. Set `DASHBOARD_FRONT_URL` for the default post-login redirect; `PROJECT_FRONT_URL` remains an allowed explicit return origin.

### OpenAPI contract

The only contract is **the authentication API's, as published in `@mairie360/auth-api-openapi`**, pinned to an exact version in `package.json`: a release `X.Y.Z`, or the `0.0.0-dev-<sha7>` package the CICD publishes for each commit of the API's `main`, or, once that commit is released on staging, its `0.0.0-staging.<sha7>` package (`scripts/contract-version.mjs` is the policy; ranges are refused). Never copy it from a checkout of the API: the local `APIs/Auth_API` can be ahead of what is published. The package is orval output (`endpoints/authAPIMairie360.ts` + `model/*.ts`, no `openapi.json`, and its `main` points to a missing `index.ts`), so:

A pull request may also pin `0.0.0-pr-<n>-<sha7>`, the preview the CICD publishes for an open pull request of the API (MAIR-1244), to test a contract change before the API merges it; the `contract_pins` check of mairie360/CICD fails until it is replaced by the `0.0.0-dev-<sha7>` of the merge commit.

- `scripts/orval-contract.mjs` rebuilds an OpenAPI document from it, using the TypeScript compiler API. It writes that document to the committed `contracts/openapi.json`, which the proxy imports at build time and the tests load. Never hand-edit it.
- orval keeps paths, methods, parameters, bodies, success models and JSDoc constraints (`@minLength`, `@nullable`…).
  - It drops formats (email), examples, response headers and every non-success status. Success is exposed as `2XX`: the `412` of the login, the `202` variants and the plain-text refusals are not typed.
- Route handlers import their types straight from the package (`import type { LoginView } from '@mairie360/auth-api-openapi/model'`) and their paths from its `get…Url()` helpers (`authApiOperations` in `src/lib/auth-api.ts`). `next.config.ts` transpiles the package.

```bash
npm install --save-exact @mairie360/auth-api-openapi@<version>   # bump: a release X.Y.Z, a published 0.0.0-dev-<sha7> or 0.0.0-staging.<sha7>
npm run contracts:sync      # (= contracts:generate) rebuild contracts/openapi.json from the installed package
npm run contracts:check     # fail if the version isn't an accepted exact version, installed != package.json, a bff-*-openapi package exists, or the snapshot is stale
```

`.npmrc` keeps `min-release-age=7` for third-party packages; the internal packages (`@mairie360/lib-components`, `@mairie360/auth-api-openapi`) are named exceptions with no waiting period, so a contract or lib release can be pinned the day it is published (`tests/ci-policy.test.cjs`, `tests/npm-runtime-policy.test.cjs`). The contract commands run offline. After a bump, adapt the route handlers; the `docker-compose*.yml` files do not move: they run the authentication API and the database on the moving tag of the stage under test, `${UPSTREAM_TAG:-dev}` (`package-contract.test.cjs` and `mair-998-upstream-tag.test.cjs` enforce it), so the contract is only bumped when the code needs it. In those stacks the API takes the run's Ed25519 key pair (`stack_secrets.sh`), a fake Resend configuration and `RATE_LIMIT_ENABLED=false`, and `init-test.sql` must seed argon2id password hashes.

## Figma mockup

Figma is the source of truth: design and agree any UI change on **Mairie360 – Login_Web_Service** (https://www.figma.com/design/nBzRonQklXlr4qaakqP7mn) first, then code it. Shared components come from the lib mockup https://www.figma.com/design/T7vetUfuzPEXk5TxjHRiO2 and are instantiated, never redrawn. Login has no application shell (no sidebar / top bar), so MAIR-578 only adds this link here.

## Component tree convention

Every component under `src/components/` is a **folder named after it**, and the folder tree
mirrors the composition tree:

```
Name/
  index.ts          # exports the component (and the helpers it owns)
  Name.tsx          # imports ONLY its direct sub-components, through their index.ts
  Name.test.jsx     # its tests, co-located (vitest + jsdom; `.jsx` in this repo, `.tsx` in the TypeScript-tested fronts)
  components/       # one such folder per direct sub-component, recursively
```

- A component needs nothing but the `index.ts` of its direct sub-components: `Name.tsx` imports
  `./components/Sub`, never `./components/Sub/Sub` nor a sub-sub-component. Leaves are folders
  too (without `components/`).
- Helpers a component owns (models, hooks, `*.ts`) sit beside it and are exported by its
  `index.ts`; a helper shared by two siblings sits in their closest common ancestor.
- A big component is acceptable only for a technical reason stated in a comment; otherwise
  split it so that each visible part is a component and what composes it a sub-component.
- Page and journey tests stay in `tests/`; per-component tests are the co-located
  `Name.test.jsx`. `tests/component-tree-convention.test.cjs` enforces the folder, the index,
  the co-located test and the index-only imports.

## Front tickets and the Figma mockup

A front ticket (Jira + GitHub issue + PR) **must link the Figma frame that serves as the
example** of what is being built or changed. Without that link the ticket cannot be worked
on, unless the change does not affect the display (tooling, tests, proxy, contracts…). Update
and agree the mockup first, then code it: the sync direction is Figma → code.

## Architecture

- **Single upstream, no BFF** — `src/lib/auth-api.ts` resolves `AUTH_API_URL` per request (an explicit HTTP(S) URL is required; missing or invalid configuration returns an uncached 503 without an upstream call) and exposes `authApiOperations`, whose `get…Url()` helpers own every path. `BFF_USER_API_URL` / `USER_BFF_URL` are no longer read. Anything that needs a BFF belongs to the main front, BFF and API, never here.
- **How the API talks** — a sign-in answers the access JWT in the `Authorization: Bearer` response header and the refresh token in the body (`refresh_token`); `src/lib/auth-api-session.ts` (`readAuthApiSession`) is the only reader, and `src/lib/auth-session.ts` turns the pair into the shared cookies. Refusals are `text/plain` technical English, never shown: handlers choose a French message by status. `src/lib/auth-refusal.ts` reads three texts to tell a refusal apart from a wrong code (`Invalid or expired login token.`, `Invalid or expired enrolment token.` → the agent restarts from the password; `Backup code already used.`).
- **Contract-gated catch-all proxy** — `src/app/[...path]/route.ts` exports `proxyAuthApiRequest` (`src/lib/auth-api-proxy.ts`, the lib's `proxyPublishedBffRequest`) for every method. It only relays the allow-list of `src/lib/relayed-paths.ts`: the probes `/health` and `/ready`. Every other path answers 404, contract operations included: an operation that opens, renews or ends a session hands out tokens in a header or a body, so the browser must never reach it directly. A method the contract does not declare answers 405 with `Allow`, `.`/`..` segments 400. The business routes the former BFF relayed (`/me`, `/session/me`, `/check_apis`, `/admin/*`) are gone.
- **Session handoff** — the front never reads Login's cookies. After a sign-in the page navigates to `GET /api/auth/handoff?redirect=<front URL>` (`src/app/api/auth/handoff/route.ts`, `src/lib/session-handoff-path.ts`): same-origin navigations only, configured fronts only; it trades Login's refresh token for a one-time code (`POST /api/v1/auth/session/handoff` through the lib's `requestSessionHandoff`), drops Login's cookies and redirects (303) to the front's `/api/auth/handoff?code=…&next=…`. 401/409 → back to the sign-in with the same `redirect`. `tests/session-handoff.test.cjs` pins it, `e2e/login.spec.ts` replays it.
- **No session owner** — Login only opens the session. It serves no `/api/auth/refresh` nor `/api/auth/logout`: the single front (`Mairie360_Web_Service`) owns the session cookies and renews and ends the session through its BFF (`Mairie360_BFF` `/auth/refresh`, `/auth/logout`, relayed to the authentication API). Those paths fall to the relay and answer 404 (`auth-api-contract.test.cjs`, `login-page-html.test.cjs`). Don't add them back.
- **Security headers** — `src/middleware.ts` (matcher excludes paths starting with `api`, `_next/static`, `_next/image` and paths with a dot) sets a per-request nonce `Content-Security-Policy` on every page (built in `src/lib/content-security-policy.ts`, forwarded to Next.js via request headers); there is no auth gate because the sign-in page is public. `src/app/layout.tsx` forces dynamic rendering for that reason: a prerendered page would carry no nonce and its scripts would be blocked. Any new external origin (images, fonts, browser-side API calls) must be added to that policy. Since lib-components 3 (MAIR-1307) the policy refuses every `style` attribute (`style-src-attr 'none'`) and reports its violations to `src/app/api/csp-report/route.ts` (`report-to csp-endpoint`, the middleware also sets `Reporting-Endpoints`), which logs one sanitized line per violation (`src/lib/csp-report.ts`, same receiver as Mairie360_Web_Service).
- **Component tree** — `src/components/` holds one folder per page component following the convention above: `Login/` (`Login.tsx`, its sign-in/password-change flow in `use-login-form.ts`, and `components/{CredentialsFields, PasswordChangeFields, LoginFeedback, LoginSubmit, TwoFactorStep}`), `ForgotPassword/`, `ResetPassword/` and the `RecoveryLayout/` they share (with the `recovery*Class` helpers). `tests/login-component-tree.test.cjs` pins that composition, `tests/component-tree-convention.test.cjs` the convention; component tests are the co-located `Name.test.jsx`, journeys stay in `tests/component/`.
- `src/components/Login/` (mounted by `src/app/page.tsx`, which passes a validated return URL or `DASHBOARD_FRONT_URL` as the post-login destination) posts to the dedicated route handlers, not to the generic proxy. The `<form>` keeps `method="post"` so that a native submission (no JavaScript, crawlers such as the ZAP spider) never puts the credentials in the URL.
- `src/app/api/auth/login/route.ts`: validates the credentials before calling the API (`EMAIL_PATTERN`, a format the orval package does not carry, and a non-empty password). It then sends `email`, `password` and the user-agent as `device_info` to `POST /api/v1/auth/login`, falling back to `Navigateur inconnu` when the user-agent is empty. The call has a 10 s timeout and distinguishes 502 from 504. A refused sign-in (401) answers « Identifiants incorrects. » with a `description` (« Vérifiez votre email et votre mot de passe. »), shown as the second line of the alert. The session is stored in host-only cookies (`__Host-accessToken` path `/`, `__Secure-refreshToken` path `/api` in production; `accessToken` / `refreshToken` otherwise): HttpOnly, SameSite strict, bounded by the JWT expiry (24 h at most), no `Domain`. `COOKIE_DOMAIN` is optional and only serves to expire the plain cookies the former fronts shared on the parent domain (`src/lib/auth-session.ts` `authCookieOptions`).
- A 412 with a body `token` means first login: the token goes into a `passwordChangeToken` cookie (HttpOnly, path `/api/auth`, 10 min) and the client gets `{ requiresPasswordChange: true }`. `api/auth/force-change-password/route.ts` maps `newPassword` → `new_password`, forwards that token and clears the cookie (also on upstream 401 — token unknown, expired or used — and 403 — account past its first connection — which return `restartLogin: true`; other statuses are kept, with a French message). `api/auth/force_change_password/route.ts` is a re-export alias, but it is the URL `Login.tsx` actually calls, so don't remove it. After a successful change, the client immediately logs in again with the new password.
- A `202 {"status":"2fa_required","token"}` (protected account, no session) puts the login token in the `twoFactorToken` cookie (`src/lib/two-factor-token.ts`: HttpOnly, SameSite strict, path `/api/auth`, 5 min) and answers `{ requiresTwoFactor: true }`; `Login` then shows `TwoFactorStep` (mock-up F6), which posts the code to `api/auth/login/2fa/route.ts`. That route sends `{ token, code }` to the API, opens the session like the login and maps the refusals with `refusalReason()` (spent backup code, login session over → `restartLogin`; any other 401 = wrong code) and `Retry-After` (`429`). `tests/login-two-factor.test.cjs` pins it.
- A `202 {"status":"2fa_setup_required","token","policy"}` (mandatory second factor, account without one) puts the enrolment token in the `twoFactorSetupToken` cookie (same helper file) and answers `{ requiresTwoFactorSetup: true, policy? }`; `Login` then shows `SecureAccountStep` (mock-up F7). `api/auth/2fa/setup/route.ts` returns `{ secret, otpauthUri }`, `api/auth/2fa/confirm/route.ts` opens the session and returns `backupCodes`. The passkey branch is `PasskeySetup`: `api/auth/passkey/setup/options/route.ts` and `api/auth/passkey/setup/route.ts` send the `twoFactorSetupToken` cookie with it to the API, the second opens the session (no backup codes) and both answer `restartLogin` when the enrolment session is over (`src/lib/enrolment-over.ts`). `tests/login-two-factor-setup.test.cjs` and `tests/login-passkey-setup.test.cjs` pin the routes.
- Password reset (mock-up F4): `api/auth/reset-password/route.ts` opens the session like the login. When the API answers `202` (`2fa_required` / `2fa_setup_required`: the password is changed, no session), the route answers `{ success: true, signInRequired: true }` with no cookie and drops the login token; `ResetPassword` then navigates to the sign-in page (keeping `redirect`), which runs the second step. `tests/password-recovery.test.cjs` and `tests/component/password-recovery.test.jsx` pin it.
- Passkey sign-in (mock-up F5): `Login` mounts `PasskeySignIn` under the main action. Its hook asks `api/auth/passkey/options/route.ts` for a challenge on mount (403 = the mairie does not accept passkeys, nothing shown; 503 = no relying party, an `InfoAlert` replaces the button), and the signed answer goes to `api/auth/passkey/route.ts`, which sends `{ id, credential, device_info }` to the API and opens the session like the login (401 « Cette passkey n’est pas reconnue. », 403 « Ce compte est désactivé. », 429 with `Retry-After`). `tests/login-passkey.test.cjs` pins the routes, `PasskeySignIn.test.jsx` the component.
- Passkey proposal (mock-up F8): the password sign-ins answer `passkeyOffer` (from the API's `passkey_offer`); `use-login-form.ts` shows `PasskeyOffer` instead of opening the module when `shouldOfferPasskey` says so. Its server routes `api/passkeys/options`, `api/passkeys` (provisional name « Passkey Mairie 360 ») and `api/passkeys/name` send the `accessToken` cookie as a Bearer to the API's `/api/v1/user/me/passkeys/…` routes (`src/lib/passkey-registration.ts`). A session alone starts no registration: `use-login-form.ts` keeps the password of the sign-in in a ref and `api/passkeys/options` sends it as `current_password` (a refused proof, the API's 422 « The current password or the code is incorrect. », becomes a local 403 with `reason: "proof"`; the API's 403 means the mairie does not accept passkeys and stays `reason: "not-accepted"`); no password typed, no offer. `tests/login-passkey-offer.test.cjs` pins the routes, the co-located tests the components.
- Unusual activity (mock-up F9): after every sign-in, `UnusualActivity/security-alert.ts` reads `api/security-alert/route.ts` (the API's `GET /api/v1/user/me/security-alert/` with the `accessToken` cookie as Bearer; `{ alert: null }` on 204 and on any failure, so it never blocks the sign-in). A pending alert shows `UnusualActivity` before the passkey offer; « J’ai compris » / « C’était moi » post `api/security-alert/acknowledge/route.ts` then go on, « Ce n’était pas moi » acknowledges and navigates to `/forgot-password?email=…`. `tests/login-security-alert.test.cjs` pins the routes, `login-page-html.test.cjs` the journeys.
- `next.config.ts` sets `output: 'standalone'` (required by the Dockerfile), `poweredByHeader: false` and static security headers on every route (`tests/security-headers.test.cjs` pins them, and the ZAP baseline fails without them). `DASHBOARD_FRONT_URL` (default post-login destination) is read at request time by `src/app/page.tsx`, not inlined at build time.

## CI/CD

- `.github/workflows/cicd.yml` calls `mairie360/CICD/.github/workflows/frontend-cicd.yml@<sha>` pinned to a CICD commit (`package_name: login-front`, `node_version: "24.22.1"`, `cicd_version` = the same sha, each followed by a `# vX.Y.Z` comment so Renovate bumps them together with `dev-dependency-exception.yml`; `tests/cicd-pin.test.cjs` checks they agree) and passes only the `CODECOV_TOKEN` and `N8N_WEBHOOK_SECRET` secrets. The release app (`RELEASE_APP_ID`, `RELEASE_APP_PK`) and the journal key (`ANTHROPIC_API_KEY`) are secrets of the `Prod` environment, passed by `promote-prod.yml` only; the journal is the body of the prod GitHub release. It runs on `pull_request`, `workflow_dispatch` and on `push` to `main` only, so a PR branch no longer runs the pipeline twice (MAIR-436). The workflow token is read-only by default (`permissions: contents: read`); only the `CICD` job gets `contents`/`packages`/`id-token: write`, the cap the reusable workflow needs for its release jobs (dev image push + cosign signature, prod tag). `tests/workflow-permissions.test.cjs` (identical in the eight fronts) pins both rules. A separate read-only `required_security_scan` job runs Semgrep and Gitleaks under the legacy required check name. The reusable pipeline runs `npm ci` → `npm run lint` + `npm audit --omit=dev --audit-level=high` (blocking; the full audit is report-only) + Semgrep/Gitleaks → `npm run build` + `npm test` (Codecov) → on `main`, builds `Dockerfile` with the token as the BuildKit secret `node_auth_token` (never a build arg), scans it with Trivy, signs it with cosign and pushes `ghcr.io/mairie360/login-front:dev-<sha>`. Some jobs set up Node without a registry, so the committed `.npmrc` must keep the `@mairie360` registry + `${NODE_AUTH_TOKEN}` lines.
- **Gitleaks (MAIR-743).** The CICD job scans the new commits with the policy (`.gitleaks.toml`, `.gitleaksignore`) of the base commit, so a PR cannot silence its own findings. `.gitleaks.toml` keeps the default rules and skips only `generic-api-key` findings in `vendor/security-patches.json` whose secret is a bare 64-character hex digest (its SHA-256 file digests): any other rule or value, in any revision of the file, is still reported. `tests/zod-manifest-digests.test.cjs` pins the whole policy file and checks the manifest is canonical JSON (no duplicate property) holding only the digests of `vendor/zod/`. A `.gitleaksignore` fingerprint names a commit: one taken from a PR branch does not survive the squash merge, so a fingerprint must target the commit on `main` (a follow-up PR once the squash commit exists), or the false positive is fixed in the file itself.
- `.github/workflows/contracts.yml` (exact Node 24.21.0) runs `contracts:check` and `test:contracts` on every PR and on pushes to `main`.
- `.github/workflows/nextjs.yml` additionally runs lint + build on Node 20 for pushes/PRs to `main` (redundant with the reusable CICD).
- `Dockerfile`: two-stage `node:<ver>-bookworm-slim` build, standalone output, non-root `nextjs` user, `PORT=5000`, `CMD node server.js`.

## Legal pages (MAIR-292)

`src/app/mentions-legales/page.tsx` and `src/app/confidentialite/page.tsx` render `LEGAL_CONFIG`
(JSON of the chart's `global.legal`, read at request time by `src/lib/legal-config.ts`, missing
values shown as "À compléter par la mairie"); the root layout renders the lib `Footer` (`variant="horizontal"`, `legalLinks`, optional `APP_VERSION`)
linking to both on every page (the only footer `tests/login-page-html.test.cjs` allows). The other
fronts link there through `LOGIN_FRONT_URL`. `src/app/accessibilite/page.tsx` is the accessibility
statement, from the `accessibility` block of `LEGAL_CONFIG` (status `full` / `partial` / `none`, `none` when
missing; rate, date, contact, contents not accessible); the footer shows « Accessibilité : <statut> » linking
to it (lib `Footer` `accessibility`). Tests: `tests/legal-pages.test.cjs`.

## Isolated security & performance tests

Same pattern as the APIs/BFFs, adapted to a web front. Not part of `npm test`; they need Docker and `NODE_AUTH_TOKEN` (the front image is built from the production `Dockerfile`).

- `./security_test.sh` → `docker-compose-security.yml`: full isolated upstream stack (Postgres + Liquibase + `init-test.sql` seed, Redis, the authentication API; published GHCR images, versions overridable via `*_IMAGE` env vars) + this front, then `zap-baseline.py` (classic spider + AJAX spider `-j`, which renders the page in a headless browser so the `/api/auth/*` routes fetched by the bundle are scanned too, + passive scan) authenticated with the `accessToken` cookie `stack_secrets.sh` signs for the run. Any WARN/FAIL alert not set to IGNORE in `.zap/rules.tsv` fails the run; the server-error rule (100000) is not ignored, so a 5xx relayed by the proxy fails the scan.
- `./performance_test.sh` → `docker-compose-performance.yml`: same stack + k6 running `load-test.js`: a `reads` scenario (pages, then the probes `/health` and `/ready` through the proxy) and a `writes` scenario that signs in through `POST /api/auth/login` with the seeded credentials (`PERF_USER_EMAIL` / `PERF_USER_PASSWORD`, the clear text of the template hash); strict status checks and per-endpoint thresholds fail the run. Both stacks set `COOKIE_DOMAIN`, which the production image requires to issue the cookie.
- `./accessibility_test.sh` → `docker-compose-accessibility.yml`: same stack with the RGAA runner of `mairie360/CICD` (`cicd-repo/tests/a11y`, fetched at the pinned `cicd_version`, a tag or a commit SHA) instead of ZAP; it plays the anonymous states of `rgaa.yaml` (sign-in, refused sign-in, first-connection password change…) and writes `rgaa-report/`. The front runs on `${IMAGE_REF}`: the `rgaa` job of `promote-prod.yml` passes `<image>@<staging digest>`, the script builds `login-front:local` when it is empty.
- Test user is id 2 (seeded in `init-test.sql`); `security_test.sh` / `performance_test.sh` source `stack_secrets.sh`: a fresh Ed25519 key pair per run, `JWT_PRIVATE_KEY` + `JWT_PUBLIC_KEY` for the authentication API, no `JWT_SECRET`, and `ACCESS_TOKEN` (`sub=2`, EdDSA, signed like the API) for the runners; the compose files require them (`${VAR:?}`), so run the scripts rather than `docker compose up`. The e2e, accessibility and GDPR simulation stacks follow the same rule. The GDPR simulation stack also runs `core-api`, only to create and archive the personas (`target: core` of `gdpr-journey.yaml`): the front never calls it. The dev `docker-compose.yml` takes the key pair from the shell: `source ./stack_secrets.sh` before `docker compose up`. `TARGET_IMAGE` lets the stacks reuse a pre-built front image. These files are excluded from the image by `.dockerignore`.

## End-to-end journeys (MAIR-603)

`e2e/` holds the Playwright user journeys the prod promotion runs (`e2e_tests` job of `promote-prod.yml`, action `e2e/fronts` of mairie360/CICD, MAIR-602) on the verified `staging-<sha>` image: a front without `e2e/*.spec.ts` or `e2e_test.sh` fails that job. Not part of `npm test`.

- `./e2e_test.sh` → `docker-compose-e2e.yml`: the performance stack with a `playwright` service (`mcr.microsoft.com/playwright`, same version as the `@playwright/test` pinned in `e2e/package.json`, which `tests/e2e-policy.test.cjs` checks) in place of k6. The runner shares the network of `login-front` and opens `http://localhost:5000`: Chromium treats localhost as a secure context, so it keeps the `Secure` session cookies and sends the `Sec-Fetch-Site` header the same-origin guards require, which `http://login-front:5000` would not. It runs as the caller (`E2E_UID` / `E2E_GID`, exported by the script), copies `e2e/` to `/tmp/work`, runs `npm ci` there (public registry, no `NODE_AUTH_TOKEN`) and `npx playwright test`, then the stack is torn down. The report lands in `e2e-report/` (HTML, `results.json` for the promotion summary, traces and videos of the failed journeys; gitignored). `TARGET_IMAGE` tests a published or pre-built front image.
- Local iterations: `npm run e2e:install` once (Chromium), then `source ./stack_secrets.sh` (the key pair of the stack; the journeys sign with its `JWT_PRIVATE_KEY`), `docker compose -f docker-compose-e2e.yml up -d login-front` and `E2E_BASE_URL=http://localhost:5000 npm run e2e` (or `npx --prefix e2e playwright test --config e2e/playwright.config.ts --ui`), same origin as in the stack. Tear down with `docker compose -f docker-compose-e2e.yml down -v` before a new run: the journeys expect a fresh seed. Never run this stack next to the performance or security one of the same front (same container names).
- `e2e/login.spec.ts`: the journeys sign in through the real form (authentication API) with the template password `password_template`: user 2 (`first_connect = FALSE`) is sent to the requested front, user 3 (`first_connect` default `TRUE`) gets « Nouveau mot de passe », a wrong password shows « Identifiants incorrects. » with « Vérifiez votre email et votre mot de passe. », a cross-site `POST /api/auth/login` answers 403, `/api/auth/refresh` and `/api/auth/logout` answer 404 to the session of user 2 (Login no longer renews nor ends it), and the relay answers 404 on everything but the probes. The destination `DASHBOARD_FRONT_URL=http://dashboard.e2e.invalid/` is not in the stack: the browser request is fulfilled by the spec. The session cookie is checked on the `Set-Cookie` header (`headerValue`) and in the browser cookie jar: `COOKIE_DOMAIN=localhost` matches the origin the browser opens. No `e2e/support/session.ts`: Login issues the session, it does not receive one. One worker, in file order. The texts asserted are the French UI ones: keep them in sync when a label changes.
- The other specs share `e2e/support/journeys.ts` and the accounts of `e2e/seed/init-e2e.sql` (users 4 to 11, loaded after `init-test.sql`; it also sets `two_factor_policy.passkey_allowed`, so every password sign-in proposes a passkey and the non-passkey journeys decline it through the `mairie360.passkey-offer.dismissed` storage entry). `password-recovery.spec.ts` reads the reset link from the fake Resend (`fake-resend` service, WireMock journal, `E2E_FAKE_RESEND_URL`, published on 8025 for host runs). `second-factor.spec.ts` computes RFC 6238 codes from the secret of `e2e/seed/second-factor.json`, which the `totp-seal` service seals with the run's `TOTP_ENCRYPTION_KEY` (AES-256-GCM like the API) before the seeder runs; backup codes are seeded as argon2id hashes. `passkey.spec.ts` uses a CDP virtual authenticator (`WEBAUTHN_RP_ORIGIN` must equal `LOGIN_FRONT_URL`, port included). `security-alert.spec.ts` signs in to a seeded `session_security_alerts` row. Journeys that spend something once pick their account or code by `testInfo.retry` (CI retries once). The API's rate limit is off in the stack, so no journey plays a `429`.

## Comparison with the artifact (MAIR-1389, epic MAIR-1386)

The `design_match` job (mairie360/CICD `actions/design-match`, `design_match_plan` of `cicd.yml`, informative) compares the production build with the artifact « Login Mairie360 ». `design-match/` holds the artifact copy (`artifact/index.html`, recopy it when the artifact is validated), the frames of the journey written here (`artifact/maquette/frames.js`: the artifact has no frame mode yet, the engine injects it with its reference driver, plan `inject: true`; the file moves into the artifact at its next validation), the plan (`design-match.json`), the simulated authentication API (`mock-auth-api.mjs`, answers per scenario in `dataset.mjs`, smallest contract answer of `contract-sample.mjs` elsewhere, the same file as Mairie360_Web_Service) and `start.mjs` (API on 4011, the standalone server of the build on 5000: `next start` serves a standalone build's stylesheets as text). `tests/design-match-dataset.test.cjs` validates the answers and that the plan maps every frame. Docs and the first measure: `docs/en|fr/technical.md`.

- **Sheets** (`tests/styles-guard.test.cjs`): no `font-family`, no `font-size` in px, no rule on a bare html / body / heading / control outside `globals.css`'s base. `globals.css` keeps the 16 px root also against `html:has(body.mairie-ui)` (17 px in lib-components <= 2.15, removed by MAIR-1387): drop that selector once the lib is bumped.
- `e2e/login.spec.ts` (MAIR-1389 block): 16 px root, lib font and field height on `/`, `/forgot-password`, `/reset-password`; the field height check waits for a lib without the `main :is(input…)` 44 px rule and says so in an annotation meanwhile.
- `cicd.yml`, `dev-dependency-exception.yml`, `promote-*.yml` and `nightly-gates.yml` pin the CICD branch commit of MAIR-1390 until its release: re-pin them on the release tag before merging.

## Pull request reviewers

Every PR requests a review from the whole team, minus its author: `CarolinHugo`, `LAURETbenjamin`, `MathTek` and `Quentintnrl` (`gh pr create … --reviewer CarolinHugo,LAURETbenjamin,MathTek`). `.github/CODEOWNERS` makes GitHub request them automatically as well.

## Promotion to staging and prod (MAIR-494)

A push to `main` only releases dev (`cicd.yml` stops at `release-dev`). Staging and prod are manual:
`gh workflow run promote-staging.yml -R mairie360/Login_Web_Service` (main's newest commit) or `gh workflow run promote-staging.yml -R mairie360/Login_Web_Service -f sha=SHA` (a given commit), then the same with `promote-prod.yml`
(environments `Staging` / `Prod`). Staging refuses a commit without `dev-<sha>` and a green main run, and runs
the ZAP and k6 stacks on that image; prod refuses one without `staging-<sha>` and tags the version semantic-release computes
for that commit. `cicd.yml`, `promote-staging.yml` and `promote-prod.yml` pin the same mairie360/CICD release.

## Agent dev loop

`./agent_dev.sh` lets an agent run and observe the dev stack from a shell, without attaching to a terminal. `compose.agent.yml` is the overlay it adds (Postgres on `127.0.0.1:5432`, Redis on `127.0.0.1:6379`, bounded logs).

```bash
./agent_dev.sh up                 # build + start detached, wait for healthy, start `docker compose watch` in the background
./agent_dev.sh wait               # after an edit: block until http://localhost:3001/ answers again (prints the app logs on timeout)
./agent_dev.sh logs login-front 100        # last 100 log lines (compile errors show up here)
./agent_dev.sh sql "SELECT id, email FROM users LIMIT 5"
./agent_dev.sh redis KEYS '*'
./agent_dev.sh http GET /path     # authenticated call (admin EdDSA JWT, sub=1, signed with the stack's Ed25519 key)
./agent_dev.sh status | restart | down [-v]
```

The loop is: edit, `wait`, `http`/`sql` to check the behaviour, `logs` when it fails. The watcher state and the stack's Ed25519 key pair (from `stack_secrets.sh`, reused until `down -v`) live in `.agent/` (gitignored). Needs `NODE_AUTH_TOKEN` exported (GitHub Packages). The page is on http://localhost:3001; BFF User on 4000, Core API on 3000. `http GET /` returns the rendered HTML.
