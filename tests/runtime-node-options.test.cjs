// The release-dev Main gates (k6) OOM-killed the front under its 256 MiB limit: on Node 24 V8 reserves a heap
// several times larger than the live data. The runner stage bounds the old and the young generation.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const runner = () => {
  const dockerfile = readFileSync(join(__dirname, '..', 'Dockerfile'), 'utf8');
  const stage = dockerfile.split(/ AS runner\n/)[1];
  assert.ok(stage, 'Dockerfile has a runner stage');
  return stage.split(/\nFROM /)[0];
};

test('the runner stage bounds the V8 heap to fit the 256 MiB memory limit', () => {
  const options = runner().match(/^ENV NODE_OPTIONS="([^"]+)"$/m)?.[1];
  assert.ok(options, 'the runner stage sets NODE_OPTIONS');
  const old = Number(options.match(/--max-old-space-size=(\d+)/)?.[1]);
  const semi = Number(options.match(/--max-semi-space-size=(\d+)/)?.[1]);
  // Old generation + 3 semi-spaces + the ~110 MiB of the Node and Next baseline must stay well under 256 MiB.
  assert.ok(old > 0 && semi > 0, 'both generations are bounded');
  assert.ok(old + 3 * semi + 110 <= 256 - 32, `heap bounds ${old}+3*${semi} MiB leave a margin under 256 MiB`);
});
