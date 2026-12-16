import type { PasskeyOffer } from "./passkey-offer";
import { NextResponse } from "next/server";

import { accessCookieMaxAge, setSessionCookies, type SessionCookieOptions } from '@mairie360/lib-components/next';
export const getAccessTokenMaxAge = accessCookieMaxAge;

/**
 * Login's own session cookies: host-only (`__Host-accessToken`, `__Secure-refreshToken` in production), never shared with
 * the business front, which gets a session of its own through the handoff (`/api/auth/handoff`). `COOKIE_DOMAIN`, the
 * parent domain the former fronts shared, only serves to expire the cookies they left there.
 */
export function authCookieOptions(): SessionCookieOptions {
  return { secure: process.env.NODE_ENV === "production", domain: process.env.COOKIE_DOMAIN?.trim() || undefined };
}

/** Sets Login's session cookies on `response`; false when the session is already expired. */
export function setAuthSessionCookies(response: NextResponse, accessToken: string, refreshToken: string, upstreamMaxAge = Infinity) {
  const maxAge = Math.min(getAccessTokenMaxAge(accessToken), upstreamMaxAge);
  if (maxAge <= 0) return false;
  setSessionCookies(response, { accessToken, refreshToken, maxAge }, authCookieOptions());
  return true;
}

/** The Login frontend opens the session of a sign-in or a recovery, then hands it over to the business front. */
export function createAuthSessionResponse(accessToken: string, refreshToken: string, upstreamMaxAge = Infinity, passkeyOffer?: PasskeyOffer) {
  // MAIR-811: the password sign-ins tell the screen whether to propose a passkey (never a credential).
  const response = NextResponse.json({ success: true, ...(passkeyOffer ? { passkeyOffer } : {}) }, { headers: { "Cache-Control": "no-store" } });
  if (!setAuthSessionCookies(response, accessToken, refreshToken, upstreamMaxAge)) {
    return NextResponse.json({ message: "Le service de connexion a renvoyé une session expirée." }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
  return response;
}
