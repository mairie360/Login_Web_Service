import { NextRequest, NextResponse } from "next/server";
import { parseFrontUrl } from "@mairie360/lib-components/shared";
import { clearSessionCookies, requestSessionHandoff, requestSessionTokens, sessionHandoffUrl } from "@mairie360/lib-components/next";
import { configuredAuthApiUrl } from "../../../../lib/auth-api";
import { authCookieOptions } from "../../../../lib/auth-session";
import { resolveLoginRedirect } from "../../../../lib/login-redirect";
import { trustedClientIpHeaders } from "../../../../lib/trusted-client-ip";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function unavailable(status: number, message: string) {
  return new NextResponse(message, { status, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });
}

function redirect(destination: string | URL, clearSession: boolean) {
  const response = NextResponse.redirect(destination, 303);
  for (const [name, value] of Object.entries(NO_STORE)) response.headers.set(name, value);
  // Once handed over (or refused), the session no longer belongs to Login: its own cookies are dropped.
  if (clearSession) clearSessionCookies(response, authCookieOptions());
  return response;
}

/**
 * `GET /api/auth/handoff?redirect=<front URL>`: after a sign-in, the Login page navigates here instead of going to the
 * front directly. The session cookies are host-only, so Login trades its refresh token for a one-time code on the
 * authentication API and sends the browser to the front's own `/api/auth/handoff`, which turns the code into a session
 * of that front. Only a navigation from the Login page itself is accepted, and only towards a configured front.
 */
export async function GET(request: NextRequest) {
  if (request.headers.get("sec-fetch-site") !== "same-origin") {
    return unavailable(403, "Cette demande doit être effectuée depuis la page de connexion.");
  }
  const target = resolveLoginRedirect(request.nextUrl.searchParams.get("redirect") ?? undefined);
  if (!target) return unavailable(503, "Aucun outil Mairie360 n’est configuré.");
  const refresh = requestSessionTokens(request, authCookieOptions()).refresh;
  // No session here: the front sends the agent back to sign in if it needs one.
  if (!refresh) return redirect(target, false);

  const handoff = await requestSessionHandoff(request, {
    authApiUrl: configuredAuthApiUrl,
    cookieOptions: authCookieOptions,
    allowedOrigins: () => [],
    trustedHeaders: trustedClientIpHeaders,
  }, refresh);
  if ("code" in handoff) {
    const destination = new URL(target);
    const link = sessionHandoffUrl(destination.origin, handoff.code, destination.pathname + destination.search);
    if (link) return redirect(link, true);
    return unavailable(502, "La connexion n’a pas pu être transmise.");
  }
  // The session ended or was renewed elsewhere: sign in again, back to the same front.
  if (handoff.status === 401 || handoff.status === 409) {
    // Behind the ingress the request URL may carry the internal host: the public Login URL comes first.
    const login = new URL("/", parseFrontUrl(process.env.LOGIN_FRONT_URL)?.origin ?? request.nextUrl.origin);
    login.searchParams.set("redirect", target);
    return redirect(login, true);
  }
  if (handoff.status === 429) return unavailable(429, "Trop de tentatives de connexion. Veuillez patienter avant de réessayer.");
  return unavailable(503, "La connexion est temporairement indisponible. Veuillez réessayer.");
}
