// The k6 sign-in check read `accessToken` / `refreshToken`, but the production image the Main gates run sets the host-only
// `__Host-accessToken` / `__Secure-refreshToken` (MAIR-1287): every sign-in "failed to open a session" (292 of 292).
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

// load-test.js is a k6 module (ES imports, `open`): load only the helper and its constant.
const source = readFileSync(join(__dirname, '..', 'load-test.js'), 'utf8');
const helper = source.match(/const SESSION_COOKIES = [\s\S]*?\nfunction sessionCookies[\s\S]*?\n}\n/)?.[0];
const sessionCookies = new Function(`${helper}; return sessionCookies;`)();
const response = (cookies) => ({ cookies: Object.fromEntries(Object.entries(cookies).map(([name, value]) => [name, [{ value }]])) });

test('the host-only cookies of the production image open a session', () => {
  assert.ok(helper, 'load-test.js defines SESSION_COOKIES and sessionCookies');
  assert.equal(sessionCookies(response({ '__Host-accessToken': 'a', '__Secure-refreshToken': 'r' })), '__Host-accessToken=a; __Secure-refreshToken=r');
});

test('the plain cookies of a development build still open a session', () => {
  assert.equal(sessionCookies(response({ accessToken: 'a', refreshToken: 'r' })), 'accessToken=a; refreshToken=r');
});

test('no access cookie, no session', () => {
  assert.equal(sessionCookies(response({ '__Secure-refreshToken': 'r' })), '');
  assert.equal(sessionCookies(response({})), '');
});
