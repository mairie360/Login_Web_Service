# Login_Web_Service — Technical documentation

## Shared UI 2.9.0 — MAIR-1261

The front pins `@mairie360/lib-components@3.1.2` (entries 3.0.0 to 3.1.2 in `tests/fixtures/shared-ui-releases.json`; 3.1.2 makes `DropdownMenu` usable from the keyboard, which Login does not render, MAIR-1506; 3.0.2 reports CSP violations through the Reporting API only; 3.0.1 gives the page title its line height without `!important`, so a user's text spacing applies, RGAA 10.12). Version 3 keeps the session cookies on the Login host and hands them over through `/api/auth/handoff` (MAIR-1287), styles without any `style` attribute and reports CSP violations (MAIR-1307): the control box of a field carries its text colour, the input inherits it.

The front pins `@mairie360/lib-components@2.9.0` (entries 2.8.0 and 2.9.0 added to `tests/fixtures/shared-ui-releases.json`). The 2.7 → 2.9 changes touch none of the components Login renders, except the shared `municipal-theme.css`. The login and force-change routes now answer a `description` next to `message` for a refused sign-in (401) and a refused new password (400); `use-login-form.ts` shows it as the second line of the `ErrorAlert`.

## Shared footer — MAIR-180

The package is pinned to published `@mairie360/lib-components@0.6.8` from
[the successful 0.6.8 publication](https://github.com/mairie360/lib-components/actions/runs/36836970818), including the sidebar-footer correction #388.
Login remains a standalone authentication page: this update adds no AppShell,
header, sidebar or footer.
Contracts, APIs/BFFs and deployment approvals are unchanged. Consumer adoption
is tracked in [shared issue #387](https://github.com/mairie360/lib-components/issues/387).

## Explicit frontend destinations (MAIR-177, MAIR-360)

Frontend redirects use only explicitly configured HTTP(S) URLs without embedded
credentials. There is no implicit localhost destination. Set the existing
`LOGIN_FRONT_URL` (protected fronts) and `DASHBOARD_FRONT_URL` (Login default)
at runtime, including local development. A valid configured return destination
may still be used by Login when its default is absent. Invalid or missing
Login destinations produce an uncached HTTP 503 message in the middleware;
Login itself displays an unavailable state without a form when no destination
can be resolved. The existing `DASHBOARD_FRONT_URL` must be supplied to Login
in each environment; no BFF/API contract or secret is added.


[Module overview](module.md) · [Français](../fr/technical.md) · [README](../../README.md)

## Architecture and request handling

Next.js 16.4.5, React 19 and TypeScript application using the App Router. The browser calls same-origin routes; the Next.js server calls the **authentication API** (`Auth_API`) directly. There is no BFF between them.

```mermaid
flowchart LR
  Browser --> Next["Login_Web_Service"]
  Next --> API["Auth_API"]
```

The page validates its `redirect` query parameter on the server: only an absolute HTTP(S) URL whose origin matches a configured `*_FRONT_URL` is accepted; otherwise it uses `DASHBOARD_FRONT_URL`. The validated destination is used after normal sign-in and first-sign-in password change. `/api/auth/login` checks email format and non-empty password before calling the API, then sends email, password and user-agent as `device_info` (`Navigateur inconnu` when the browser sends none) to `POST /api/v1/auth/login`. A 412 with a token becomes a `requiresPasswordChange` response; a `202` (`2fa_required`, `2fa_setup_required`) keeps its token in an HttpOnly cookie and opens the second step or the mandatory enrolment. A success hands the session over in the `Authorization: Bearer` response header (access JWT) and in the body (`refresh_token`): the handler turns both into the shared HttpOnly cookies and never sends them to the browser's JavaScript. Password change maps `newPassword` to `new_password` and forwards the temporary token; a 401 or 403 (token refused, expired, or account past its first connection) clears it and asks to sign in again. Upstream statuses are kept, but the displayed message is chosen by the front from the status: the API refuses in `text/plain` with technical English texts that are never shown. Three of those texts are read to tell a refusal apart from a wrong code (`src/lib/auth-refusal.ts`): `Invalid or expired login token.`, `Invalid or expired enrolment token.` (the agent starts again from the password) and `Backup code already used.`.

The screens shown right after a sign-in call the API with the session just opened (Login's access cookie sent as a Bearer token): the passkey proposal (`/api/passkeys*` → `/api/v1/user/me/passkeys/…`; the creation options carry the password the agent just signed in with, `{ currentPassword }` → `current_password`, since a session alone starts no registration, and the offer is not shown when no password was typed) and the unusual-activity alert (`/api/security-alert*` → `/api/v1/user/me/security-alert/…`).

A password reset on an account that has, or must enrol, a second factor is answered `202` by the API: the password is changed but no session is opened. `/api/auth/reset-password` then answers `{ success: true, signInRequired: true }` without any cookie, and the page sends the agent to the sign-in, which runs the second step with the new password.

A new password used recently (the current one or one of the last five) is refused by the API with `409 text/plain` `password_reused: …` on `force_change_password` and `reset_password` (MAIR-1417). `/api/auth/force-change-password` and `/api/auth/reset-password` answer `409 { message: "Ce mot de passe a déjà été utilisé, choisissez-en un nouveau." }`: the one-time token is not spent, so the `passwordChangeToken` cookie is kept, no `restartLogin` is sent and the reset link stays usable. Both screens show that message alone and keep the input; another `409` keeps the generic message.

The link of an e-mail address change (`<PUBLIC_URL>/confirm-email?token=<token>`, sent by the business API when the agent asks for a new address in Settings) opens `/confirm-email` (MAIR-1512). Opening it sends nothing: the token works once and mail scanners open links, so only the button calls `POST /api/auth/confirm-email`, which forwards `{ token }` to `POST /api/v1/auth/confirm_email`. No session is needed, opened or closed, and no cookie is touched. The API refuses in `text/plain`; the route keeps its status and the page shows its own message (`src/lib/email-confirmation.ts`):

| Answer | What the page shows | Confirm again |
| --- | --- | --- |
| 200 | the new address is the sign-in address, link to the sign-in | no |
| no or malformed token | incomplete link, open the e-mailed link again (also after a reload: the token leaves the address bar) | no |
| 400, 401 | link expired or already used, sign in with the new address or ask again in Settings | no |
| 409 | the address was taken by another account meanwhile, ask for another one in Settings | no |
| 429 | too many attempts, with the `Retry-After` delay; this attempt does not spend the link | yes |
| 5xx, timeout, network | the confirmation did not go through | yes |

The API spends the token before it writes the address: after a 5xx or a timeout, a second attempt can answer 401 although the address was changed, or although it was not. A 429 can follow such a failure too. That is why none of these messages says that the address or the link is untouched. The page and its answers are `no-store` and `no-referrer`, like the password reset.

The generic proxy reads the versioned OpenAPI contract and only relays the probes of the API (`/health`, `/ready`, see below). It filters transport headers, disables caching and does not follow redirects. Its timeout is 15 seconds.

## Data and persistence

This repository defines no database of its own. The authentication API owns the sign-in state: it checks passwords, second factors and passkeys in PostgreSQL, keeps one-time tokens and the session state in Redis, signs the session JWTs and e-mails the recovery links. Accounts, roles and every administration operation belong to the business API, which this front never calls.

React state manages display and pending operations. The only state this front stores is in cookies: Login's own session pair (`__Host-accessToken` / `__Secure-refreshToken` in production, `accessToken` / `refreshToken` otherwise) and the short-lived tokens of a sign-in in progress (`passwordChangeToken`, `twoFactorToken`, `twoFactorSetupToken`).

## Installation and local startup

Use Node.js 24.21.0 (the version pinned in CI and Docker) to reproduce the contract job and npm with the committed lockfile. Other job and Docker versions are detailed below.

Private `@mairie360/*` dependencies require GitHub Packages access. Set `NODE_AUTH_TOKEN` in the environment to a token allowed to read these packages, as configured in `.npmrc`. Do not commit its value.

```bash
npm ci
```

Create `.env.local` in the repository root. Example for an authentication API running on the same machine:

```dotenv
AUTH_API_URL=http://localhost:3007
DASHBOARD_FRONT_URL=http://localhost:5008/
PROJECT_FRONT_URL=http://localhost:5001/
```

Start the authentication API, the only service this web service calls, then start the web service. Port `5000` below is an explicit local choice to avoid collisions; it is not a claim about ports in every Compose file.

```bash
npm run dev -- --port 5000
```

Open `http://localhost:5000`. To run the build with the Next.js script:

```bash
npm run build
npm run start -- --port 5000
```

## Configuration

Values below are local examples or explicitly described behavior, not production credentials.

| Variable or precedence | Example / stated fallback | Purpose |
| --- | --- | --- |
| `AUTH_API_URL` | http://localhost:3007 | Base URL of the authentication API, the only upstream; an explicit HTTP(S) URL without credentials, query or fragment. Missing or invalid configuration returns an uncached 503 without an upstream call. `BFF_USER_API_URL` / `USER_BFF_URL` are no longer read. |
| `COOKIE_DOMAIN` | — | Parent domain the former fronts shared their cookies on. Optional: the session cookies are host-only; when set, the plain `accessToken` / `refreshToken` left on that domain are expired at each sign-in. |
| `TRUST_INGRESS_IP_HEADERS` | `false` | Set to `true` only when the frontend is reachable exclusively through an ingress that owns `X-Forwarded-For` and `X-Real-IP` (with direct pod access blocked). Then the sign-in, password-change, session and proxied routes relay those headers to the authentication API, which rate limits per client address. Direct/local requests discard them by default. The API must separately trust this front as a proxy (`TRUSTED_PROXIES`); this flag does not configure it. |
| `DASHBOARD_FRONT_URL` | — | Default destination when `redirect` is absent or invalid. Required unless an explicit allowed return URL is supplied. |
| `PROJECT_FRONT_URL` | — | Projects origin allowed for an explicit `redirect`; no longer the default. |
| `*_FRONT_URL` | — | Runtime-configured public front origins accepted for the `redirect` destination; these values are read on the server, not sent to the browser. |
| `FEATURE_FLAGS` | `*` in every local and test stack | Feature flags of the instance (MAIR-1463), read by the server at each request: comma-separated flag names, or `*` for every flag. Unset or empty, every feature is disabled. Never a `NEXT_PUBLIC_*` variable: the image is promoted without a rebuild. |

Inside a container, `localhost` refers to that container. Use the DNS name of the API service on the Docker network (`http://auth-api:3000` in the Compose files of this repository) or a reachable host address.

## Feature flags (MAIR-1463)

A feature is shipped disabled until the recette validates it (epic MAIR-1457). The flags of the instance come from `FEATURE_FLAGS`, which the Helm chart of Deploiment injects into every front (`*` in dev and staging, the validated list in prod); the docker compose stacks of this repository set `*`. A flag name is lowercase kebab-case named after the feature (`magic-link`), never a ticket number, and is declared in Deploiment's `features.yaml`; an invalid entry is ignored with a warning, a name no code checks enables nothing.

- `src/lib/feature-flags.ts`: `parseFeatureFlags`, `readFeatureFlags` (the server environment, at each request), `isFeatureEnabled`, and the serializable shape `{ all, names }`.
- The root layout reads the flags on the server and hands them to `FeatureFlagsProvider` (`src/components/FeatureFlagsProvider`, also `useFeature(name)`); the layout itself (footer) can test `isFeatureEnabled` directly.
- A button, a link or a block: wrap it in `<Feature name="…">` (`src/components/Feature`, optional `fallback`). A disabled feature leaves nothing in the DOM; wrap the whole `li` or region so no empty list item or landmark is left.
- A page: call `requireFeature('…')` (`src/lib/require-feature.ts`) first in its server component: a direct access answers Next's 404. The routes of the authentication API behind a disabled feature answer 404 on the API side.

## Routes and data contract

Inventory extracted from `contracts/openapi.json`, rebuilt from the published `@mairie360/auth-api-openapi` package pinned in `package.json`. Replace brace parameters with real identifiers. Detailed types and required fields are defined in that contract. The package (orval output) only types success responses, shown as `2XX`: refusals (plain text), formats and response headers are not part of it.

The browser never reaches these operations directly, except the two probes. Every operation that opens, renews or ends a session answers tokens in a header or a body, so it is only called by the route handlers of `src/app/api/`, which keep the tokens in HttpOnly cookies. The catch-all relay (`src/app/[...path]/route.ts`) only serves its allow-list (`src/lib/relayed-paths.ts`): `/health` and `/ready`. Every other path, contract operations included, answers 404 without contacting the API; a method the contract does not declare answers 405. The business routes the former BFF relayed (`/me`, `/session/me`, `/check_apis`, `/admin/*`) are gone: the other fronts read them through their own BFF.

| Method | Path | Declared body | Declared statuses |
| --- | --- | --- | --- |
| POST | `/api/v1/auth/2fa/confirm` | application/json | 2XX |
| POST | `/api/v1/auth/2fa/setup` | application/json | 2XX |
| POST | `/api/v1/auth/confirm_email` | application/json | 2XX |
| POST | `/api/v1/auth/force_change_password` | application/json | 2XX |
| POST | `/api/v1/auth/forgot_password` | application/json | 2XX |
| GET | `/api/v1/auth/jwks` | — | 2XX |
| POST | `/api/v1/auth/login` | application/json | 2XX |
| POST | `/api/v1/auth/login/2fa` | application/json | 2XX |
| POST | `/api/v1/auth/logout` | application/json | 2XX |
| POST | `/api/v1/auth/passkey` | application/json | 2XX |
| POST | `/api/v1/auth/passkey/options` | — | 2XX |
| POST | `/api/v1/auth/passkey/setup` | application/json | 2XX |
| POST | `/api/v1/auth/passkey/setup/options` | application/json | 2XX |
| POST | `/api/v1/auth/reset_password` | application/json | 2XX |
| POST | `/api/v1/sessions/refresh` | application/json | 2XX |
| POST | `/api/v1/user/me/passkeys/` | application/json | 2XX |
| POST | `/api/v1/user/me/passkeys/options/` | — | 2XX |
| PATCH | `/api/v1/user/me/passkeys/{id}/` | application/json | 2XX |
| GET | `/api/v1/user/me/security-alert/` | — | 2XX |
| POST | `/api/v1/user/me/security-alert/{alertId}/acknowledge/` | — | 2XX |
| GET | `/health` | — | 2XX |
| GET | `/ready` | — | 2XX |

### Pages and local adapters

| Page | Source |
| --- | --- |
| `/` | [src/app/page.tsx](../../src/app/page.tsx) |
| `/confirm-email` | [src/app/confirm-email/page.tsx](../../src/app/confirm-email/page.tsx) |

| Method | Local route | Source |
| --- | --- | --- |
| POST | `/api/auth/confirm-email` | [src/app/api/auth/confirm-email/route.ts](../../src/app/api/auth/confirm-email/route.ts) |
| POST | `/api/auth/force-change-password` | [src/app/api/auth/force-change-password/route.ts](../../src/app/api/auth/force-change-password/route.ts) |
| POST | `/api/auth/force_change_password` | [src/app/api/auth/force_change_password/route.ts](../../src/app/api/auth/force_change_password/route.ts) |
| POST | `/api/auth/login` | [src/app/api/auth/login/route.ts](../../src/app/api/auth/login/route.ts) |
| POST | `/api/auth/login/2fa` | [src/app/api/auth/login/2fa/route.ts](../../src/app/api/auth/login/2fa/route.ts) |
| POST | `/api/auth/2fa/setup` | [src/app/api/auth/2fa/setup/route.ts](../../src/app/api/auth/2fa/setup/route.ts) |
| POST | `/api/auth/2fa/confirm` | [src/app/api/auth/2fa/confirm/route.ts](../../src/app/api/auth/2fa/confirm/route.ts) |
| POST | `/api/auth/passkey/options` | [src/app/api/auth/passkey/options/route.ts](../../src/app/api/auth/passkey/options/route.ts) |
| POST | `/api/auth/passkey` | [src/app/api/auth/passkey/route.ts](../../src/app/api/auth/passkey/route.ts) |
| POST | `/api/passkeys/options` | [src/app/api/passkeys/options/route.ts](../../src/app/api/passkeys/options/route.ts) |
| POST | `/api/passkeys` | [src/app/api/passkeys/route.ts](../../src/app/api/passkeys/route.ts) |
| POST | `/api/passkeys/name` | [src/app/api/passkeys/name/route.ts](../../src/app/api/passkeys/name/route.ts) |
| GET | `/api/security-alert` | [src/app/api/security-alert/route.ts](../../src/app/api/security-alert/route.ts) |
| POST | `/api/security-alert/acknowledge` | [src/app/api/security-alert/acknowledge/route.ts](../../src/app/api/security-alert/acknowledge/route.ts) |


## Session, permissions and errors

The sign-in page has no logout screen and no session resume (MAIR-900), and no longer serves
`POST /api/auth/logout` nor `POST /api/auth/refresh`: the single front renews and ends its session through its BFF.
No route handler, proxy, cookie policy or published contract is changed.

The real consumer HTTP tests load `Login.tsx` and `Logout.tsx` through the TSX
loader, retaining inline source maps so Node coverage counts their actual
source lines. Existing 60% gates remain unchanged. Error-status mocks use
explicit contract exceptions with validated `ErrorResponse` bodies.
Native loopback verification uses a disposable cookie jar; it is not proof
of real authentication, global revocation or deployment. RGAA work remains
separate; existing main checks are neither disabled nor reconfigured.

Browser authentication mutations require `Sec-Fetch-Site: same-origin`; a supplied `Origin` must match the public `LOGIN_FRONT_URL`, or the request origin when that URL is unset. Login and first-password-change POSTs require the `application/json` media type (a charset is accepted). The handlers apply the checks before parsing a body or contacting the authentication API. Invalid origin metadata returns an uncached 403; a simple form media type returns an uncached 415. Neither refusal changes a cookie.

The session cookies are host-only (no `Domain`): `__Host-accessToken` (path `/`) and `__Secure-refreshToken` (path `/api`) in production, `accessToken` / `refreshToken` in development. They are HttpOnly, SameSite strict and Secure in production. Its lifetime never exceeds the JWT `exp` or 24 hours; opaque or malformed access tokens receive a one-hour fallback, and expired JWTs are rejected. The sign-in handlers read the session the authentication API hands over (`src/lib/auth-api-session.ts`): the access JWT of the `Authorization: Bearer` response header and the `refresh_token` of the body, then apply the frontend's own cookie scopes. A missing or malformed header or token opens no session (502), and cookies set by the upstream are never adopted nor forwarded.

The refresh token is kept in the separate refresh cookie described above (path `/api`, host-only like the access cookie). The single front renews and ends the session through its BFF; Login does neither. The test stacks run the authentication API and the database on the moving tag of the stage under test, `${UPSTREAM_TAG:-dev}`.

The generic proxy returns 400 for an invalid path, 404 for a path outside its allow-list, 405 for a disallowed method and 502 when the API is unreachable or times out. The responses of the probes are preserved.

Every response carries `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` and `Cross-Origin-Resource-Policy`, `Cross-Origin-Embedder-Policy` and `Cross-Origin-Opener-Policy` (`next.config.ts`), and `X-Powered-By` is disabled. [src/middleware.ts](../../src/middleware.ts) adds a `Content-Security-Policy` with a per-request nonce to every page (the sign-in page is public, so there is no authentication gate), which Next.js applies to its scripts. Pages are therefore rendered on demand (`dynamic = "force-dynamic"` in the layout). Stylesheets are limited to the origin and the nonce; `style` attributes are refused (`style-src-attr 'none'`, lib-components 3, MAIR-1307: the shared components style through classes) and every violation is reported to `POST /api/csp-report` (`report-to csp-endpoint` with the `Reporting-Endpoints` header; since lib-components 3.0.2 no `report-uri`, which ZAP flags as deprecated, so browsers without the Reporting API send no report), which logs the directive, the origin or keyword blocked and the page path, nothing else; and `next dev` also allows `'unsafe-eval'`. Any new external resource (image, font, API called from the browser) must be added to the policy in `src/lib/content-security-policy.ts`.

## Synchronization and verification

The only contract is the authentication API's, as **published** in `@mairie360/auth-api-openapi`, pinned to an exact version: a release `X.Y.Z`, or the `0.0.0-dev-<sha7>` package the CICD publishes for each commit of the API's `main`, or, once that commit is released on staging, its `0.0.0-staging.<sha7>` package (never a range, never a copy from a checkout of the API, which can be ahead of what is published). After a new release or dev package of the API:

```bash
npm install --save-exact @mairie360/auth-api-openapi@<version>
npm run contracts:sync
npm run contracts:check
npm test
npm run lint
npm run build
```

The package contains orval TypeScript, not `openapi.json`: [scripts/orval-contract.mjs](../../scripts/orval-contract.mjs) rebuilds the OpenAPI document from it and `contracts:sync` writes it to `contracts/openapi.json` (read by the proxy and the tests). `contracts:check` fails if the version is not an accepted exact version ([scripts/contract-version.mjs](../../scripts/contract-version.mjs)), if the installed package differs from `package.json`, if a `@mairie360/bff-*-openapi` package appears (this front has no BFF) or if the snapshot is stale. Route handlers import their types from `@mairie360/auth-api-openapi/model` and their paths from the `get…Url()` helpers of the package (`src/lib/auth-api.ts`). The `docker-compose*.yml` files do not move: they run `auth-api` on `${UPSTREAM_TAG:-dev}`.

A pull request may also pin `0.0.0-pr-<n>-<sha7>`, the preview the CICD publishes for an open pull request of the API (MAIR-1244), to test a contract change before the API merges it; the `contract_pins` check of mairie360/CICD fails until it is replaced by the `0.0.0-dev-<sha7>` of the merge commit.

Unit tests run the route handlers and the proxy with the real `fetch` against a fake authentication API served over HTTP ([tests/support/contract-mock-server.cjs](../../tests/support/contract-mock-server.cjs)) and driven by `contracts/openapi.json`: any request outside the contract (path, method, parameter, body), any mocked success that does not match its schema, or any call to another origin fails the test. Refusals, which the package does not type, are mocked as the API sends them: `text/plain`. [tests/network-calls.test.cjs](../../tests/network-calls.test.cjs) lists every `fetch` of the source and fails on a call that is neither a declared operation reached through `authApiUrl()` nor a same-origin route handler, and on any upstream variable other than `AUTH_API_URL`.

For documentation-only changes, check links, accuracy in both languages and `git diff --check`; do not regenerate contracts without changing the package version.

## CI/CD and Docker execution

The `contracts.yml` job uses Node.js 24.21.0 with checkout and setup-node pinned by immutable commits. It runs on pull requests, manual dispatch and pushes to `main` only (MAIR-436); it installs with `npm ci`, checks contracts and runs the associated tests.

`cicd.yml` calls `mairie360/CICD/.github/workflows/frontend-cicd.yml` pinned to a CICD commit, with the same `cicd_version` and `node_version: "24.21.0"`. It runs on pull requests, on manual dispatch and on pushes to `main` only; its token is read-only by default and only the job calling the release pipeline gets `contents`, `packages` and `id-token` write scopes (MAIR-436, `tests/workflow-permissions.test.cjs`). Reusable steps and GitHub environments determine actual checks, publications and deployments.

Lint and build are owned by the shared frontend CICD on Node.js 24.21.0. The redundant `nextjs.yml` workflow was removed for MAIR-403. The separate contract consistency and Dev exception workflows, required checks, scanners, environments and approval gates are retained.

The Dockerfile pins `NODE_VERSION=24.21.0` bookworm-slim by digest and builds Next.js `standalone`; the image command is `["node", "server.js"]` as the non-root `nextjs` user. Image ports and Compose mappings can differ from the local port suggested above.

Before running Docker, check service variables, build secrets and networks in the repository files. Green CI validates its jobs; it does not prove business-service availability in a remote environment.

### Comparison with the artifact (MAIR-1389, epic MAIR-1386)

The `design_match` job of the CI (mairie360/CICD `actions/design-match`, informative until the gaps are fixed)
compares the screens with the artifact « Login Mairie360 »; its summary lists, per frame, the share of differing
pixels, the texts whose computed style differs (grouped by lib component) and the `--mairie-*` variables that
differ. Everything it needs lives in `design-match/`:

- `artifact/index.html`: the copy of the artifact (private on claude.ai, the CI cannot fetch it), recopied when the
  artifact is validated.
- `artifact/maquette/frames.js`: the frames of the sign-in journey (`connexion/<view>/<state>/clair`). The artifact
  has no frame mode yet: this file is written here, the engine injects it with its reference driver into the page
  (plan `inject: true`), and it moves into the artifact (with `maquette/driver.js` and `maquette.html`) at its next
  validation.
- `design-match.json`: the plan, frame → route, scenario of the simulated API and steps; `skip` says why a frame is
  not compared (the browser's WebAuthn window, the alert after a completed sign-in, the accessibility statement).
- `mock-auth-api.mjs` + `dataset.mjs` + `contract-sample.mjs`: the simulated authentication API (this front has no
  BFF). Per scenario (`default`, `refused`, `unavailable`, `first-connection`, `two-factor`, `setup-required`) it
  answers the sign-in as the API does, and the smallest contract answer elsewhere.
  `tests/design-match-dataset.test.cjs` validates the answers against `contracts/openapi.json`.
- `start.mjs`: the simulated API on 4011 and the standalone server of the build on 5000.

Locally: `npm run build`, `node design-match/start.mjs`, then from a mairie360/CICD checkout
`node actions/design-match/run.mjs --plan <front>/design-match/design-match.json --out /tmp/design-match`.

First measure (2026-12-15, lib-components 2.15.1, 11 frames compared, 3 skipped): the root of the page was 17 px
(the lib's `html:has(body.mairie-ui)` rule outweighed the 16 px of MAIR-1261; `globals.css` now repeats that
selector). What remains comes from the lib's components and is listed in MAIR-1389: page title weight 750 / -0.4 px
(artifact 700 / -0.2 px), button and link weight 600 (550), footer 14 px / 500 (12 px / 400), field labels and the
required mark 16 px / 400 (14 px / 500), « Mot de passe oublié ? » 14 px (16 px), passkey button colour.

Rules of the sheets, kept by `tests/styles-guard.test.cjs`: no `font-family`, no `font-size` in pixels, no rule on a
bare element (html, body, a heading, a control) outside `globals.css`'s base. `e2e/login.spec.ts` checks the 16 px
root, the lib font and the field height on the sign-in, forgotten and reset password screens.

### End-to-end journeys (MAIR-603)

`./e2e_test.sh` starts `docker-compose-e2e.yml` (the performance stack with a Playwright runner in
place of k6) and runs the journeys of `e2e/` on the real authentication API: sign-in of a returning agent and redirection to the requested front, first sign-in asking for a new password, refusal of wrong credentials and of a sign-in posted from another site, renewal then closing of the session at the API, and a relay that only serves the probes; then a forgotten password reset from the e-mailed link, sign-ins with an authenticator code and with a backup code (a spent code refused, five wrong codes ending the login session), a passkey created after a password sign-in then used alone (Chromium virtual authenticator), a pending security alert shown then acknowledged, and a new e-mail address confirmed from its link (spent once, refused when another account holds the address). The business API, which records the address changes, is not in the stack: `email-changes` writes them in Redis the way it does (`e2e/seed/email-changes.sh`). The stack adds a fake Resend (WireMock, `e2e/fake-resend/`) whose journal holds the reset link, seeds these accounts with `e2e/seed/init-e2e.sql` (passkeys accepted by the policy) and seals their authenticator secret at start-up with the run's `TOTP_ENCRYPTION_KEY` (`e2e/seed/seal-totp.mjs`, `stack_secrets.sh`). The API's rate limit stays off, so its `429` is covered by the route and component tests only. The prod promotion runs the same script on
the verified `staging-<sha>` image (`e2e_tests` job, mairie360/CICD `actions/e2e/fronts`,
MAIR-602) and blocks the release when a journey fails or when the folder is missing. The report
(HTML, traces and videos of the failed journeys) is kept in `e2e-report/`. For local iterations,
start the stack with `docker compose -f docker-compose-e2e.yml up -d login-front` and run
`E2E_BASE_URL=http://localhost:5000 npm run e2e` (after `npm run e2e:install`); tear it down with
`docker compose -f docker-compose-e2e.yml down -v` before a new run.

## Troubleshooting

If every sign-in answers 503, check `AUTH_API_URL`. A 502 or 504 means the API is unreachable or slow: check its `/ready` probe, which this front relays. A 502 on a sign-in while `/ready` answers means the API replied without the session this front expects: a success must carry the `Authorization: Bearer` response header and a `refresh_token` in its body (check that both are present, never log their values), and a proxy in between must not strip that header. If first-sign-in password change fails, check the temporary token (ten minutes) and the Redis of the API. A `429` comes from the rate limits of the API: check that it sees the real client address (`TRUST_INGRESS_IP_HEADERS` here, `TRUSTED_PROXIES` there).

For a 401 right after a sign-in, check the handoff (below), the front's `/api/auth/handoff` route and the public key the other services verify it with (`JWT_PUBLIC_KEY`, the key of the authentication API). A 404 on a path such as `/me` is expected: this front no longer relays business routes.

## Repository reference

- [src/app/page.tsx](../../src/app/page.tsx)
- [src/components/Login/Login.tsx](../../src/components/Login/Login.tsx)
- [src/app/api/auth/login/route.ts](../../src/app/api/auth/login/route.ts)
- [src/app/api/auth/force-change-password/route.ts](../../src/app/api/auth/force-change-password/route.ts)
- [src/lib/auth-api.ts](../../src/lib/auth-api.ts)
- [src/lib/auth-api-proxy.ts](../../src/lib/auth-api-proxy.ts)
- [src/app/[...path]/route.ts](../../src/app/%5B...path%5D/route.ts)
- [contracts/openapi.json](../../contracts/openapi.json)
- [scripts/orval-contract.mjs](../../scripts/orval-contract.mjs)
- [scripts/contracts.mjs](../../scripts/contracts.mjs)
- [package.json](../../package.json)
- [.github/workflows/contracts.yml](../../.github/workflows/contracts.yml)
- [.github/workflows/cicd.yml](../../.github/workflows/cicd.yml)
- [Dockerfile](../../Dockerfile)
- [docker-compose.yml](../../docker-compose.yml)

Historical supplements: [BFF.md](../../BFF.md), [BACKEND.md](../../BACKEND.md). Proposed requirements must remain distinct from implemented behavior.


### Shared session

Login only opens the shared session. It serves neither a renewal nor a sign-out: the single business front (`Mairie360_Web_Service`) owns the session cookies and renews and ends the session through its own BFF, which relays the authentication API (`POST /api/v1/sessions/refresh`, `POST /api/v1/auth/logout`). `POST /api/auth/refresh` and `POST /api/auth/logout` answer the relay's 404 here, without reaching the API.

## Legal pages (MAIR-292)

`/mentions-legales` (legal notice) and `/confidentialite` (privacy policy) are public pages of this
front, rendered at request time from `LEGAL_CONFIG`: the JSON of the instance's `global.legal`,
passed by the Devops/Deploiment chart (mairie's identity, publication director, DPO, host, retention
periods and subprocessors decided in `compliance/<org>/`). One image serves every mairie; a missing
value is shown as "À compléter par la mairie", never invented. Every page of this front links to
both (layout footer); the other fronts link to them through `LOGIN_FRONT_URL`.

`/accessibilite` is the accessibility statement (art. 47 of law 2005-102, RGAA), public as well and
read from the `accessibility` block of `LEGAL_CONFIG`: `status` (`full`, `partial` or `none`),
`rate` (0 to 100), `date`, `contact` and `nonCompliant` (list of contents not yet accessible). An
unknown or missing status is `none` ("non conforme"), the law's answer without an audit; the other
missing values are shown as "À compléter par la mairie". The footer of every page shows
« Accessibilité : <status> » (lib `Footer` `accessibility` prop) linking to it.

## Session handoff to the front

The session cookies are host-only, so the front never reads Login's. After a sign-in (or a password reset that opens a session) the page navigates to `GET /api/auth/handoff?redirect=<front URL>` (`src/app/api/auth/handoff/route.ts`), accepted only from Login's own page (`Sec-Fetch-Site: same-origin`) and only towards a configured front (`resolveLoginRedirect`). The route trades Login's refresh token for a one-time code on the authentication API (`POST /api/v1/auth/session/handoff`, 60 s), drops Login's cookies and answers a `303` to the front's own `/api/auth/handoff?code=…&next=…`, which exchanges the code through its BFF and sets its own cookies. Without a session the agent goes to the front as is; an ended or renewed session (401/409) goes back to the sign-in with the same `redirect`; a limit answers 429, an unavailable API 503 (Login's session is kept for a retry).
