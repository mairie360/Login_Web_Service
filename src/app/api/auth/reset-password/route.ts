import type { ResetPasswordView } from '@mairie360/auth-api-openapi/model';
import { NextRequest, NextResponse } from "next/server";
import { rejectUnsafeAuthRequest } from "../../../../lib/auth-request";
import { createAuthSessionResponse } from "../../../../lib/auth-session";
import { authApiOperations, authApiUrl, configuredAuthApiUrl } from "../../../../lib/auth-api";
import { readAuthApiSession } from "../../../../lib/auth-api-session";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, PASSWORD_POLICY_MESSAGE, RESET_TOKEN_PATTERN, RESET_EXPIRED_MESSAGE } from "../../../../lib/password-recovery-validation";
import { trustedClientIpHeaders } from "../../../../lib/trusted-client-ip";

const reply = (message: string, status: number) => NextResponse.json({ message }, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  const rejected = rejectUnsafeAuthRequest(request, true);
  if (rejected) return rejected;
  let body: unknown;
  try { body = await request.json(); } catch { return reply("La requête est invalide.", 400); }
  const token = typeof body === "object" && body !== null && "token" in body && typeof body.token === "string" ? body.token : "";
  const newPassword = typeof body === "object" && body !== null && "newPassword" in body && typeof body.newPassword === "string" ? body.newPassword : "";
  if (!RESET_TOKEN_PATTERN.test(token)) return reply(RESET_EXPIRED_MESSAGE, 400);
  const length = Array.from(newPassword).length;
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) return reply(PASSWORD_POLICY_MESSAGE, 400);
  if (!configuredAuthApiUrl() || (process.env.NODE_ENV === "production" && !process.env.COOKIE_DOMAIN?.trim())) return reply("Le service de récupération est indisponible.", 503);
  try {
    const upstream = await fetch(authApiUrl(authApiOperations.getResetPasswordUrl()), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...trustedClientIpHeaders(request) },
      body: JSON.stringify({ token, new_password: newPassword, device_info: (request.headers.get("user-agent") || "Navigateur inconnu").slice(0, 512) } satisfies ResetPasswordView),
      cache: "no-store", signal: AbortSignal.timeout(10_000),
    });
    if (!upstream.ok) return reply(upstream.status === 401 || upstream.status === 403 ? RESET_EXPIRED_MESSAGE : upstream.status === 429 ? "Trop de demandes. Veuillez réessayer plus tard." : upstream.status === 400 ? PASSWORD_POLICY_MESSAGE : "Le mot de passe n’a pas pu être modifié. Veuillez réessayer.", upstream.status);
    let result: unknown;
    try { result = await upstream.json(); } catch { return reply("Le service a renvoyé une réponse invalide.", 502); }
    const session = readAuthApiSession(upstream, result);
    if (!session) return reply("Le service a renvoyé une réponse invalide.", 502);
    return createAuthSessionResponse(session.accessToken, session.refreshToken);
  } catch (error) {
    return reply("Le service de récupération est indisponible. Veuillez réessayer.", error instanceof Error && error.name === "TimeoutError" ? 504 : 502);
  }
}
