'use strict';

// MAIR-1423: the prod GDPR simulation (mairie360/CICD tests/gdpr/simulation) played the `sign out`
// step of gdpr-journey.yaml against POST /api/auth/logout, a route MAIR-1267 removed on purpose
// (Login no longer renews nor ends a session; tests/auth-api-contract.test.cjs asserts the 404).
// Every persona failed and the prod release of Login was refused. The journey must only call
// routes the front still serves.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const journey = fs.readFileSync(path.join(root, 'gdpr-journey.yaml'), 'utf8');

// Routes Login served before MAIR-1267 and no longer serves (404 without reaching the API).
const REMOVED_ROUTES = ['/api/auth/logout', '/api/auth/refresh'];

test('MAIR-1423 the GDPR journey calls none of the session routes MAIR-1267 removed', () => {
  const paths = [...journey.matchAll(/\bpath:\s*["']?([^\s,"'}]+)/g)].map((match) => match[1]);
  assert.ok(paths.includes('/api/auth/login'), 'the journey still signs in through the front');
  for (const removed of REMOVED_ROUTES) {
    assert.equal(paths.filter((p) => p === removed).length, 0, `${removed} answers 404 since MAIR-1267`);
  }
});

test('MAIR-1423 the routes the journey left out are still gone from the front', () => {
  for (const removed of REMOVED_ROUTES) {
    assert.equal(fs.existsSync(path.join(root, 'src/app', removed)), false, removed);
  }
});
