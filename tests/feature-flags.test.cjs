const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test } = require('node:test');
const { requireTs } = require('./support/load-ts.cjs');

// MAIR-1463: the flags are read on the server from FEATURE_FLAGS (never NEXT_PUBLIC_*), handed to the client by the
// root layout, and a page of a disabled feature answers Next's 404.
const { NO_FEATURE_FLAGS, isFeatureEnabled, isValidFeatureName, parseFeatureFlags, readFeatureFlags } = requireTs('src/lib/feature-flags.ts');
const { requireFeature } = requireTs('src/lib/require-feature.ts');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const silent = () => undefined;
const NOT_FOUND = error => error.digest === 'NEXT_HTTP_ERROR_FALLBACK;404';

function withFeatureFlags(value, run) {
  const saved = process.env.FEATURE_FLAGS;
  try {
    if (value === undefined) delete process.env.FEATURE_FLAGS; else process.env.FEATURE_FLAGS = value;
    run();
  } finally {
    if (saved === undefined) delete process.env.FEATURE_FLAGS; else process.env.FEATURE_FLAGS = saved;
  }
}

describe('MAIR-1463 parseFeatureFlags', () => {
  test('without configuration every flag is disabled', () => {
    for (const value of [undefined, null, '', '   ', ',', ' , ,']) assert.deepEqual(parseFeatureFlags(value, silent), { all: false, names: [] }, String(value));
    assert.equal(parseFeatureFlags(undefined), NO_FEATURE_FLAGS);
  });

  test('`*` alone enables every flag', () => {
    assert.deepEqual(parseFeatureFlags('*'), { all: true, names: [] });
    assert.deepEqual(parseFeatureFlags('  *  '), { all: true, names: [] });
    const warnings = [];
    assert.deepEqual(parseFeatureFlags('*,magic-link', message => warnings.push(message)), { all: false, names: ['magic-link'] });
    assert.deepEqual(warnings, ['FEATURE_FLAGS: ignored invalid flag name "*".']);
  });

  test('a list keeps the trimmed, valid, distinct names and warns once per invalid entry, naming only the entry', () => {
    const warnings = [];
    const flags = parseFeatureFlags(' magic-link ,, passkey-sign-in,Magic-Link, mair-1463, 2fa, magic_link, magic-link, -x, x-, a--b', message => warnings.push(message));
    assert.deepEqual(flags, { all: false, names: ['magic-link', 'passkey-sign-in'] });
    assert.deepEqual(warnings, ['Magic-Link', 'mair-1463', '2fa', 'magic_link', '-x', 'x-', 'a--b'].map(entry => `FEATURE_FLAGS: ignored invalid flag name "${entry}".`));
  });

  test('a flag is named after its feature in lowercase kebab-case, never after a ticket', () => {
    for (const name of ['link', 'magic-link', 'e2e', 'v2-login', 'passkey-sign-in-2']) assert.equal(isValidFeatureName(name), true, name);
    for (const name of ['', 'Link', 'mair-1463', 'MAIR-1463', '1st-flag', 'flag_name', 'flag name', 'flag--name', '-flag', 'flag-', 'é-flag']) assert.equal(isValidFeatureName(name), false, name);
  });
});

describe('MAIR-1463 readFeatureFlags, isFeatureEnabled and requireFeature', () => {
  test('the server reads FEATURE_FLAGS at every call, never at build time', () => {
    withFeatureFlags(undefined, () => assert.deepEqual(readFeatureFlags(), { all: false, names: [] }));
    withFeatureFlags('magic-link', () => assert.deepEqual(readFeatureFlags(), { all: false, names: ['magic-link'] }));
    withFeatureFlags('*', () => assert.deepEqual(readFeatureFlags(), { all: true, names: [] }));
    assert.deepEqual(readFeatureFlags({ FEATURE_FLAGS: 'passkey-sign-in' }), { all: false, names: ['passkey-sign-in'] });
  });

  test('a feature is enabled when listed or when every flag is, and an unknown or invalid name is disabled', () => {
    const listed = parseFeatureFlags('magic-link');
    assert.equal(isFeatureEnabled(listed, 'magic-link'), true);
    assert.equal(isFeatureEnabled(listed, 'passkey-sign-in'), false);
    assert.equal(isFeatureEnabled(parseFeatureFlags('*'), 'passkey-sign-in'), true);
    assert.equal(isFeatureEnabled(parseFeatureFlags('*'), 'mair-1463'), false);
    assert.equal(isFeatureEnabled(NO_FEATURE_FLAGS, 'magic-link'), false);
    assert.equal(isFeatureEnabled(undefined, 'magic-link'), false);
    assert.equal(isFeatureEnabled(null, 'magic-link'), false);
    const flags = parseFeatureFlags('magic-link,passkey-sign-in');
    assert.deepEqual(JSON.parse(JSON.stringify(flags)), flags);
  });

  test('a page of a disabled feature answers Next\'s 404, an enabled one renders', () => {
    assert.throws(() => requireFeature('magic-link', NO_FEATURE_FLAGS), NOT_FOUND);
    assert.throws(() => requireFeature('magic-link', parseFeatureFlags('passkey-sign-in')), NOT_FOUND);
    assert.equal(requireFeature('magic-link', parseFeatureFlags('magic-link')), undefined);
    assert.equal(requireFeature('magic-link', parseFeatureFlags('*')), undefined);
    withFeatureFlags(undefined, () => assert.throws(() => requireFeature('magic-link'), NOT_FOUND));
    withFeatureFlags('*', () => assert.equal(requireFeature('magic-link'), undefined));
  });
});

describe('MAIR-1463 wiring', () => {
  test('the root layout reads the flags on the server and hands them to the client provider', () => {
    const layout = read('src/app/layout.tsx');
    assert.match(layout, /const featureFlags = readFeatureFlags\(\);/);
    assert.match(layout, /<FeatureFlagsProvider flags=\{featureFlags\}>/);
  });

  test('no flag goes through a NEXT_PUBLIC_ variable', () => {
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
    const offenders = walk(path.join(ROOT, 'src')).filter(file => /\.(tsx?|jsx?)$/.test(file) && /NEXT_PUBLIC_[A-Z_]*FEATURE/.test(fs.readFileSync(file, 'utf8')));
    assert.deepEqual(offenders, []);
    assert.doesNotMatch(read('next.config.ts'), /FEATURE_FLAGS/);
  });

  test('the components of the flags load outside Next.js', () => {
    const provider = requireTs('src/components/FeatureFlagsProvider/index.ts');
    assert.equal(typeof provider.FeatureFlagsProvider, 'function');
    assert.equal(typeof provider.useFeature, 'function');
    assert.equal(typeof requireTs('src/components/Feature/index.ts').Feature, 'function');
  });

  test('every local and test stack enables every feature on the front', () => {
    const stacks = fs.readdirSync(ROOT).filter(file => /^docker-compose.*\.ya?ml$/.test(file)).sort();
    assert.deepEqual(stacks, ['docker-compose-accessibility.yml', 'docker-compose-e2e.yml', 'docker-compose-gdpr-simulation.yml', 'docker-compose-performance.yml', 'docker-compose-security.yml', 'docker-compose.yml']);
    for (const stack of stacks) {
      const lines = read(stack).split('\n');
      const start = lines.findIndex(line => /^ {2}login-front:/.test(line));
      assert.ok(start >= 0, `${stack} runs the front`);
      const end = lines.findIndex((line, index) => index > start && /^ {2}\S/.test(line));
      const service = lines.slice(start, end < 0 ? undefined : end);
      assert.ok(service.includes('      FEATURE_FLAGS: "*"'), stack);
    }
    assert.match(read('design-match/start.mjs'), /FEATURE_FLAGS: '\*'/);
  });
});
