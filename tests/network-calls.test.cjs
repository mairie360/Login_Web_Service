const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const policy = require('./support/source-policy.cjs');
const { requireTs } = require('./support/load-ts.cjs');
const { OpenApiContract } = require('./support/openapi-contract.cjs');

// Static inventory of every network call of the source code (server and browser). Each call must be
// checkable against the contract of the authentication API:
// - on the server, `fetch(authApiUrl(authApiOperations.get…Url()), { method })` to a declared operation: the
//   authentication API is the only upstream, and src/lib/auth-api.ts the only place that knows its URL;
// - in the browser, a same-origin `fetch('/path', { method })` to a route handler of src/app/api (itself
//   listed here) or to an operation of the contract relayed by the proxy;
// - the shared published proxy carries the only generic transport, bounded to the relayed paths.
// Any other call (absolute or built URL, another network API) fails the test.

const ROOT = path.join(__dirname, '..');
const contract = OpenApiContract.load(path.join(ROOT, 'contracts', 'openapi.json'));
const PROXY_FILE = 'src/lib/auth-api-proxy.ts';
const FORBIDDEN_CALLS = new Set(['XMLHttpRequest', 'EventSource', 'WebSocket', 'sendBeacon', 'axios']);
const FORBIDDEN_MODULES = /^(node:)?(http|https|net|tls|http2|dgram)$|^(axios|undici|node-fetch|ky|got)$/;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

const calleePath = expression => {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    const owner = calleePath(expression.expression);
    return owner ? `${owner}.${expression.name.text}` : undefined;
  }
  return undefined;
};

function scan() {
  const calls = [];
  const forbidden = [];
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/');
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && FORBIDDEN_MODULES.test(node.moduleSpecifier.text)) {
        forbidden.push(`${relative}: import ${node.moduleSpecifier.text}`);
      }
      if (ts.isIdentifier(node) && FORBIDDEN_CALLS.has(node.text)) forbidden.push(`${relative}: ${node.text}`);
      if (ts.isCallExpression(node)) {
        const callee = node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'import' : calleePath(node.expression);
        if (callee === 'require' || callee === 'import') {
          const [specifier] = node.arguments;
          if (specifier && ts.isStringLiteralLike(specifier) && FORBIDDEN_MODULES.test(specifier.text)) forbidden.push(`${relative}: require ${specifier.text}`);
        }
        if (['fetch', 'window.fetch', 'globalThis.fetch', 'global.fetch', 'self.fetch'].includes(callee)) calls.push(describeCall(relative, source, node));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { calls, forbidden };
}

function describeCall(file, source, node) {
  const [target, init] = node.arguments;
  let method = 'GET';
  if (init && ts.isObjectLiteralExpression(init)) {
    const property = init.properties.find((candidate) => policy.propertyName(candidate.name) === 'method');
    if (property) method = ts.isPropertyAssignment(property) && ts.isStringLiteralLike(property.initializer) ? property.initializer.text.toUpperCase() : null;
  } else if (init) {
    method = null;
  }
  const where = `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  if (target && ts.isStringLiteralLike(target)) return { where, file, kind: 'same-origin', url: target.text, method };
  if (target && ts.isCallExpression(target) && ts.isIdentifier(target.expression) && target.expression.text === 'authApiUrl'
    && target.arguments.length === 1 && ts.isCallExpression(target.arguments[0])
    && calleePath(target.arguments[0].expression)?.startsWith('authApiOperations.get')) {
    // The path comes from a generated `get…Url()` helper of the published contract package.
    const helper = target.arguments[0].expression.name.text;
    const generated = fs.readFileSync(path.join(ROOT, 'node_modules/@mairie360/auth-api-openapi/endpoints/authAPIMairie360.ts'), 'utf8');
    const url = generated.match(new RegExp(`const ${helper} = [\\s\\S]*?url: \`([^\`]+)\``))?.[1];
    return { where, file, kind: url ? 'upstream' : 'dynamic', url: url ?? helper, method };
  }
  return { where, file, kind: 'dynamic', url: target?.getText(source), method };
}

/** Route handler App Router servant un chemin same-origin (segments dynamiques non gérés : aucun n'est appelé). */
function routeHandlerFile(pathname) {
  const file = path.join(ROOT, 'src', 'app', ...pathname.split('/').filter(Boolean), 'route.ts');
  return fs.existsSync(file) ? path.relative(ROOT, file).split(path.sep).join('/') : undefined;
}

const { calls, forbidden } = scan();

test('no network API other than fetch is used in src/', () => {
  assert.deepEqual(forbidden, []);
});

test('every fetch call is a verifiable call: API operation, same-origin route, or the contract-gated proxy', () => {
  // The generic transport belongs to the published package; every local fetch stays literal.
  const unverifiable = calls.filter((call) => call.kind === 'dynamic' || call.method === null);
  assert.deepEqual(unverifiable.map(({ where, url }) => `${where} fetch(${url})`), []);
  assert.equal(calls.filter((call) => call.kind === 'dynamic').length, 0, 'generic forwarding belongs to the published server entry');
});

test('server-side calls go through authApiUrl to operations declared in the authentication API contract', () => {
  const serverCalls = calls.filter((call) => call.kind === 'upstream');
  assert.ok(serverCalls.length > 0);
  for (const call of serverCalls) {
    assert.ok(contract.match(call.method, call.url), `${call.where}: ${call.method} ${call.url} is not in the contract ${contract.title}`);
    assert.ok(!call.file.startsWith('src/components/'), `${call.where}: the API is called from a browser component`);
  }
  assert.deepEqual(serverCalls.map(({ file, method, url }) => `${file} ${method} ${url}`).sort(), [
    'src/app/api/auth/2fa/confirm/route.ts POST /api/v1/auth/2fa/confirm',
    'src/app/api/auth/2fa/setup/route.ts POST /api/v1/auth/2fa/setup',
    'src/app/api/auth/confirm-email/route.ts POST /api/v1/auth/confirm_email',
    'src/app/api/auth/force-change-password/route.ts POST /api/v1/auth/force_change_password',
    'src/app/api/auth/forgot-password/route.ts POST /api/v1/auth/forgot_password',
    'src/app/api/auth/login/2fa/route.ts POST /api/v1/auth/login/2fa',
    'src/app/api/auth/login/route.ts POST /api/v1/auth/login',
    'src/app/api/auth/passkey/options/route.ts POST /api/v1/auth/passkey/options',
    'src/app/api/auth/passkey/route.ts POST /api/v1/auth/passkey',
    'src/app/api/auth/passkey/setup/options/route.ts POST /api/v1/auth/passkey/setup/options',
    'src/app/api/auth/passkey/setup/route.ts POST /api/v1/auth/passkey/setup',
    'src/app/api/auth/reset-password/route.ts POST /api/v1/auth/reset_password',
    'src/app/api/passkeys/name/route.ts PATCH /api/v1/user/me/passkeys/${id}/',
    'src/app/api/passkeys/options/route.ts POST /api/v1/user/me/passkeys/options/',
    'src/app/api/passkeys/route.ts POST /api/v1/user/me/passkeys/',
    'src/app/api/security-alert/acknowledge/route.ts POST /api/v1/user/me/security-alert/${alertId}/acknowledge/',
    'src/app/api/security-alert/route.ts GET /api/v1/user/me/security-alert/',
  ]);
});

test('browser calls stay same-origin and land on an existing route handler or a proxied contract operation', () => {
  const browserCalls = calls.filter((call) => call.kind === 'same-origin');
  assert.ok(browserCalls.length > 0);
  for (const call of browserCalls) {
    const url = new URL(call.url, 'http://front.invalid');
    assert.equal(url.origin, 'http://front.invalid', `${call.where}: ${call.url} is not same-origin`);
    const handlerFile = routeHandlerFile(url.pathname);
    if (handlerFile) {
      assert.equal(typeof requireTs(handlerFile)[call.method], 'function', `${call.where}: ${handlerFile} does not export ${call.method}`);
    } else {
      assert.ok(contract.match(call.method, url.pathname), `${call.where}: ${call.method} ${url.pathname} is neither a route handler nor an operation of the contract`);
    }
  }
  assert.deepEqual(browserCalls.map(({ file, method, url }) => `${file} ${method} ${url}`).sort(), [
    'src/components/ConfirmEmail/ConfirmEmail.tsx POST /api/auth/confirm-email',
    'src/components/ForgotPassword/ForgotPassword.tsx POST /api/auth/forgot-password',
    'src/components/Login/components/PasskeyOffer/use-passkey-offer.ts POST /api/passkeys',
    'src/components/Login/components/PasskeyOffer/use-passkey-offer.ts POST /api/passkeys/name',
    'src/components/Login/components/PasskeyOffer/use-passkey-offer.ts POST /api/passkeys/options',
    'src/components/Login/components/PasskeySignIn/use-passkey-sign-in.ts POST /api/auth/passkey',
    'src/components/Login/components/PasskeySignIn/use-passkey-sign-in.ts POST /api/auth/passkey/options',
    'src/components/Login/components/SecureAccountStep/use-secure-account-step.ts POST /api/auth/2fa/confirm',
    'src/components/Login/components/SecureAccountStep/use-secure-account-step.ts POST /api/auth/2fa/setup',
    'src/components/Login/components/SecureAccountStep/use-secure-account-step.ts POST /api/auth/passkey/setup',
    'src/components/Login/components/SecureAccountStep/use-secure-account-step.ts POST /api/auth/passkey/setup/options',
    'src/components/Login/components/TwoFactorStep/use-two-factor-step.ts POST /api/auth/login/2fa',
    'src/components/Login/components/UnusualActivity/security-alert.ts GET /api/security-alert',
    'src/components/Login/components/UnusualActivity/security-alert.ts POST /api/security-alert/acknowledge',
    'src/components/Login/use-login-form.ts POST /api/auth/force_change_password',
    'src/components/Login/use-login-form.ts POST /api/auth/login',
    'src/components/ResetPassword/ResetPassword.tsx POST /api/auth/reset-password',
  ]);
});

test('MAIR-1238 the authentication API is the only upstream: one URL module, no BFF variable, and the proxy forwards to it', () => {
  const upstreamEnvironment = new Map();
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/');
    for (const name of policy.envNames(policy.parse(relative)).filter(name => typeof name === 'string' && /BFF|_API_URL$/.test(name))) {
      upstreamEnvironment.set(`${relative} ${name}`, true);
    }
  }
  assert.deepEqual([...upstreamEnvironment.keys()].sort(), ['src/lib/auth-api.ts AUTH_API_URL']);
  const source = policy.parse(PROXY_FILE);
  const forwards = policy.calls(source, 'proxyPublishedBffRequest');
  assert.equal(forwards.length, 1);
  assert.ok(policy.parameterReference(forwards[0].arguments[0]));
  const config = forwards[0].arguments[2];
  assert.ok(ts.isObjectLiteralExpression(config));
  const properties = new Map(config.properties.filter(ts.isPropertyAssignment).map(p => [policy.propertyName(p.name), p.initializer.getText(source)]));
  assert.equal(properties.get('baseUrl'), 'configuredAuthApiUrl');
  assert.equal(properties.get('paths'), 'relayedPaths'); // the allow-list of src/lib/relayed-paths.ts
  assert.equal(properties.get('trustedHeaders'), 'trustedClientIpHeaders');
  assert.match(properties.get('loginUrl'), /process\.env\.LOGIN_FRONT_URL/);
  assert.match(properties.get('frontUrl'), /process\.env\.LOGIN_FRONT_URL/);
  assert.match(fs.readFileSync(path.join(ROOT, PROXY_FILE), 'utf8'), /from '@mairie360\/lib-components\/next'/);
  const proxy = requireTs(PROXY_FILE).proxyAuthApiRequest;
  for (const file of ['src/app/[...path]/route.ts','src/app/[...path]/route.ts']) {
    const exports = requireTs(file);
    for (const method of [...new Set(contract.operations().map(x => x.method)), 'HEAD']) assert.equal(exports[method], proxy);
  }
  assert.equal(requireTs(PROXY_FILE).configuredAuthApiUrl, requireTs('src/lib/auth-api.ts').configuredAuthApiUrl);
});

test('Next.js config adds no rewrite or redirect that would bypass the contract-gated proxy', () => {
  const nextConfig = requireTs('next.config.ts').default;
  assert.equal(nextConfig.rewrites, undefined);
  assert.equal(nextConfig.redirects, undefined);
});
