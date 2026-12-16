'use strict';

// A Next.js bump could never pass the `measure` job: the comparison required the whole environment,
// framework version included, to be identical. Only that version may differ; the rest stays strict.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const script = path.resolve(__dirname, '../scripts/compare-performance.mjs');
const environment = {
  node: '24.22.1', next: '16.4.2', browser: '141.0.0.0', os: 'linux 6.8.0', cpu: 'lab cpu', cpuCount: 4,
  viewport: '390x844', cpuThrottle: 4,
  network: { latencyMs: 100, downloadBytesPerSecond: 200000, uploadBytesPerSecond: 93750 },
  fixtureSha256: 'a'.repeat(64), collectorSha256: 'b'.repeat(64),
};
const report = (overrides = {}) => ({
  module: 'Login', commit: 'c'.repeat(40), scenario: 'Public login loaded', environment: { ...environment },
  totalJsRawBytes: 2000, totalJsGzipBytes: 800,
  median: { LCP: 1000, INP: 40, CLS: 0, initialJsRawBytes: 10240, initialJsGzipBytes: 4096 },
  ...overrides,
});
const withEnvironment = (overrides) => report({ environment: { ...environment, ...overrides } });

function compare(baseline, candidate) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-compare-'));
  const [base, next, output] = ['baseline', 'candidate', 'comparison'].map((name) => path.join(directory, `${name}.json`));
  try {
    fs.writeFileSync(base, JSON.stringify(baseline));
    fs.writeFileSync(next, JSON.stringify(candidate));
    const result = spawnSync(process.execPath, [script, base, next, output], { encoding: 'utf8' });
    return { ...result, comparison: fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : undefined };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('identical environments are compared without any reported difference', () => {
  const result = compare(report(), report());
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.comparison.environmentDifferences, {});
});

test('a Next.js bump is compared and the version difference is reported', () => {
  const result = compare(report(), withEnvironment({ next: '16.4.3' }));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.comparison.environmentDifferences, { next: { baseline: '16.4.2', candidate: '16.4.3' } });
  assert.match(result.stdout, /Comparing across next versions: 16\.4\.2 \(baseline\) and 16\.4\.3 \(candidate\)/);
});

test('a Next.js bump changes neither the measured deltas nor the proposed budgets', () => {
  const candidate = withEnvironment({ next: '16.4.3' });
  candidate.median = { ...candidate.median, LCP: 1500 };
  const result = compare(report(), candidate);
  assert.equal(result.comparison.comparison.LCP.delta, 500);
  assert.deepEqual(result.comparison.proposedBudgets, { initialJsRawBytes: 11264, initialJsGzipBytes: 5120, LCP: 2500, INP: 200, CLS: 0.1 });
});

test('every other environment difference is still refused, with or without a Next.js bump', () => {
  const changes = {
    node: '24.21.0', browser: '142.0.0.0', os: 'linux 6.9.0', cpu: 'other cpu', cpuCount: 8, viewport: '1280x720',
    cpuThrottle: 1, network: { ...environment.network, latencyMs: 0 }, fixtureSha256: 'd'.repeat(64),
    collectorSha256: 'e'.repeat(64), unknownField: 'only on one side',
  };
  assert.deepEqual(Object.keys(environment).filter((key) => key !== 'next' && !(key in changes)), []);
  for (const [field, value] of Object.entries(changes)) {
    for (const next of ['16.4.2', '16.4.3']) {
      const result = compare(report(), withEnvironment({ [field]: value, next }));
      assert.notEqual(result.status, 0, `${field} (next ${next})`);
      assert.match(result.stderr, /cannot establish a regression/);
      assert.equal(result.comparison, undefined);
    }
  }
});

test('a report without a Next.js version, another module or another scenario is refused', () => {
  const { next: _next, ...unversioned } = environment;
  for (const candidate of [
    report({ environment: unversioned }), withEnvironment({ next: '' }), report({ environment: undefined }),
    report({ module: 'Admin' }), report({ scenario: 'Another journey' }),
  ]) {
    assert.notEqual(compare(report(), candidate).status, 0);
  }
  assert.notEqual(compare(report({ environment: undefined }), report({ environment: undefined })).status, 0);
});
