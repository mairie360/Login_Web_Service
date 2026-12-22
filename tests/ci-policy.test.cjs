const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const root = join(__dirname, '..');
const read = (path) => readFileSync(join(root, path), 'utf8');

test('third-party workflow actions use immutable commits', () => {
  const workflows = ['contracts.yml'];
  const actions = workflows.flatMap((file) => [...read(`.github/workflows/${file}`)
    .matchAll(/uses:\s*([^\s@]+)@([^\s#]+)/g)]);
  assert.deepEqual(actions.map((match) => match[1]).sort(), [
    'actions/checkout',
    'actions/setup-node'
  ]);
  for (const [, name, ref] of actions) {
    assert.match(ref, /^[a-f0-9]{40}$/, `${name} must use a full commit SHA`);
  }
});

test('the reusable frontend workflow receives only its declared named secrets', () => {
  const workflow = read('.github/workflows/cicd.yml');
  assert.doesNotMatch(workflow, /secrets:\s*inherit/);
  const mappings = [...workflow.matchAll(/^ {6}([A-Z0-9_]+):[ \t]*\$\{\{[ \t]*secrets\.([A-Z0-9_]+)[ \t]*\}\}[ \t]*$/gm)];
  assert.deepEqual(mappings.map(([, name, source]) => [name, source]), [
    ['CODECOV_TOKEN', 'CODECOV_TOKEN'],
    ['N8N_WEBHOOK_SECRET', 'N8N_WEBHOOK_SECRET'],
    // MAIR-1374: the AI part of the dev RGAA check.
    ['ANTHROPIC_REVIEW_API_KEY', 'ANTHROPIC_REVIEW_API_KEY'],
    ['ANTHROPIC_WORKSPACE_ID', 'ANTHROPIC_WORKSPACE_ID'],
  ]);
  assert.doesNotMatch(workflow, /semgrep_fail_on_findings:\s*false|semgrep_config:|continue-on-error:/);
});

test('the legacy required security name runs real immutable blocking scanners', () => {
  const workflow = read('.github/workflows/cicd.yml');
  const job = workflow.split('  required_security_scan:\n')[1]?.split('\n  CICD:')[0];
  assert.ok(job, 'the legacy required check needs its own executable scan job');
  assert.match(job, /name: CICD \/ Code Security Audit \(Semgrep\)/);
  assert.match(job, /permissions:\s*\n      contents: read\s*\n    steps:/);
  assert.match(job, /timeout-minutes: 20/);
  assert.doesNotMatch(job, /continue-on-error:|\bif:|\bsecrets:|\btoken:|security-events:|packages:|id-token:|\brun:|\bexclude:|\bpaths:/);
  const actions = [...job.matchAll(/uses: ([^\s@]+)@([^\s#]+)/g)];
  assert.equal(actions.length, 2);
  for (const [, name, sha] of actions) {
    assert.equal(name, 'actions/checkout');
    assert.equal(sha, '3d3c42e5aac5ba805825da76410c181273ba90b1');
  }
  assert.match(job, /fetch-depth: 0/);
  assert.equal([...job.matchAll(/persist-credentials: false/g)].length, 2);
  assert.match(job, /repository: mairie360\/CICD\s*\n          ref: ccf7d3acc8c6fb9d5f57b95347e6aceb94df6f69 # v5\.5\.0/);
  assert.match(job, /uses: \.\/cicd-repo\/actions\/security\/semgrep-pypi/);
  assert.match(job, /config: p\/typescript p\/react p\/owasp-top-ten p\/secrets p\/dockerfile p\/github-actions/);
  assert.match(job, /artifact_name: semgrep-required-check-sarif/);
  assert.match(job, /uses: \.\/cicd-repo\/actions\/security\/gitleaks-binary/);
  assert.equal([...job.matchAll(/fail_on_findings: "true"/g)].length, 2);
});

test('npm resolution keeps the seven-day window except for the internal packages', () => {
  const config = read('.npmrc');
  assert.match(config, /^min-release-age\s*=\s*7\s*$/m);
  const exclusions = [...config.matchAll(/^\s*min-release-age-exclude(\[\])?\s*=\s*(.+?)\s*$/gm)];
  assert.deepEqual(exclusions.map(([, list, name]) => [list, name]), [
    ['[]', '@mairie360/lib-components'],
    ['[]', '@mairie360/auth-api-openapi'],
  ]);
  // Only packages of the organisation, each named: no wildcard, no third-party exception.
  assert.ok(exclusions.every(([, , name]) => /^@mairie360\/[a-z0-9-]+$/.test(name)));
  assert.doesNotMatch(config, /^\s*before\b/m);
  assert.match(config, /^@mairie360:registry=https:\/\/npm\.pkg\.github\.com\s*$/m);
});

test('CI uses Node 24 and the toolchain supports npm release-age policy', () => {
  assert.match(read('.github/workflows/cicd.yml'), /node_version:\s*"24\.22\.1"/);
  assert.match(read('.github/workflows/contracts.yml'), /node-version:\s*'24\.22\.1'/);
  const version = execFileSync('npm', ['--version'], { cwd: root, encoding: 'utf8' }).trim();
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  assert.ok(match, 'npm must report a stable version');
  assert.ok(Number(match[1]) > 11 || (Number(match[1]) === 11 && Number(match[2]) >= 10),
    'npm >=11.10 is required for min-release-age; use the documented Node 24 toolchain');
});

test('Docker dependency installation requires ephemeral secret and policy mounts', () => {
  const dockerfile = read('Dockerfile');
  assert.match(dockerfile, /^# syntax=docker\/dockerfile:1@sha256:[a-f0-9]{64}$/m); // frontend pinned by digest
  assert.doesNotMatch(dockerfile, /^(?:ARG|ENV)\s+NODE_AUTH_TOKEN\b/m);
  assert.doesNotMatch(dockerfile, /echo.*(?:_authToken|NODE_AUTH_TOKEN)|npm config set.*(?:token|auth)/i);
  assert.match(dockerfile, /RUN --mount=type=secret,id=node_auth_token,env=NODE_AUTH_TOKEN,required=true \\\n\s+--mount=type=bind,source=\.npmrc,target=\/app\/\.npmrc \\\n\s+npm ci\s*\n/);
  assert.equal([...dockerfile.matchAll(/\bnpm ci\b/g)].length, 1);
  assert.match(read('.npmrc'), /^\/\/npm\.pkg\.github\.com\/:_authToken=\$\{NODE_AUTH_TOKEN\}$/m);
  assert.doesNotMatch(read('.npmrc'), /_authToken=(?!\$\{NODE_AUTH_TOKEN\})\S+/);
  const runner = dockerfile.split('FROM runtime-base AS runner\n')[1];
  assert.ok(runner);
  assert.doesNotMatch(runner, /\.npmrc|NODE_AUTH_TOKEN|\/run\/secrets|COPY \. \./);
  assert.match(runner, /^USER nextjs$/m);
  assert.match(runner, /^CMD \["node", "server\.js"\]$/m);
});

test('Docker and all frontend workflows use the same exact pinned Node LTS release', () => {
  const dockerfile = read('Dockerfile');
  const nodeVersion = dockerfile.match(/^ARG NODE_VERSION=(\d+\.\d+\.\d+)$/m)?.[1];
  assert.equal(nodeVersion, '24.22.1');
  const bases = [...dockerfile.matchAll(/^FROM node:\$\{NODE_VERSION\}-bookworm-slim@sha256:([a-f0-9]{64}) AS ([\w-]+)$/gm)];
  // Both stages build on one Node image, pinned by digest (Renovate moves the digest of both).
  const digest = bases[0]?.[1];
  assert.deepEqual(bases.map(([, base, stage]) => [base, stage]), [
    [digest, 'dependencies'],
    [digest, 'runtime-base'],
  ]);
  assert.match(dockerfile, /^FROM dependencies AS builder$/m);
  assert.match(dockerfile, /^FROM runtime-base AS runner$/m);
  assert.equal(read('.github/workflows/cicd.yml').match(/node_version:\s*"([^"]+)"/)?.[1], nodeVersion);
  assert.equal(read('.github/workflows/contracts.yml').match(/node-version:\s*'([^']+)'/)?.[1], nodeVersion);
});

test('Docker excludes local environments and CI artifacts but keeps tracked npm policy', () => {
  const ignored = read('.dockerignore').split(/\r?\n/).map(line => line.trim());
  for (const pattern of ['node_modules', '.next', '.git', '.env*', '.npmrc.*', 'cicd-repo', 'rgaa-report', '.rgaa-ai-cache', 'rgaa.yaml', 'accessibility_test.sh', 'init-accessibility.sql', 'coverage', 'test-results', 'playwright-report']) {
    assert.ok(ignored.includes(pattern), `${pattern} must be excluded from the build context`);
  }
  assert.ok(!ignored.includes('.npmrc') && !ignored.includes('.npmrc*'));
});

test('isolated stacks pass only a build secret to the frontend', () => {
  for (const file of ['docker-compose-security.yml', 'docker-compose-performance.yml']) {
    const compose = read(file);
    assert.match(compose, /^secrets:\n  node_auth_token:\n    environment: NODE_AUTH_TOKEN\n/m);
    const frontend = compose.split('  login-front:\n')[1]?.split('\n  security-scan:')[0]?.split('\n  k6-perf-test:')[0];
    assert.ok(frontend);
    assert.match(frontend, /build:\n      context: \.\n      dockerfile: Dockerfile\n      secrets:\n        - node_auth_token\n/);
    assert.doesNotMatch(compose, /NODE_AUTH_TOKEN:\s*\$\{|\bbuild-arg\b/);
    assert.doesNotMatch(frontend, /args:|environment:[\s\S]*NODE_AUTH_TOKEN|\/run\/secrets/);
  }
});

test('the runtime removes only unused global package managers without weakening scans', () => {
  const dockerfile = read('Dockerfile');
  const runtime = dockerfile.split(' AS runtime-base\n')[1]?.split('\nFROM runtime-base AS runner')[0];
  assert.ok(runtime);
  assert.match(runtime, /rm -rf \/usr\/local\/lib\/node_modules\/npm \/usr\/local\/lib\/node_modules\/corepack \/opt\/yarn-v1\.22\.22/);
  assert.match(runtime, /rm -f \/usr\/local\/bin\/npm \/usr\/local\/bin\/npx \/usr\/local\/bin\/corepack \/usr\/local\/bin\/yarn \/usr\/local\/bin\/yarnpkg/);
  assert.doesNotMatch(runtime, /rm[^\n]*\/app|rm[^\n]*\/usr\/local\/bin\/node\b/);
  assert.doesNotMatch(dockerfile.split('FROM runtime-base AS runner\n')[1], /npm|npx|yarn|corepack/);
  assert.doesNotMatch(read('.github/workflows/cicd.yml'), /image_scan_fail_on_findings:|scan_fail_on_findings:|continue-on-error:/);
});

test('MAIR-316: the RGAA stack runs the image under test and the script builds it with a secret only', () => {
  const compose = read('docker-compose-accessibility.yml');
  const frontend = compose.split('  login-front:\n')[1]?.split('\n  a11y:')[0];
  assert.ok(frontend, 'docker-compose-accessibility.yml must keep the frontend service');
  // promote-prod.yml exports IMAGE_REF=<image>@<staging digest>: the stack never rebuilds it.
  assert.match(frontend, /image: \$\{IMAGE_REF:\?/);
  assert.doesNotMatch(frontend, /build:|args:|NODE_AUTH_TOKEN|\/run\/secrets/);
  const code = compose.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /NODE_AUTH_TOKEN|\bbuild-arg\b/);
  for (const file of ['docker-compose-security.yml', 'docker-compose-performance.yml']) {
    assert.doesNotMatch(read(file), /IMAGE_REF/, file);
  }
  const shell = read('accessibility_test.sh');
  assert.match(shell, /docker build -t login-front:local --secret id=node_auth_token,env=NODE_AUTH_TOKEN \./);
  assert.doesNotMatch(shell, /--build-arg|up -d --build/);
});

test('MAIR-316: accessibility_test.sh fetches the RGAA engine at a pinned commit SHA, not only a tag', () => {
  const shell = read('accessibility_test.sh');
  // `git clone --branch` refuses a SHA, and cicd.yml pins mairie360/CICD by SHA.
  assert.doesNotMatch(shell, /git clone[^\n]*--branch/);
  assert.match(shell, /git -C "\$CICD_DIR" fetch --quiet --depth 1 https:\/\/github\.com\/mairie360\/CICD "\$CICD_VERSION"/);
  assert.match(shell, /checkout --quiet FETCH_HEAD/);
});

test('MAIR-316: promote-prod passes the secrets of the RGAA AI pre-audit by name', () => {
  const workflow = read('.github/workflows/promote-prod.yml');
  assert.doesNotMatch(workflow, /secrets:\s*inherit/);
  assert.match(workflow, /^\s+stack: fronts\s*$/m);
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_REVIEW_API_KEY', 'ANTHROPIC_WORKSPACE_ID']) {
    assert.match(workflow, new RegExp(`^ {6}${name}: \\$\\{\\{ secrets\\.${name} \\}\\}\\s*$`, 'm'), name);
  }
});

test('MAIR-316: the RGAA seed users have no plaintext password and the stack loads them after init-test.sql', () => {
  const seed = read('init-accessibility.sql');
  const users = seed.split(/INSERT INTO users[^;]*VALUES/)[1]?.split('ON CONFLICT')[0];
  assert.ok(users, 'init-accessibility.sql must insert its users');
  for (const row of users.match(/\([^()]*\)/g) ?? []) {
    const password = row.split(',')[4]?.trim();
    assert.ok(password === 'NULL' || /^'\$argon2id\$/.test(password), `password must be NULL or an argon2id hash: ${row}`);
  }
  const compose = read('docker-compose-accessibility.yml');
  assert.match(compose, /- \.\/init-accessibility\.sql:\/init-accessibility\.sql:ro/);
  for (const file of ['docker-compose-security.yml', 'docker-compose-performance.yml']) {
    assert.doesNotMatch(read(file), /init-accessibility\.sql/, file);
  }
});
test('MAIR-316 / MAIR-768: a local engine copy is fetched again when the cicd_version pin changes', () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync: readAbs, existsSync, rmSync } = require('node:fs');
  const { execFileSync } = require('node:child_process');
  const { tmpdir } = require('node:os');
  const shell = read('accessibility_test.sh');
  const block = shell.slice(shell.indexOf('CICD_DIR="cicd-repo"'), shell.indexOf('A11Y_RUNNER_IMAGE="$(cat'));
  const run = (setup, githubActions = '') => {
    const dir = mkdtempSync(join(tmpdir(), 'rgaa-ref-'));
    try {
      mkdirSync(join(dir, '.github/workflows'), { recursive: true });
      writeFileSync(join(dir, '.github/workflows/cicd.yml'), '      cicd_version: "new-sha" # v9.9.9\n');
      mkdirSync(join(dir, 'bin'));
      // Fake git: records the calls; `checkout` lays out the engine like a real fetch would.
      writeFileSync(join(dir, 'bin/git'), '#!/bin/sh\necho "$*" >> "$LOG"\ncase "$*" in *checkout*) mkdir -p cicd-repo/tests/a11y && touch cicd-repo/tests/a11y/run.sh;; esac\n', { mode: 0o755 });
      setup(dir);
      let error = '';
      try {
        execFileSync('bash', ['-c', block], { cwd: dir, stdio: 'pipe', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, LOG: join(dir, 'git.log'), CICD_VERSION: '', GITHUB_ACTIONS: githubActions } });
      } catch (failure) {
        error = String(failure.stderr);
      }
      const log = existsSync(join(dir, 'git.log')) ? readAbs(join(dir, 'git.log'), 'utf8') : '';
      const ref = existsSync(join(dir, 'cicd-repo/.rgaa-ref')) ? readAbs(join(dir, 'cicd-repo/.rgaa-ref'), 'utf8').trim() : null;
      const kept = existsSync(join(dir, 'cicd-repo/tests/a11y/run.sh'));
      return { log, ref, error, kept };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const engine = (dir, ref) => {
    mkdirSync(join(dir, 'cicd-repo/tests/a11y'), { recursive: true });
    writeFileSync(join(dir, 'cicd-repo/tests/a11y/run.sh'), '');
    if (ref) writeFileSync(join(dir, 'cicd-repo/.rgaa-ref'), `${ref}\n`);
  };
  // No copy: fetched at the pin, which is recorded.
  assert.deepEqual(run(() => {}).ref, 'new-sha');
  // A copy fetched for an older pin: fetched again.
  const stale = run((dir) => engine(dir, 'old-sha'));
  assert.match(stale.log, /fetch --quiet --depth 1 https:\/\/github\.com\/mairie360\/CICD new-sha/);
  assert.equal(stale.ref, 'new-sha');
  // Same pin: reused.
  assert.equal(run((dir) => engine(dir, 'new-sha')).log, '');
  // No marker: the CI's own checkout is reused in GitHub Actions; locally the script stops and
  // keeps the copy, which may be a clone holding local work (MAIR-768).
  assert.equal(run((dir) => engine(dir, null), 'true').log, '');
  const unmarked = run((dir) => engine(dir, null));
  assert.match(unmarked.error, /may hold local work/);
  assert.equal(unmarked.log, '');
  assert.ok(unmarked.kept, 'the unmarked copy is not deleted');
});

test('MAIR-316: the RGAA runner opens the front on a trustworthy origin, so sign-in sends Sec-Fetch-Site', () => {
  // src/lib/auth-request.ts refuses a sign-in without Sec-Fetch-Site: same-origin, which Chromium
  // only sends on a trustworthy origin: http://localhost through the front's network namespace.
  const compose = read('docker-compose-accessibility.yml');
  const runner = compose.split('\n  a11y:\n')[1];
  assert.match(runner, /network_mode: "service:login-front"/);
  assert.match(compose, /LOGIN_FRONT_URL: http:\/\/localhost:5000/);
  assert.match(read('rgaa.yaml'), /^target: http:\/\/localhost:5000$/m);
});

test('MAIR-768: the RGAA stack has its own project name and bounded readiness loops', () => {
  const compose = read('docker-compose-accessibility.yml');
  // The default project name (the folder) is shared with docker-compose.yml: `down -v` would
  // delete the dev stack's postgres-data / redis-data volumes.
  assert.match(compose, /^name: login-front-a11y$/m);
  // An upstream that never starts must fail `up`, not hang it.
  assert.doesNotMatch(compose, /sh -c 'until curl/);
  for (const [, loop] of compose.matchAll(/sh -c '(i=0; until curl[\s\S]*?)'\n/g)) {
    assert.match(loop, /if \[ \$\$i -ge \d+ \]; then echo "[^"]+"; exit 1; fi;/);
  }
});

test('MAIR-768: each accessibility run starts from an empty report, before anything can fail', () => {
  const shell = read('accessibility_test.sh');
  const clear = shell.indexOf('{ rm -rf rgaa-report && mkdir -p rgaa-report .rgaa-ai-cache; } || {');
  assert.ok(clear >= 0, 'accessibility_test.sh clears rgaa-report/ and stops when it cannot');
  // A failed image build or engine fetch must not leave the previous summary.md behind.
  assert.ok(clear < shell.indexOf('docker build'), 'before the image build');
  assert.ok(clear < shell.indexOf('CICD_DIR="cicd-repo"'), 'before the engine fetch');
});

test('MAIR-768: one accessibility run at a time per checkout', () => {
  const shell = read('accessibility_test.sh');
  const lock = shell.indexOf('flock -n 9');
  assert.ok(lock >= 0, 'accessibility_test.sh takes .rgaa-run.lock');
  assert.match(shell, /exec 9>"\.rgaa-run\.lock"/);
  assert.ok(lock < shell.indexOf('rm -rf rgaa-report'), 'before emptying the report');
  for (const file of ['.gitignore', '.dockerignore']) assert.match(read(file), /^\/?\.rgaa-run\.lock$/m, file);
});

test('MAIR-768: every readiness probe of the RGAA stack is bounded in time', () => {
  const compose = read('docker-compose-accessibility.yml');
  const probes = [...compose.matchAll(/until curl ([^\n]*?) >\/dev\/null/g)].map(([, args]) => args);
  const loops = [...compose.matchAll(/sh -c 'i=0; until curl[\s\S]*?'\n/g)].map(([loop]) => loop);
  assert.ok(probes.length > 0, 'the stack waits for its upstreams');
  // Every probe sits in a counted loop, and one hung request cannot stall it.
  assert.equal(loops.length, probes.length);
  for (const loop of loops) assert.match(loop, /if \[ \$\$i -ge \d+ \]; then echo "[^"]+"; exit 1; fi;/);
  for (const args of probes) assert.match(args, /--max-time \d+/, args);
});

test('GHSA-mrwp-f3q8-3g9p: the lock resolves follow-redirects to a patched release', () => {
  // follow-redirects 1.16.0 - 1.16.1 (through axios) let custom credentials follow cross-origin
  // redirects; npm audit --omit=dev fails on it.
  const { packages } = JSON.parse(read('package-lock.json'));
  const copies = Object.entries(packages).filter(([path]) => path.endsWith('node_modules/follow-redirects'));
  assert.ok(copies.length > 0, 'follow-redirects is in the lock');
  for (const [path, { version }] of copies) {
    const [major, minor, patch] = version.split('.').map(Number);
    assert.ok(major > 1 || (major === 1 && (minor > 16 || (minor === 16 && patch >= 2))), `${path} ${version}`);
  }
});


test('MAIR-1510: the lock resolves axios, semver, vite and cross-spawn to patched releases', () => {
  // First patched release of each major line in the lock.
  const patched = {
    axios: ['1.21.0'], // GHSA-6746-99mh-37fc, production (through @mairie360/auth-api-openapi)
    semver: ['6.3.2', '7.8.6'], // GHSA-rfgr-cjwv-66j6, 7.x in production (through next > sharp)
    vite: ['8.3.7'], // GHSA-p4f5-76q4-ffq7
    'cross-spawn': ['7.1.1'], // GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f
  };
  const parse = (version) => version.split('.').map(Number);
  const isPatched = (version, floors) => {
    const [major, minor, patch] = parse(version);
    const floor = floors.map(parse).find(([line]) => line === major);
    if (!floor) return major > Math.max(...floors.map((value) => parse(value)[0]));
    return minor > floor[1] || (minor === floor[1] && patch >= floor[2]);
  };
  const { packages } = JSON.parse(read('package-lock.json'));
  const vulnerable = [];
  for (const [name, floors] of Object.entries(patched)) {
    const copies = Object.entries(packages).filter(([path]) => path.endsWith(`node_modules/${name}`));
    assert.ok(copies.length > 0, `${name} is in the lock`);
    for (const [path, { version }] of copies) if (!isPatched(version, floors)) vulnerable.push(`${path} ${version}`);
  }
  assert.deepEqual(vulnerable, []);
});
