const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

// The contract of this front is the authentication API's, published in @mairie360/auth-api-openapi and pinned to an
// exact version (release X.Y.Z or the dev/staging package of a commit of the API's main, scripts/contract-version.mjs):
// contracts/openapi.json must be its exact reconstruction (scripts/orval-contract.mjs). The front has no BFF: no BFF
// contract package is installed and no Docker stack of this repository starts one.

const ROOT = path.join(__dirname, '..');
const PACKAGE_NAME = '@mairie360/auth-api-openapi';
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const manifest = readJson('package.json');
const pinned = manifest.dependencies[PACKAGE_NAME];

test('the authentication API contract package is pinned to an exact published version, installed as locked', async () => {
  const { isAcceptedContractVersion } = await import('../scripts/contract-version.mjs');
  assert.ok(isAcceptedContractVersion(pinned), `${PACKAGE_NAME} must be pinned to an exact version X.Y.Z, 0.0.0-dev-<sha7>, 0.0.0-staging.<sha7> or 0.0.0-pr-<n>-<sha7> (no range)`);
  assert.equal(readJson(`node_modules/${PACKAGE_NAME}/package.json`).version, pinned);
  assert.equal(readJson('package-lock.json').packages[`node_modules/${PACKAGE_NAME}`].version, pinned);
});

test('MAIR-1238 the authentication API contract is the only contract package: no BFF contract is installed', () => {
  const all = { ...manifest.dependencies, ...manifest.devDependencies };
  assert.deepEqual(Object.keys(all).filter((name) => /^@mairie360\/.*-openapi$/.test(name)), [PACKAGE_NAME]);
});

test('contracts/openapi.json is exactly the contract rebuilt from the installed package', async () => {
  const { buildOrvalOpenApi } = await import('../scripts/orval-contract.mjs');
  const snapshot = readJson('contracts/openapi.json');
  assert.equal(snapshot.info['x-source-package'], `${PACKAGE_NAME}@${pinned}`);
  assert.deepEqual(snapshot, buildOrvalOpenApi(PACKAGE_NAME, ROOT));
});

test('MAIR-1238 every Docker stack starts the authentication API on the moving tag of the stage, and no BFF', () => {
  const expectedTag = '${UPSTREAM_TAG:-dev}';
  for (const file of fs.readdirSync(ROOT).filter((name) => /^docker-compose.*\.ya?ml$/.test(name))) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.deepEqual([...source.matchAll(/ghcr\.io\/mairie360\/(bff-[\w-]+)/g)].map(([, name]) => name), [], `${file} starts a BFF`);
    const images = [...source.matchAll(/ghcr\.io\/mairie360\/(auth-api):(\$\{[^}]*\}|[\w.-]+)/g)];
    assert.deepEqual(images.map(([, name, tag]) => `${name}:${tag}`), [`auth-api:${expectedTag}`], file);
    assert.doesNotMatch(source, /BFF_USER_API_URL|USER_BFF_URL/, `${file} still configures BFF User`);
    assert.match(source, /AUTH_API_URL: http:\/\/auth-api:3000/, `${file} points the front at the authentication API`);
  }
});

test('the contract version policy accepts releases, dev and staging packages', async () => {
  const { isAcceptedContractVersion } = await import('../scripts/contract-version.mjs');
  assert.equal(isAcceptedContractVersion('1.5.0'), true);
  assert.equal(isAcceptedContractVersion('0.0.0-dev-138dc8e'), true);
  assert.equal(isAcceptedContractVersion('0.0.0-staging.187e272'), true);
  for (const rejected of ['^1.5.0', '1.5', '0.0.0-dev.138dc8e', '0.0.0-staging-187e272', '0.0.0-dev-138dc8e0d80ef4e08e8db73ec2832911f42e75ae', 'dev', 'latest']) {
    assert.equal(isAcceptedContractVersion(rejected), false, rejected);
  }
});

test('the contract version policy accepts the numbered dev and rc packages of CICD v6', async () => {
  const { isAcceptedContractVersion } = await import('../scripts/contract-version.mjs');
  assert.equal(isAcceptedContractVersion('1.1.0-dev.41'), true);
  assert.equal(isAcceptedContractVersion('1.1.0-rc.3'), true);
  for (const rejected of ['1.1.0-dev', '1.1.0-dev.', '1.1.0-dev.x', '1.1-dev.41', '^1.1.0-dev.41', '1.1.0-beta.1', '1.1.0-dev.41.2']) {
    assert.equal(isAcceptedContractVersion(rejected), false, rejected);
  }
});

test('MAIR-1244 the contract version policy accepts the preview of an API pull request', async () => {
  const { isAcceptedContractVersion } = await import('../scripts/contract-version.mjs');
  assert.equal(isAcceptedContractVersion('0.0.0-pr-42-138dc8e'), true);
  for (const rejected of ['0.0.0-pr-0-138dc8e', '0.0.0-pr-42-138dc8', '0.0.0-pr-42-138DC8E', '0.0.0-pr-42.138dc8e', '0.0.0-pr-x-138dc8e', '^0.0.0-pr-42-138dc8e', 'pr']) {
    assert.equal(isAcceptedContractVersion(rejected), false, rejected);
  }
});
