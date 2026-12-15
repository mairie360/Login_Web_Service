// MAIR-1389: the version comparison with the artifact « Login Mairie360 » (design-match/, mairie360/CICD
// actions/design-match) serves the front from a simulated authentication API. Every JSON success it serves must be
// one the real API could give: each one is validated against the contract, and the server is exercised end to end.
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const { OpenApiContract } = require('./support/openapi-contract.cjs');

const ROOT = path.join(__dirname, '..');
const contract = OpenApiContract.load(path.join(ROOT, 'contracts/openapi.json'));
const load = file => import(path.join(ROOT, 'design-match', file));

function validateAnswer(key, body) {
  const [method, template] = key.split(' ');
  const operation = contract.document.paths[template]?.[method.toLowerCase()];
  assert.ok(operation, `${key} is not an operation of the contract`);
  const { schema } = contract.responseSchema({ template, operation, pathParams: {} }, 200);
  return schema ? contract.validate(schema, JSON.parse(JSON.stringify(body)), key) : [];
}

test('MAIR-1389 every answer of the simulated authentication API names a contract route; JSON successes match it', async () => {
  const { scenarios } = await load('dataset.mjs');
  for (const [name, scenario] of Object.entries(scenarios)) {
    for (const [key, answer] of Object.entries(scenario.answers ?? {})) {
      const [method, template] = key.split(' ');
      assert.ok(contract.document.paths[template]?.[method.toLowerCase()], `${name}: ${key}`);
      if (answer.status === 200 && answer.body !== undefined) assert.deepEqual(validateAnswer(key, answer.body), [], `${name}: ${key}`);
    }
  }
  // The two answers the contract does not type (orval keeps 2XX only) keep the shapes the handlers read.
  assert.deepEqual(contract.validate(contract.schema('LoginFirstConnectionResponseView'), scenarios['first-connection'].answers['POST /api/v1/auth/login'].body), []);
  assert.deepEqual(contract.validate(contract.schema('TwoFactorRequiredView'), scenarios['setup-required'].answers['POST /api/v1/auth/login'].body), []);
});

test('MAIR-1389 the simulated authentication API serves the scenario asked and refuses unknown routes', async () => {
  const { startMockAuthApi } = await load('mock-auth-api.mjs');
  const api = await startMockAuthApi({ port: 0, frontReady: async () => false });
  const login = () => fetch(`${api.url}/api/v1/auth/login`, { method: 'POST', body: '{}' });
  try {
    assert.equal((await login()).status, 401);
    assert.equal((await fetch(`${api.url}/health`)).status, 200);
    assert.equal((await fetch(`${api.url}/nope`)).status, 404);
    assert.equal((await fetch(`${api.url}/__design-match/ready`)).status, 503, 'not ready while the front does not answer');
    assert.equal((await fetch(`${api.url}/__design-match/scenario`, { method: 'POST', body: JSON.stringify({ scenario: 'nope' }) })).status, 400);
    await fetch(`${api.url}/__design-match/scenario`, { method: 'POST', body: JSON.stringify({ scenario: 'two-factor' }) });
    const response = await login();
    assert.equal(response.status, 202);
    assert.equal((await response.json()).status, '2fa_required');
  } finally {
    await api.close();
  }
});

test('MAIR-1389 the plan maps every frame the repository writes for the artifact, or says why it cannot', () => {
  const plan = JSON.parse(readFileSync(path.join(ROOT, 'design-match/design-match.json'), 'utf8'));
  assert.equal(plan.inject, true, 'the artifact has no frame mode of its own yet: the engine injects it');
  const sandbox = { window: {} };
  vm.runInNewContext(readFileSync(path.join(ROOT, 'design-match', plan.artifact, 'maquette/frames.js'), 'utf8'), sandbox);
  const ids = sandbox.window.M360_MAQUETTE.frames.map(frame => frame.id);
  assert.deepEqual(Object.keys(plan.frames).sort(), [...ids].sort());
  for (const [id, entry] of Object.entries(plan.frames)) if (entry.skip !== undefined) assert.ok(entry.skip.trim().length > 10, id);
});
