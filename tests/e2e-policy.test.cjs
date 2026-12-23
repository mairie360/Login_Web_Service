'use strict';

// MAIR-603: the end-to-end journeys the prod promotion runs (mairie360/CICD actions/e2e/fronts,
// MAIR-602) stay runnable: specs in e2e/, a Playwright pin equal to the browser image of the
// stack, a runner script that refuses to pass without journeys, and nothing of it in the image.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const yaml = require('js-yaml');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const readJson = (file) => JSON.parse(read(file));

test('e2e/ holds at least one journey, its own Playwright pin and the config the stack drives', () => {
  const specs = fs.readdirSync(path.join(root, 'e2e')).filter((name) => name.endsWith('.spec.ts'));
  assert.ok(specs.length > 0, 'at least one e2e/*.spec.ts');

  const manifest = readJson('e2e/package.json');
  const pinned = manifest.devDependencies['@playwright/test'];
  assert.match(pinned, /^\d+\.\d+\.\d+$/, 'exact @playwright/test version');
  assert.equal(manifest.scripts.test, 'playwright test');
  assert.ok(fs.existsSync(path.join(root, 'e2e/package-lock.json')), 'e2e/package-lock.json for npm ci in the runner');

  const config = read('e2e/playwright.config.ts');
  assert.match(config, /process\.env\.E2E_BASE_URL/);
  assert.match(config, /process\.env\.E2E_REPORT_DIR/);
  assert.match(config, /\['json', \{ outputFile: `\$\{reportDir\}\/results\.json` \}\]/, 'json report read by the promotion summary');
  assert.match(config, /trace: 'retain-on-failure'/);
  assert.match(config, /video: 'retain-on-failure'/);
});

test('docker-compose-e2e.yml runs the journeys with the browser image of the pinned Playwright', () => {
  const compose = yaml.load(read('docker-compose-e2e.yml'));
  const pinned = readJson('e2e/package.json').devDependencies['@playwright/test'];
  const runner = compose.services.playwright;
  // Same version as the test runner, pinned by digest (the tag alone can move).
  const image = /^mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-noble@sha256:[a-f0-9]{64}$/.exec(runner.image);
  assert.ok(image, `the Playwright image is pinned by tag and digest: ${runner.image}`);
  assert.equal(image[1], pinned);
  // The browser reaches the front as localhost (a secure context) from the front's own network.
  assert.equal(runner.environment.E2E_BASE_URL, 'http://localhost:5000');
  assert.equal(runner.network_mode, 'service:login-front');
  assert.equal(runner.environment.E2E_REPORT_DIR, '/report');
  assert.deepEqual(runner.depends_on, { 'login-front': { condition: 'service_healthy' } });
  assert.ok(runner.volumes.includes('./e2e:/src/e2e:ro'), 'specs mounted read-only');
  assert.ok(runner.volumes.includes('./e2e-report:/report'), 'report kept on the host');
  assert.ok(!runner.build && !runner.secrets, 'the runner is a published image without secrets');
  // The front's public URL is the origin its guards accept on writes: the one the browser uses.
  assert.equal(compose.services['login-front'].environment.LOGIN_FRONT_URL, 'http://localhost:5000');
  assert.ok(compose.services['login-front'].ports.includes('127.0.0.1:${E2E_FRONT_PORT:-5000}:5000'));
  // MAIR-603 review: the session cookie must be kept by the browser of the journeys, so its
  // domain is the host of the origin that browser opens.
  const frontHost = new URL(compose.services['login-front'].environment.LOGIN_FRONT_URL).hostname;
  assert.equal(compose.services['login-front'].environment.COOKIE_DOMAIN, frontHost);
  assert.equal(new URL(runner.environment.E2E_BASE_URL).hostname, frontHost);
});

test('the seeded users cover a returning agent and a first sign-in', () => {
  const seed = read('init-test.sql');
  assert.match(seed, /VALUES \(2, 'Perf', 'Tester'/);
  assert.match(seed, /VALUES \(3, 'Membre', 'Lecteur'/);
  assert.match(seed, /SELECT 3, r\.id FROM roles r WHERE lower\(r\.name\) = 'user'/);
});

test('e2e_test.sh refuses to run without journeys instead of passing silently', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'login-e2e-'));
  try {
    const result = spawnSync('bash', [path.join(root, 'e2e_test.sh')], { cwd: empty, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /No Playwright spec found in e2e\//);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('the journeys stay out of the production image and of the Next.js type check', () => {
  const patterns = read('.dockerignore').split(/\r?\n/).map((line) => line.trim());
  for (const item of ['e2e', 'e2e-report', 'docker-compose-e2e.yml', 'e2e_test.sh']) assert.ok(patterns.includes(item), item);
  const tsconfig = readJson('tsconfig.json');
  assert.ok(tsconfig.exclude.includes('e2e'));
  const scripts = readJson('package.json').scripts;
  assert.equal(scripts.e2e, 'npm --prefix e2e test');
  assert.match(scripts['e2e:install'], /npm --prefix e2e ci/);
});

// MAIR-603 review: a broken seed, a backend that never answers or an interrupted run must stop
// the stack with a clear error instead of hanging or leaving stale data for the next run.
test('the e2e stack fails fast and stays on loopback', () => {
  const text = read('docker-compose-e2e.yml');
  const compose = yaml.load(text);
  assert.doesNotMatch(text, /psql (?!-v ON_ERROR_STOP=1)/, 'every psql seed stops on the first error');
  assert.doesNotMatch(text, /until curl -fsS http/, 'no unbounded readiness probe');
  for (const [name, service] of Object.entries(compose.services)) {
    if (typeof service.command === 'string' && service.command.includes('until curl')) {
      assert.match(service.command, /if \[ \$\$i -ge 90 \]; then .*exit 1; fi/, `${name} gives up after 90 attempts`);
    }
    for (const port of service.ports ?? []) assert.match(port, /^127\.0\.0\.1:/, `${name} publishes ${port} on loopback only`);
  }
});

test('e2e_test.sh starts from a clean stack and always tears it down', () => {
  const script = read('e2e_test.sh');
  const firstDown = script.indexOf('down -v --remove-orphans');
  assert.ok(firstDown > 0 && firstDown < script.indexOf(' up -d'), 'stale stack removed before up');
  assert.match(script, /trap 'teardown; exit 130' INT TERM/);
  assert.match(script, /trap 'teardown' EXIT/);
  assert.match(script, /if ! teardown; then[\s\S]*EXIT_CODE=1/, 'a failed teardown fails the run');
});

test('the e2e stack is its own Compose project and starts from a successful reset', () => {
  const compose = yaml.load(read('docker-compose-e2e.yml'));
  assert.equal(compose.name, 'login-e2e', 'down -v must never reach the dev stack of the same folder');
  const script = read('e2e_test.sh');
  assert.match(script, /if ! docker compose -f "\$COMPOSE_FILE" down -v --remove-orphans; then[\s\S]*?exit 1\nfi/,
    'a failed initial reset stops the run');
});

// MAIR-1324: the journeys of the password recovery, the second factor, the passkeys and the security
// alert run on the same stack: a fake Resend whose journal holds the reset link, the run's key sealing
// the authenticator secrets, a relying party equal to the origin the browser opens, and seeded accounts.
test('MAIR-1324 the e2e stack records the e-mails in a fake Resend the journeys can read', () => {
  const compose = yaml.load(read('docker-compose-e2e.yml'));
  const api = compose.services['auth-api'];
  const fake = compose.services['fake-resend'];
  assert.equal(api.environment.RESEND_BASE_URL, 'http://fake-resend:8080');
  assert.deepEqual(api.depends_on['fake-resend'], { condition: 'service_started' });
  assert.match(fake.image, /^wiremock\/wiremock:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/, 'pinned WireMock image');
  assert.ok(fake.volumes.includes('./e2e/fake-resend/mappings:/home/wiremock/mappings:ro'));
  const mapping = readJson('e2e/fake-resend/mappings/emails.json');
  assert.deepEqual(mapping.request, { method: 'POST', url: '/emails' });
  assert.equal(mapping.response.status, 200);
  // The runner shares the front's network: it reaches the journal by its service name.
  assert.equal(compose.services.playwright.environment.E2E_FAKE_RESEND_URL, 'http://fake-resend:8080');
  // Reset links point at the front the browser opens.
  assert.equal(api.environment.PUBLIC_URL, compose.services['login-front'].environment.LOGIN_FRONT_URL);
});

test('MAIR-1324 the relying party of the passkeys is the origin the browser opens', () => {
  const compose = yaml.load(read('docker-compose-e2e.yml'));
  const api = compose.services['auth-api'].environment;
  const origin = compose.services['login-front'].environment.LOGIN_FRONT_URL;
  assert.equal(api.WEBAUTHN_RP_ORIGIN, origin, 'port included: WebAuthn compares the whole origin');
  assert.equal(api.WEBAUTHN_RP_ID, new URL(origin).hostname);
});

test('MAIR-1324 the authenticator secrets are sealed with the key of the run, never a committed one', () => {
  const compose = yaml.load(read('docker-compose-e2e.yml'));
  const requiredKey = (value) => typeof value === 'string' && /^\$\{TOTP_ENCRYPTION_KEY:\?[^}]+\}$/.test(value);
  const sealer = compose.services['totp-seal'];
  assert.ok(requiredKey(compose.services['auth-api'].environment.TOTP_ENCRYPTION_KEY), 'the API takes the run key');
  assert.ok(requiredKey(sealer.environment.TOTP_ENCRYPTION_KEY), 'the sealer takes the same run key');
  assert.equal(sealer.image, compose.services.playwright.image, 'no other image to pull');
  assert.equal(sealer.network_mode, 'none');
  assert.deepEqual(sealer.command, ['node', '/seed/seal-totp.mjs', '/sealed/totp.sql']);
  const seeder = compose.services.seeder;
  assert.deepEqual(seeder.depends_on['totp-seal'], { condition: 'service_completed_successfully' });
  const order = ['/init-test.sql', '/init-e2e.sql', '/sealed/totp.sql'].map((file) => seeder.command.indexOf(`-f ${file}`));
  assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])), 'seeds loaded in order');
  const secrets = read('stack_secrets.sh');
  assert.match(secrets, /TOTP_ENCRYPTION_KEY="\$\(openssl rand -base64 32\)"/);
  assert.match(secrets, /export TOTP_ENCRYPTION_KEY/);
});

test('MAIR-1324 the seal script writes rows the API can open', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'login-totp-'));
  try {
    const key = require('node:crypto').randomBytes(32);
    const file = path.join(out, 'totp.sql');
    const result = spawnSync(process.execPath, [path.join(root, 'e2e/seed/seal-totp.mjs'), file], {
      encoding: 'utf8', env: { ...process.env, TOTP_ENCRYPTION_KEY: key.toString('base64') },
    });
    assert.equal(result.status, 0, result.stderr);
    const { seedBase32: secret, accounts } = readJson('e2e/seed/second-factor.json');
    const sealed = [...fs.readFileSync(file, 'utf8').matchAll(/decode\('([0-9a-f]+)', 'hex'\), now\(\) FROM users WHERE email = '([^']+)'/g)];
    assert.deepEqual(sealed.map((match) => match[2]), accounts);
    // nonce (12) || ciphertext || tag (16), the layout of the API's AES-256-GCM.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bits = [...secret].map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
    const plain = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
    for (const [, hex] of sealed) {
      const bytes = Buffer.from(hex, 'hex');
      const decipher = require('node:crypto').createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(bytes.length - 16));
      assert.deepEqual(Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]), plain);
    }
    const refused = spawnSync(process.execPath, [path.join(root, 'e2e/seed/seal-totp.mjs'), file], {
      encoding: 'utf8', env: { ...process.env, TOTP_ENCRYPTION_KEY: '' },
    });
    assert.equal(refused.status, 1, 'no key, no seed');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('MAIR-1324 every account a journey signs in with is seeded, and passkeys are accepted', () => {
  const seeds = read('init-test.sql') + read('e2e/seed/init-e2e.sql');
  const specs = fs.readdirSync(path.join(root, 'e2e')).filter((name) => name.endsWith('.spec.ts'));
  for (const spec of ['password-recovery.spec.ts', 'second-factor.spec.ts', 'passkey.spec.ts', 'security-alert.spec.ts', 'confirm-email.spec.ts']) {
    assert.ok(specs.includes(spec), spec);
  }
  for (const spec of specs) {
    for (const [email] of read(`e2e/${spec}`).matchAll(/[a-z0-9.-]+@mairie360\.fr/g)) {
      assert.ok(seeds.includes(`'${email}'`), `${spec}: ${email} is seeded`);
    }
  }
  for (const email of readJson('e2e/seed/second-factor.json').accounts) assert.ok(seeds.includes(`'${email}'`), email);
  const e2eSeed = read('e2e/seed/init-e2e.sql');
  assert.match(e2eSeed, /UPDATE two_factor_policy SET passkey_allowed = TRUE WHERE id = 1;/);
  assert.match(e2eSeed, /INSERT INTO session_security_alerts/);
  assert.match(e2eSeed, /INSERT INTO user_backup_codes/);
  // The journeys' own accounts come after the explicit ids: the sequence moves past them last.
  assert.ok(e2eSeed.lastIndexOf('SELECT setval(') > e2eSeed.lastIndexOf('INSERT INTO users'));
});

// MAIR-1512: the business API, which records the requested address changes, is not part of the stack: a one-shot
// service writes them in Redis before the front starts, for accounts the seed creates and tokens the journeys open.
test('MAIR-1512 the e-mail changes the journeys confirm are recorded before the front starts', () => {
  const { services } = yaml.load(read('docker-compose-e2e.yml'));
  const recorder = services['email-changes'];
  assert.equal(recorder.image, services.redis.image, 'no other image to pull');
  assert.ok(recorder.volumes.includes('./e2e/seed/email-changes.sh:/email-changes.sh:ro'));
  assert.deepEqual(recorder.depends_on, { redis: { condition: 'service_healthy' } });
  assert.deepEqual(services['login-front'].depends_on['email-changes'], { condition: 'service_completed_successfully' });
  const seeds = read('init-test.sql') + read('e2e/seed/init-e2e.sql');
  const spec = read('e2e/confirm-email.spec.ts');
  const requests = [...read('e2e/seed/email-changes.sh').matchAll(/^request (\d+) (\S+) (\S+)$/gm)];
  assert.equal(requests.length, 4);
  for (const [, id, address, token] of requests) {
    assert.ok(seeds.includes(`(${id}, `), `user ${id} is seeded`);
    assert.ok(spec.includes(`'${token}'`), `${token} is opened by a journey`);
    // A free address belongs to the journey that signs in with it; the others are already held by an account.
    assert.equal(seeds.includes(`'${address}'`), !spec.includes(`'${address}'`), address);
  }
});
