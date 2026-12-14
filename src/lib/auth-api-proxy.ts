import { NextRequest } from 'next/server';
import { proxyPublishedBffRequest } from '@mairie360/lib-components/next';
import { configuredAuthApiUrl } from './auth-api';
import { relayedPaths } from './relayed-paths';
import { trustedClientIpHeaders } from './trusted-client-ip';

type RouteContext = { params: Promise<{ path: string[] }> };

export { configuredAuthApiUrl } from './auth-api';
export { isRelayedPath, relayedPaths } from './relayed-paths';

/** Contract-gated relay to the authentication API, limited to the paths of `relayed-paths.ts`. */
export async function proxyAuthApiRequest(request: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  return proxyPublishedBffRequest(request, path, {
    baseUrl: configuredAuthApiUrl,
    paths: relayedPaths,
    loginUrl: () => process.env.LOGIN_FRONT_URL?.trim() ?? '',
    frontUrl: () => process.env.LOGIN_FRONT_URL?.trim() ?? '',
    trustedHeaders: trustedClientIpHeaders,
  });
}
