'use strict';

// MAIR-1406: the ZAP and k6 passes run one module at a time (one matrix job per module in the staging promotion of
// mairie360/CICD). These tests pin the module list (scripts/test-modules.sh), the TEST_MODULES selection of
// security_test.sh / performance_test.sh, and that the union of the modules covers what the single pass of before
// covered: every page and route of the app for ZAP, the same requests, checks and thresholds for k6. No docker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { loadModules, listModules, selectModules, main } = require('../scripts/test-modules.cjs');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const MODULES_FILE = path.join(root, 'test-modules.json');
const modules = loadModules();
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ORIGIN = 'http://login-front:5000';

function bash(script, env = {}) {
  const childEnv = { ...process.env, ...env };
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete childEnv[key];
  return spawnSync('bash', ['-c', script], { cwd: root, encoding: 'utf8', env: childEnv, timeout: 20000 });
}

function gitStatus() {
  return spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' }).stdout;
}

function ownersOf(urlPath) {
  return Object.entries(modules).filter(([, spec]) => spec.owns.some((pattern) => new RegExp(pattern).test(urlPath))).map(([name]) => name);
}

// ---------------------------------------------------------------------------
// scripts/test-modules.sh
// ---------------------------------------------------------------------------

test('MAIR-1406 test-modules.sh prints the module names of each kind, one per line, nothing else', () => {
  const script = path.join(root, 'scripts/test-modules.sh');
  assert.ok(fs.statSync(script).mode & 0o111, 'scripts/test-modules.sh must be executable');
  const before = gitStatus();
  for (const kind of ['zap', 'k6']) {
    const run = spawnSync('bash', ['scripts/test-modules.sh', kind], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.match(run.stdout, /\n$/);
    const names = run.stdout.trimEnd().split('\n');
    for (const name of names) {
      assert.match(name, NAME);
      assert.notEqual(name, 'all');
    }
    assert.equal(new Set(names).size, names.length, 'no duplicate module');
    // The list CICD gets is the list the scripts loop over.
    assert.deepEqual(names, listModules(kind));
    assert.deepEqual(names, selectModules(kind, undefined));
  }
  assert.deepEqual(listModules('zap'), ['sign-in', 'recovery', 'legal']);
  assert.deepEqual(listModules('k6'), ['sign-in', 'recovery']);
  assert.equal(gitStatus(), before, 'test-modules.sh leaves no file in the tree');
});

test('MAIR-1406 test-modules.sh refuses a missing or unknown kind without printing a module', () => {
  for (const args of [[], ['zip'], ['zap', 'k6']]) {
    const run = spawnSync('bash', ['scripts/test-modules.sh', ...args], { cwd: root, encoding: 'utf8' });
    assert.notEqual(run.status, 0, args.join(' '));
    assert.equal(run.stdout, '');
    assert.notEqual(run.stderr, '');
  }
});

test('MAIR-1406 test-modules.json names every module in the [a-z0-9-]+ form, never `all`', () => {
  const raw = JSON.parse(fs.readFileSync(MODULES_FILE, 'utf8'));
  for (const [name, spec] of Object.entries(raw.modules)) {
    assert.match(name, NAME);
    assert.notEqual(name, 'all');
    assert.ok(Array.isArray(spec.owns) && spec.owns.length, `${name} owns paths`);
    for (const pattern of spec.owns) assert.match(pattern, /^\^\//, `${name}: ${pattern} is anchored on the path`);
  }
});

// ---------------------------------------------------------------------------
// TEST_MODULES selection
// ---------------------------------------------------------------------------

test('MAIR-1406 TEST_MODULES unset, empty or `all` selects every module, in file order', () => {
  for (const value of [undefined, '', '  ', 'all', 'recovery all']) {
    assert.deepEqual(selectModules('zap', value), ['sign-in', 'recovery', 'legal'], String(value));
    assert.deepEqual(selectModules('k6', value), ['sign-in', 'recovery'], String(value));
  }
});

test('MAIR-1406 TEST_MODULES=<one module> selects exactly that module', () => {
  for (const kind of ['zap', 'k6']) {
    for (const name of listModules(kind)) assert.deepEqual(selectModules(kind, name), [name]);
  }
  assert.deepEqual(selectModules('zap', 'legal,recovery'), ['recovery', 'legal']);
  assert.deepEqual(selectModules('zap', ' legal  sign-in '), ['sign-in', 'legal']);
  assert.deepEqual(selectModules('zap', 'legal, sign-in'), ['sign-in', 'legal']);
  // A module of the file without a k6 pass selects nothing for k6 (nothing to test), it is not a typo.
  assert.deepEqual(selectModules('k6', 'legal'), []);
});

test('MAIR-1406 TEST_MODULES with an unknown module fails instead of passing green', () => {
  assert.throws(() => selectModules('zap', 'sign-in,signin'), /unknown module\(s\): signin/);
  // Next to `all` too: a typo never widens the run to every module.
  assert.throws(() => selectModules('zap', 'all,signin'), /unknown module\(s\): signin/);
  assert.deepEqual(selectModules('zap', 'all,recovery'), ['sign-in', 'recovery', 'legal']);
  const out = [];
  const err = [];
  const code = main(['select', 'zap'], { TEST_MODULES: 'second-factor' }, { write: (text) => out.push(text) }, { write: (text) => err.push(text) });
  assert.equal(code, 2);
  assert.deepEqual(out, []);
  assert.match(err.join(''), /second-factor/);
});

test('MAIR-1406 the pass loop of the scripts runs exactly the selected modules and names the failed ones', () => {
  const loop = (kind, env) => bash(
    `source scripts/module-passes.sh; fake_pass() { echo "PASS $1 \${ZAP_MODULE:-}"; [ "$1" != recovery ]; }; run_module_passes ${kind} fake_pass`,
    env,
  );
  const passes = (run) => run.stdout.split('\n').filter((line) => line.startsWith('PASS ')).map((line) => line.split(' ')[1]);

  const one = loop('zap', { TEST_MODULES: 'legal' });
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.deepEqual(passes(one), ['legal']);
  assert.match(one.stdout, /==> \[legal\] zap pass/);

  const all = loop('zap', { TEST_MODULES: undefined });
  assert.deepEqual(passes(all), ['sign-in', 'recovery', 'legal']);
  assert.notEqual(all.status, 0, 'the failed recovery pass fails the run');
  assert.match(all.stdout, /Failed zap module\(s\): recovery/);

  const k6 = loop('k6', { TEST_MODULES: 'all' });
  assert.deepEqual(passes(k6), ['sign-in', 'recovery']);

  const none = loop('k6', { TEST_MODULES: 'legal' });
  assert.equal(none.status, 0);
  assert.deepEqual(passes(none), []);
  assert.match(none.stdout, /nothing to test/);

  const typo = loop('zap', { TEST_MODULES: 'legall' });
  assert.notEqual(typo.status, 0);
  assert.deepEqual(passes(typo), []);
  assert.match(typo.stderr, /legall/);
});

test('MAIR-1406 a pass that cannot remove its stack fails, and no other module starts on it', () => {
  const run = bash(
    `source scripts/module-passes.sh; fake_pass() { echo "PASS $1"; [ "$1" != sign-in ] || module_stack_left; return 0; }; run_module_passes zap fake_pass`,
    { TEST_MODULES: undefined },
  );
  const passes = run.stdout.split('\n').filter((line) => line.startsWith('PASS ')).map((line) => line.split(' ')[1]);
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(passes, ['sign-in']);
  assert.match(run.stdout, /==> \[sign-in\] exit code: 1/);
  assert.match(run.stdout, /Not run, a stack was left behind: recovery legal/);
  assert.match(run.stdout, /Failed zap module\(s\): sign-in/);

  // A TMPDIR that does not exist runs no pass at all, instead of losing the marker after a failed teardown.
  const missing = bash(
    `source scripts/module-passes.sh; fake_pass() { echo "PASS $1"; }; run_module_passes zap fake_pass`,
    { TEST_MODULES: undefined, TMPDIR: '/nonexistent/module-passes-tmp' },
  );
  assert.notEqual(missing.status, 0, missing.stdout + missing.stderr);
  assert.doesNotMatch(missing.stdout, /^PASS /m);
  assert.match(missing.stdout, /Cannot create a temporary directory/);
});

test('MAIR-1406 security_test.sh and performance_test.sh run their module passes through the shared loop', () => {
  for (const [script, kind, variable, compose, service] of [
    ['security_test.sh', 'zap', 'ZAP_MODULE', 'docker-compose-security.yml', 'security-scan'],
    ['performance_test.sh', 'k6', 'K6_MODULE', 'docker-compose-performance.yml', 'k6-perf-test'],
  ]) {
    const source = read(script);
    assert.match(source, /^source \.\/scripts\/module-passes\.sh \|\| exit 1$/m, script);
    assert.match(source, new RegExp(`^run_module_passes ${kind} ${kind}_pass$`, 'm'), script);
    assert.match(source, new RegExp(`^  export ${variable}="\\$module"$`, 'm'), script);
    // Each pass is self-contained: its own key pair, its own stack, torn down with its volumes.
    const pass = source.split(`${kind}_pass() {`)[1].split('\n}\n')[0];
    assert.match(pass, /source \.\/stack_secrets\.sh \|\| return 1/);
    assert.match(pass, /if ! docker compose -f "\$COMPOSE_FILE" down -v; then\s+module_stack_left\s+exit_code=1/);
    const stack = read(compose);
    assert.match(stack, /- \.\/test-modules\.json:\/(zap\/wrk\/)?test-modules\.json:ro/, compose);
    assert.match(stack.split(`  ${service}:\n`)[1], new RegExp(`${variable}: \\$\\{${variable}:-\\}`), compose);
  }
  const security = read('docker-compose-security.yml');
  assert.match(security, /- \.\/\.zap\/module-hooks\.py:\/zap\/wrk\/module-hooks\.py:ro/);
  assert.match(security, /- --hook=\/zap\/wrk\/module-hooks\.py/);
  assert.ok(read('.dockerignore').split(/\r?\n/).includes('test-modules.json'));
});

// ---------------------------------------------------------------------------
// ZAP: the union of the modules covers every page and route of the app
// ---------------------------------------------------------------------------

function appUrlPaths() {
  const appDir = path.join(root, 'src/app');
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'page.tsx' || entry.name === 'route.ts') {
        const route = path.relative(appDir, dir).split(path.sep).filter(Boolean);
        if (route.some((segment) => segment.startsWith('['))) continue; // the catch-all relay, see the probes
        found.push(`/${route.join('/')}`);
      }
    }
  };
  walk(appDir);
  // The relay only serves the probes (src/lib/relayed-paths.ts); any other path is its 404, owned by no module.
  const relayed = read('src/lib/relayed-paths.ts').match(/RELAYED_EXACT = \[([^\]]*)\]/)[1].match(/'[^']+'/g).map((item) => item.slice(1, -1));
  assert.deepEqual(relayed, ['/health', '/ready']);
  return [...found, ...relayed].sort();
}

test('MAIR-1406 every page and route of the app belongs to exactly one ZAP module', () => {
  const urlPaths = appUrlPaths();
  assert.ok(urlPaths.length >= 20, urlPaths.join(' '));
  const byModule = {};
  for (const urlPath of urlPaths) {
    const owners = ownersOf(urlPath);
    assert.equal(owners.length, 1, `${urlPath} is owned by ${owners.join(', ') || 'no module'}`);
    assert.ok(modules[owners[0]].zap, `${urlPath} belongs to a module with a ZAP pass`);
    (byModule[owners[0]] ||= []).push(urlPath);
  }
  assert.deepEqual(byModule.legal, ['/accessibilite', '/confidentialite', '/mentions-legales']);
  assert.deepEqual(byModule.recovery, ['/api/auth/confirm-email', '/api/auth/forgot-password', '/api/auth/reset-password', '/confirm-email', '/forgot-password', '/reset-password']);
  for (const urlPath of ['/', '/api/auth/login', '/api/auth/login/2fa', '/api/auth/2fa/setup', '/api/auth/passkey/options', '/api/passkeys/name', '/api/security-alert/acknowledge', '/health']) {
    assert.ok(byModule['sign-in'].includes(urlPath), urlPath);
  }
  // Query strings stay with their page; shared assets and relay 404s belong to no module (scanned in each).
  assert.deepEqual(ownersOf('/?redirect=https%3A%2F%2Fx'), ['sign-in']);
  assert.deepEqual(ownersOf('/forgot-password?email=a%40b.fr'), ['recovery']);
  assert.deepEqual(ownersOf('/_next/static/chunks/app.js'), []);
  assert.deepEqual(ownersOf('/favicon.ico'), []);
  assert.deepEqual(ownersOf('/api/v1/auth/login'), []);
});

test('MAIR-1406 the ZAP modules start from and seed their own pages, and seed what the single pass seeded', () => {
  const seeds = [];
  for (const name of listModules('zap')) {
    const { entry, seeds: own = [] } = modules[name].zap;
    for (const url of [entry, ...own]) assert.deepEqual(ownersOf(url), [name], `${name}: ${url}`);
    seeds.push(...own);
  }
  // Before MAIR-1406: spider from `/` (the sign-in entry) + the recovery-hooks.py seeds.
  assert.equal(modules['sign-in'].zap.entry, '/');
  for (const seed of ['/forgot-password', '/reset-password?token=invalid-scan-token', '/confirm-email?token=invalid-scan-token']) assert.ok(seeds.includes(seed), seed);
});

function runZapHooks(zapModule, { urls = [], alerts = {} } = {}) {
  const run = spawnSync('python3', [
    '-I', '-B', path.join(root, 'tests/support/zap-module-hooks-driver.py'), path.join(root, '.zap/module-hooks.py'), MODULES_FILE,
    `${ORIGIN}/`, JSON.stringify(urls), JSON.stringify(alerts),
  ], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, ...(zapModule === undefined ? {} : { ZAP_MODULE: zapModule }) }, timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trimEnd().split('\n');
  return { log: lines.slice(0, -1).join('\n'), ...JSON.parse(lines.at(-1)) };
}

const callsTo = (result, name) => result.calls.filter(([call]) => call === name).map(([, args]) => args[0]);

test('MAIR-1406 without ZAP_MODULE the hook is the single pass of before: root target, every seed, nothing excluded', () => {
  for (const value of [undefined, '', 'all']) {
    const result = runZapHooks(value);
    assert.deepEqual(callsTo(result, 'core.access_url'), [`${ORIGIN}/forgot-password`, `${ORIGIN}/reset-password?token=invalid-scan-token`, `${ORIGIN}/confirm-email?token=invalid-scan-token`, `${ORIGIN}/mentions-legales`, `${ORIGIN}/confidentialite`, `${ORIGIN}/accessibilite`]);
    assert.deepEqual(callsTo(result, 'spider.exclude_from_scan'), []);
    assert.deepEqual(callsTo(result, 'core.exclude_from_proxy'), []);
    assert.equal(result.access_target, null);
    assert.equal(result.spider, null);
    assert.equal(result.ajax_spider, null);
    assert.equal(result.pre_exit, 0);
  }
});

test('MAIR-1406 ZAP_MODULE=<module> spiders from its entry, seeds its pages and excludes the other modules', () => {
  for (const name of listModules('zap')) {
    const { entry, seeds = [] } = modules[name].zap;
    const ownUrls = [entry, ...seeds.filter((seed) => seed !== entry)].map((url) => new URL(url, `${ORIGIN}/`).href);
    const result = runZapHooks(name, { urls: ownUrls });
    assert.match(result.log, new RegExp(`ZAP module: ${name}`));
    assert.deepEqual(callsTo(result, 'core.access_url'), ownUrls);
    assert.deepEqual(result.access_target, [ownUrls[0]]);
    assert.deepEqual(result.spider, [ownUrls[0]]);
    assert.deepEqual(result.ajax_spider, [ownUrls[0], 3]);
    const excluded = callsTo(result, 'spider.exclude_from_scan');
    assert.deepEqual(callsTo(result, 'core.exclude_from_proxy'), excluded);
    // Java regexes, same syntax as JavaScript for these patterns.
    const isExcluded = (urlPath) => excluded.some((regex) => new RegExp(regex).test(`${ORIGIN}${urlPath}`));
    for (const urlPath of appUrlPaths()) assert.equal(isExcluded(urlPath), ownersOf(urlPath)[0] !== name, `${name}: ${urlPath}`);
    for (const shared of ['/_next/static/chunks/app.js', '/favicon.ico', '/robots.txt']) assert.equal(isExcluded(shared), false, shared);
    assert.equal(result.pre_exit, 0);
  }
});

test('MAIR-1406 a ZAP module drops the alerts of the other modules and keeps its own and the shared ones', () => {
  const alerts = {
    10038: [{ url: `${ORIGIN}/mentions-legales` }, { url: `${ORIGIN}/forgot-password` }],
    10020: [{ url: `${ORIGIN}/` }],
    10021: [{ url: `${ORIGIN}/_next/static/chunks/app.js` }],
  };
  const urls = [`${ORIGIN}/mentions-legales`, `${ORIGIN}/confidentialite`];
  assert.deepEqual(runZapHooks('legal', { urls, alerts }).alerts, {
    10038: [{ url: `${ORIGIN}/mentions-legales` }],
    10021: [{ url: `${ORIGIN}/_next/static/chunks/app.js` }],
  });
  assert.deepEqual(runZapHooks(undefined, { alerts }).alerts, alerts);
});

test('MAIR-1406 a ZAP module that never reached its own pages fails, naming the module', () => {
  const result = runZapHooks('recovery', { urls: [`${ORIGIN}/forgot-password`, `${ORIGIN}/_next/static/chunks/app.js`] });
  assert.equal(result.pre_exit, 1);
  assert.match(result.log, /FAIL: ZAP module recovery never reached its own pages: http:\/\/login-front:5000\/reset-password\?token=invalid-scan-token/);
  // Query strings are not required in ZAP's URL list.
  assert.equal(runZapHooks('recovery', { urls: [`${ORIGIN}/forgot-password`, `${ORIGIN}/reset-password`, `${ORIGIN}/confirm-email`] }).pre_exit, 0);
  const unknown = spawnSync('python3', ['-I', '-B', path.join(root, 'tests/support/zap-module-hooks-driver.py'), path.join(root, '.zap/module-hooks.py'), MODULES_FILE, `${ORIGIN}/`, '[]', '{}'], {
    cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, ZAP_MODULE: 'second-factor' },
  });
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /second-factor/);
});

// ---------------------------------------------------------------------------
// k6: load-test.js, evaluated with stub k6 modules
// ---------------------------------------------------------------------------

function loadK6(k6Module) {
  const source = read('load-test.js')
    .replace("import http from 'k6/http';", 'const http = __k6.http;')
    .replace("import { check, sleep, group } from 'k6';", 'const { check, sleep, group } = __k6;')
    .replace(/^export (const|function) /gm, '$1 ');
  assert.doesNotMatch(source, /^\s*(import|export) /m, 'load-test.js keeps the shape this harness rewrites');
  const requests = [];
  const checks = [];
  const k6 = {
    http: {
      get: (url, params) => { requests.push({ method: 'GET', url, endpoint: params.tags.endpoint }); return { status: 200, body: 'Email professionnel Demander un nouveau lien Lien incomplet.', cookies: {} }; },
      post: (url, body, params) => { requests.push({ method: 'POST', url, endpoint: params.tags.endpoint }); return { status: 200, cookies: { accessToken: [{ value: 'a' }] }, json: () => false }; },
      cookieJar: () => ({ clear() {} }),
    },
    check: (response, named) => { for (const [name, fn] of Object.entries(named)) checks.push([name, fn(response)]); return true; },
    sleep() {},
    group: (name, fn) => fn(),
  };
  const context = vm.createContext({
    __k6: k6,
    __ENV: { BASE_URL: ORIGIN, ACCESS_TOKEN: 'token', ...(k6Module === undefined ? {} : { K6_MODULE: k6Module }) },
    open: (file) => { assert.equal(file, '/test-modules.json'); return fs.readFileSync(MODULES_FILE, 'utf8'); },
    console: { log() {} },
  });
  vm.runInContext(`${source}\n;globalThis.__script = { options, setup, reads, writes };`, context);
  const script = context.__script;
  const run = () => {
    if (script.options.scenarios.reads) script.reads(script.setup());
    if (script.options.scenarios.writes) script.writes();
    return { requests, checks };
  };
  return { options: JSON.parse(JSON.stringify(script.options)), run };
}

// What load-test.js ran before MAIR-1406, in one pass, plus the pages added since (/confirm-email, MAIR-1512).
const SINGLE_PASS = {
  scenarios: {
    reads: { executor: 'ramping-vus', startVUs: 0, stages: [{ duration: '30s', target: 20 }, { duration: '1m', target: 20 }, { duration: '10s', target: 0 }], exec: 'reads', gracefulRampDown: '5s' },
    writes: { executor: 'constant-vus', vus: 3, duration: '1m40s', exec: 'writes' },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    'http_req_duration{endpoint:page}': ['p(95)<800'],
    'http_req_duration{endpoint:health}': ['p(95)<150'],
    'http_req_duration{endpoint:ready}': ['p(95)<500'],
    'http_req_duration{endpoint:login}': ['p(95)<1500'],
  },
  requests: [
    'GET /|page', 'GET /forgot-password|page', 'GET /reset-password?token=invalid-load-test-token|page', 'GET /confirm-email?token=invalid-load-test-token|page',
    'GET /health|health', 'GET /ready|ready', 'POST /api/auth/login|login',
  ],
  checks: ['page / 200', 'page /forgot-password 200', 'page /reset-password 200', 'page /confirm-email 200', 'health 200', '/ready 200', 'POST /api/auth/login 200', 'POST /api/auth/login opens a session'],
};

const requestKeys = (requests) => requests.map(({ method, url, endpoint }) => `${method} ${url.slice(ORIGIN.length)}|${endpoint}`);

test('MAIR-1406 without K6_MODULE load-test.js is the single pass of before', () => {
  for (const value of [undefined, '', 'all']) {
    const script = loadK6(value);
    assert.deepEqual(script.options, { scenarios: SINGLE_PASS.scenarios, thresholds: SINGLE_PASS.thresholds });
    const { requests, checks } = script.run();
    assert.deepEqual(requestKeys(requests).sort(), [...SINGLE_PASS.requests].sort());
    assert.deepEqual(checks.map(([name]) => name).sort(), [...SINGLE_PASS.checks].sort());
    assert.ok(checks.every(([, ok]) => ok));
  }
});

test('MAIR-1406 K6_MODULE=<module> runs only its requests, scenarios and thresholds, and the modules add up to the single pass', () => {
  const union = { requests: [], checks: [], thresholds: {} };
  for (const name of listModules('k6')) {
    const script = loadK6(name);
    const { requests, checks } = script.run();
    assert.ok(requests.length, name);
    for (const { url } of requests) assert.deepEqual(ownersOf(url.slice(ORIGIN.length)), [name], `${name}: ${url}`);
    const endpoints = new Set(requests.map(({ endpoint }) => endpoint));
    const durationThresholds = Object.keys(script.options.thresholds).filter((key) => key.startsWith('http_req_duration'));
    assert.deepEqual(durationThresholds.sort(), [...endpoints].map((endpoint) => `http_req_duration{endpoint:${endpoint}}`).sort(), name);
    assert.deepEqual(script.options.thresholds.checks, ['rate>0.99']);
    for (const [key, scenario] of Object.entries(script.options.scenarios)) assert.deepEqual(scenario, SINGLE_PASS.scenarios[key]);
    union.requests.push(...requestKeys(requests));
    union.checks.push(...checks.map(([checkName]) => checkName));
    Object.assign(union.thresholds, script.options.thresholds);
  }
  assert.deepEqual(union.requests.sort(), [...SINGLE_PASS.requests].sort());
  assert.deepEqual(union.checks.sort(), [...SINGLE_PASS.checks].sort());
  assert.deepEqual(union.thresholds, SINGLE_PASS.thresholds);
  assert.deepEqual(Object.keys(loadK6('recovery').options.scenarios), ['reads']);
  assert.deepEqual(Object.keys(loadK6('sign-in').options.scenarios), ['reads', 'writes']);
});

test('MAIR-1406 an unknown K6_MODULE aborts load-test.js before any request', () => {
  assert.throws(() => loadK6('legal'), /K6_MODULE=legal is not a k6 module/);
  assert.throws(() => loadK6('second-factor'), /K6_MODULE=second-factor/);
});

test('MAIR-1406 driving the ZAP hook leaves no bytecode in the tree', () => {
  runZapHooks('legal', { urls: [`${ORIGIN}/mentions-legales`, `${ORIGIN}/confidentialite`] });
  assert.equal(fs.existsSync(path.join(root, '.zap/__pycache__')), false);
  assert.equal(fs.existsSync(path.join(root, 'tests/support/__pycache__')), false);
});
