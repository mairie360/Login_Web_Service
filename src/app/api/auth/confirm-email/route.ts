import type { ConfirmEmailView } from '@mairie360/auth-api-openapi/model';
import { NextRequest, NextResponse } from "next/server";
import { rejectUnsafeAuthRequest } from "../../../../lib/auth-request";
import { authApiOperations, authApiUrl, configuredAuthApiUrl } from "../../../../lib/auth-api";
import { NO_STORE, tooManyAttempts } from "../../../../lib/auth-refusal";
import { confirmEmailFailure, EMAIL_LINK_INCOMPLETE, EMAIL_TOKEN_PATTERN, type ConfirmEmailMessage } from "../../../../lib/email-confirmation";
import { trustedClientIpHeaders } from "../../../../lib/trusted-client-ip";

const reply = ({ title, description }: ConfirmEmailMessage, status: number) => NextResponse.json({ message: title, description }, { status, headers: NO_STORE });

/** Confirms a new e-mail address. No session is needed, opened nor closed: no cookie is read or written. */
export async function POST(request: NextRequest) {
  const rejected = rejectUnsafeAuthRequest(request, true);
  if (rejected) return rejected;
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ message: "La requête est invalide." }, { status: 400, headers: NO_STORE }); }
  const token = typeof body === "object" && body !== null && "token" in body && typeof body.token === "string" ? body.token : "";
  if (!EMAIL_TOKEN_PATTERN.test(token)) return reply(EMAIL_LINK_INCOMPLETE, 400);
  if (!configuredAuthApiUrl()) return reply(confirmEmailFailure(503), 503);
  try {
    const upstream = await fetch(authApiUrl(authApiOperations.getConfirmEmailUrl()), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...trustedClientIpHeaders(request) },
      body: JSON.stringify({ token } satisfies ConfirmEmailView), cache: "no-store", signal: AbortSignal.timeout(10_000),
    });
    if (upstream.status === 429) return tooManyAttempts(upstream);
    if (!upstream.ok) return reply(confirmEmailFailure(upstream.status), upstream.status);
    // The published success has an empty body.
    return NextResponse.json({ success: true }, { headers: NO_STORE });
  } catch (error) {
    const status = error instanceof Error && error.name === "TimeoutError" ? 504 : 502;
    return reply(confirmEmailFailure(status), status);
  }
}
