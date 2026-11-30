'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const yaml = require('js-yaml');

const readCompose = name => yaml.load(readFileSync(join(__dirname, '..', name), 'utf8'));
const standard = readCompose('docker-compose.yml');

// Assert booleans rather than credential strings: a failing configuration test
// must not print signing material in its diagnostic output.
test('MAIR-1238 the development stack requires the key pair of the authentication API from the environment, and runs no BFF', () => {
  const api = standard.services['auth-api'].environment;
  const required = (value, name) => typeof value === 'string' && new RegExp(`^\\$\\{${name}:\\?[^}]+\\}$`).test(value);
  // Only the authentication API signs (EdDSA); no service takes the HS256 JWT_SECRET.
  assert.ok(required(api.JWT_PRIVATE_KEY, 'JWT_PRIVATE_KEY') && required(api.JWT_PUBLIC_KEY, 'JWT_PUBLIC_KEY'),
    'The authentication API must require its Ed25519 key pair from the environment without a fallback');
  assert.deepEqual(Object.keys(standard.services).filter(name => /bff|core/.test(name)), [],
    'The front has a single upstream: neither a BFF nor Core API runs in its development stack');
  assert.equal(standard.services['login-front'].environment.AUTH_API_URL, 'http://auth-api:3000');
  assert.ok(Object.entries(standard.services).every(([name, service]) => name === 'auth-api' || !('JWT_PRIVATE_KEY' in (service.environment ?? {}))),
    'The private key goes to the authentication API only');
  assert.ok(Object.values(standard.services).every(service => !('JWT_SECRET' in (service.environment ?? {}))),
    'No service of the development stack may take the HS256 JWT_SECRET');
});

test('the development stack keeps the weak-signing-key validation enabled', () => {
  const override = standard.services['auth-api'].environment.JWT_ALLOW_WEAK_SECRET;
  assert.ok(override === undefined || String(override).toLowerCase() === 'false',
    'The standard development stack must not bypass the signing-key validation');
});

test('all development host publications bind only to loopback', () => {
  for (const [name, service] of Object.entries(standard.services)) {
    for (const port of service.ports ?? []) {
      const loopback = typeof port === 'object'
        ? ['127.0.0.1', '::1'].includes(port.host_ip)
        : /^(?:127\.0\.0\.1|\[::1\]):/.test(String(port));
      assert.ok(loopback, `${name} publishes a port beyond loopback`);
    }
  }
});

test('the isolated laboratories retain coherent authentication fixtures without publishing host ports', () => {
  for (const name of ['docker-compose-security.yml', 'docker-compose-performance.yml']) {
    const lab = readCompose(name);
    assert.ok(Object.values(lab.services).every(service => (service.ports ?? []).length === 0),
      `${name} must keep the test services off published host ports`);
    // No key or token is committed. The authentication API gets the run's Ed25519 pair and the drivers
    // the token stack_secrets.sh signs: every value is a required reference.
    const required = (value, name) => typeof value === 'string' && value.startsWith(`\${${name}:?`);
    const api = lab.services['auth-api'].environment;
    assert.ok(required(api.JWT_PRIVATE_KEY, 'JWT_PRIVATE_KEY') && required(api.JWT_PUBLIC_KEY, 'JWT_PUBLIC_KEY'),
    `${name} must take the run's signing keys from stack_secrets.sh`);
    assert.deepEqual(Object.keys(lab.services).filter(service => /bff|core/.test(service)), [], `${name} runs the authentication API only`);
    assert.equal(lab.services['login-front'].environment.AUTH_API_URL, 'http://auth-api:3000');
    assert.ok(Object.values(lab.services).every(service => !('JWT_SECRET' in (service.environment ?? {}))
      && !('JWT_PRIVATE_KEY' in (service === lab.services['auth-api'] ? {} : service.environment ?? {}))),
    `${name} must give no HS256 secret, and the private key to the authentication API only`);
    if (lab.services['k6-perf-test']) {
      assert.ok(required(lab.services['k6-perf-test'].environment.ACCESS_TOKEN, 'ACCESS_TOKEN'),
        'The performance driver must take the token signed for the run');
    }
    if (lab.services['security-scan']) {
      const command = lab.services['security-scan'].command.join(' ');
      assert.ok(command.includes('replacement=accessToken=${ACCESS_TOKEN:?'),
        'The isolated ZAP driver must take the token signed for the run');
      assert.ok(!/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(command),
        'The isolated ZAP driver must not carry a committed token');
    }
  }
});
