import { getAuthAPIMairie360 } from '@mairie360/auth-api-openapi/endpoints/authAPIMairie360';

/** Operations of the published authentication API contract: their `get…Url()` helpers own every path. */
export const authApiOperations = getAuthAPIMairie360();

// The only upstream of this front is the authentication API, called without a BFF. Every server request
// goes through authApiUrl, resolved per request (tests/network-calls.test.cjs enforces it).
export function configuredAuthApiUrl() {
  const value = process.env.AUTH_API_URL?.trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return '';
    return value.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/** Absolute URL of a route of the authentication API; `path` comes from a `get…Url()` helper of `authApiOperations`. */
export function authApiUrl(path: string) {
  const baseUrl = configuredAuthApiUrl();
  return baseUrl ? `${baseUrl}${path}` : '';
}
