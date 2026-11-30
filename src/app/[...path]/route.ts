// Relative import: the tests (tests/*.test.cjs) load this module without resolving the `@/*` alias.
export { proxyAuthApiRequest as GET, proxyAuthApiRequest as POST, proxyAuthApiRequest as PUT, proxyAuthApiRequest as PATCH, proxyAuthApiRequest as DELETE, proxyAuthApiRequest as HEAD } from '../../lib/auth-api-proxy';
