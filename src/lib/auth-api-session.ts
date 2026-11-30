import { validSessionToken } from '@mairie360/lib-components/next';

export type AuthApiSession = { accessToken: string; refreshToken: string };

/**
 * Session of a sign-in of the authentication API: the access JWT is in the `Authorization: Bearer` response
 * header and the refresh token in the body (`refresh_token`). Null when either is missing or malformed; neither
 * ever reaches the browser's JavaScript. The expiry of the JWT is checked when the cookies are set.
 */
export function readAuthApiSession(response: Response, body: unknown): AuthApiSession | null {
  const accessToken = response.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const refreshToken = typeof body === 'object' && body !== null ? (body as { refresh_token?: unknown }).refresh_token : undefined;
  if (!validSessionToken(accessToken) || typeof refreshToken !== 'string' || !validSessionToken(refreshToken)) return null;
  return { accessToken, refreshToken };
}
