import http from 'k6/http';
import { check, sleep, group } from 'k6';

// ---------------------------------------------------------------------------
// k6 load test of the Login front (Login_Web_Service).
// Two scenarios run side by side against the routes the Next.js server really serves:
//   * `reads`: the pages, then the probes /health and /ready relayed by the same-origin proxy to the
//     authentication API, with the accessToken cookie a browser would hold;
//   * `writes`: the browser sign-in flow, POST /api/auth/login (authentication API: argon2id
//     verification, session creation), so the write path is measured and a 401/412/redirect
//     fails the run. Login no longer ends sessions: the single front does it through its BFF.
// MAIR-1406: the requests belong to the modules of test-modules.json (`k6` key). K6_MODULE (set by
// performance_test.sh, one fresh stack per module) runs only that module's requests, scenarios and
// thresholds; unset (or `all`), every module in one run, as before.
// ---------------------------------------------------------------------------

const BASE_URL = __ENV.BASE_URL || 'http://localhost:5000';
// Session of the user of init-test.sql (sub=2): an EdDSA JWT signed like the authentication API by
// stack_secrets.sh with the run's key. k6 cannot sign Ed25519, so the token is passed in.
const ACCESS_TOKEN = __ENV.ACCESS_TOKEN;
const USER_EMAIL = __ENV.PERF_USER_EMAIL || 'perf-tester@mairie360.fr';
// Clear text of the argon2id template hash seeded by init-test.sql (Database repository).
const USER_PASSWORD = __ENV.PERF_USER_PASSWORD || 'password_template';

const STAGES = [
  { duration: '30s', target: 20 }, // ramp up
  { duration: '1m', target: 20 }, // plateau
  { duration: '10s', target: 0 }, // ramp down
];

// p(95) budget of each `endpoint` tag; only the endpoints of the selected modules get a threshold, so a
// module never carries the threshold of a request it does not send.
const ENDPOINT_THRESHOLDS = {
  page: ['p(95)<800'], // Next.js page render
  health: ['p(95)<150'], // same-origin proxy -> API /health
  ready: ['p(95)<500'], // proxy + API readiness (Postgres and Redis round trips)
  login: ['p(95)<1500'], // argon2id verification + session creation
};

/** The k6 part of the modules K6_MODULE selects (every module with a `k6` key when unset or `all`). */
function selectModules(file, name) {
  const modules = Object.entries(file.modules).filter(([, spec]) => spec.k6);
  const wanted = String(name || '').trim();
  if (!wanted || wanted === 'all') return modules;
  const selected = modules.filter(([module]) => module === wanted);
  if (!selected.length) throw new Error(`K6_MODULE=${wanted} is not a k6 module of test-modules.json`);
  return selected;
}

/** Scenarios, thresholds and requests of the selected modules. */
function buildPlan(modules) {
  const reads = modules.flatMap(([, spec]) => spec.k6.reads || []);
  const writes = modules.some(([, spec]) => spec.k6.writes);
  const scenarios = {};
  if (reads.length) scenarios.reads = { executor: 'ramping-vus', startVUs: 0, stages: STAGES, exec: 'reads', gracefulRampDown: '5s' };
  // Few VUs on purpose: every iteration hashes a password on the API and opens a session.
  if (writes) scenarios.writes = { executor: 'constant-vus', vus: 3, duration: '1m40s', exec: 'writes' };
  const thresholds = {
    http_req_failed: ['rate<0.01'], // < 1% of HTTP errors
    checks: ['rate>0.99'], // a redirect (307) is not an HTTP error: the checks catch it
  };
  const endpoints = new Set(reads.map((read) => read.endpoint));
  if (writes) endpoints.add('login');
  for (const endpoint of endpoints) {
    if (!ENDPOINT_THRESHOLDS[endpoint]) throw new Error(`no threshold for the endpoint tag ${endpoint}`);
    thresholds[`http_req_duration{endpoint:${endpoint}}`] = ENDPOINT_THRESHOLDS[endpoint];
  }
  return { modules: modules.map(([module]) => module), reads, scenarios, thresholds };
}

const PLAN = buildPlan(selectModules(JSON.parse(open(__ENV.TEST_MODULES_FILE || '/test-modules.json')), __ENV.K6_MODULE));
console.log(`k6 modules: ${PLAN.modules.join(', ')}`);

export const options = { scenarios: PLAN.scenarios, thresholds: PLAN.thresholds };

function sessionToken() {
  if (!ACCESS_TOKEN) throw new Error('ACCESS_TOKEN is not set: run ./performance_test.sh, which signs it.');
  return ACCESS_TOKEN;
}

// The authentication route handlers only accept same-origin browser requests (rejectUnsafeAuthRequest).
const BROWSER_HEADERS = {
  Accept: 'application/json',
  Origin: BASE_URL,
  'Sec-Fetch-Site': 'same-origin',
  'User-Agent': 'k6 load test',
};

export function setup() {
  return { token: sessionToken() };
}

export function reads(data) {
  const cookie = { Cookie: `accessToken=${data.token}` };
  // redirects: 0 : a redirect (e.g. to the Login page when the cookie is refused)
  // must fail the check instead of being followed outside the stack.
  // The reset page is read with a disposable, invalid token (test-modules.json): it exercises the landing/error
  // state without sending email or changing passwords.
  for (const read of PLAN.reads) {
    group(read.group, () => {
      const res = http.get(`${BASE_URL}${read.path}`, { headers: cookie, redirects: 0, tags: { endpoint: read.endpoint } });
      check(res, { [read.check]: (r) => r.status === 200 && (!read.contains || r.body.includes(read.contains)) });
    });
  }

  sleep(1);
}

// The session cookies of a sign-in reply as a `name=value; name=value` string, or '' when the access cookie is missing.
// Login sets host-only cookies named after NODE_ENV (MAIR-1287): `__Host-accessToken` / `__Secure-refreshToken` in the
// production image the gate runs, `accessToken` / `refreshToken` otherwise. The first name present of each pair wins.
const SESSION_COOKIES = [
  ['__Host-accessToken', 'accessToken'],
  ['__Secure-refreshToken', 'refreshToken'],
];
function sessionCookies(response) {
  const pairs = [];
  for (const names of SESSION_COOKIES) {
    for (const name of names) {
      const cookie = response.cookies[name] && response.cookies[name][0];
      if (cookie && cookie.value) {
        pairs.push(`${name}=${cookie.value}`);
        break;
      }
    }
  }
  // The access cookie comes first: without it there is no session, whatever else was set.
  return pairs.length && /^(__Host-)?accessToken=/.test(pairs[0]) ? pairs.join('; ') : '';
}

export function writes() {
  // Each iteration is a fresh browser: no cookie survives from the previous sign-in.
  http.cookieJar().clear(BASE_URL);

  group('sign-in', () => {
    const login = http.post(
      `${BASE_URL}/api/auth/login`,
      JSON.stringify({ email: USER_EMAIL, password: USER_PASSWORD }),
      { headers: { ...BROWSER_HEADERS, 'Content-Type': 'application/json' }, redirects: 0, tags: { endpoint: 'login' } },
    );
    const session = sessionCookies(login);
    check(login, {
      'POST /api/auth/login 200': (r) => r.status === 200,
      'POST /api/auth/login opens a session': (r) => Boolean(session) && !r.json('requiresPasswordChange'),
    });
  });

  sleep(1);
}
