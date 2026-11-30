import type { LoginTwoFactorView } from '@mairie360/auth-api-openapi/model';
import { NextRequest, NextResponse } from "next/server";
import { authApiOperations, authApiUrl, configuredAuthApiUrl } from "../../../../../lib/auth-api";
import { trustedClientIpHeaders } from "../../../../../lib/trusted-client-ip";
import { rejectUnsafeAuthRequest } from "../../../../../lib/auth-request";
import { createAuthSessionResponse } from "../../../../../lib/auth-session";
import { readPasskeyOffer } from "../../../../../lib/passkey-offer";
import { readAuthApiSession } from "../../../../../lib/auth-api-session";
import { clearTwoFactorToken, TWO_FACTOR_TOKEN_COOKIE } from "../../../../../lib/two-factor-token";
import { upstreamFailure, upstreamUnreachable, NO_STORE, refusalReason, tooManyAttempts } from "../../../../../lib/auth-refusal";

type SecondStepBody = { code?: unknown };

// LoginTwoFactorView (auth-api-openapi): the code is 1 to 32 characters.
const CODE_MAX_LENGTH = 32;

function sessionOver() {
  const response = NextResponse.json(
    { message: "Votre session de connexion a expiré.", restartLogin: true },
    { status: 401, headers: NO_STORE },
  );
  clearTwoFactorToken(response);
  return response;
}

// The messages of the API are technical English: the interface shows its own, chosen by case.
export async function POST(request: NextRequest) {
  const rejected = rejectUnsafeAuthRequest(request, true);
  if (rejected) return rejected;

  let body: SecondStepBody;
  try {
    body = (await request.json()) as SecondStepBody;
  } catch {
    return NextResponse.json({ message: "La requête est invalide." }, { status: 400, headers: NO_STORE });
  }

  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!code || code.length > CODE_MAX_LENGTH) {
    return NextResponse.json({ message: "Saisissez le code à 6 chiffres." }, { status: 400, headers: NO_STORE });
  }

  const token = request.cookies.get(TWO_FACTOR_TOKEN_COOKIE)?.value ?? "";
  if (!token) return sessionOver();

  if (!configuredAuthApiUrl()) {
    return NextResponse.json({ message: "Le service de connexion n’est pas configuré." }, { status: 503, headers: NO_STORE });
  }

  const cookieDomain = process.env.COOKIE_DOMAIN?.trim();
  if (process.env.NODE_ENV === "production" && !cookieDomain) {
    return NextResponse.json({ message: "La session partagée n’est pas configurée." }, { status: 503, headers: NO_STORE });
  }

  try {
    const upstreamResponse = await fetch(authApiUrl(authApiOperations.getLoginTwoFactorUrl()), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...trustedClientIpHeaders(request) },
      body: JSON.stringify({ token, code } satisfies LoginTwoFactorView),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

    if (upstreamResponse.status === 401) {
      const reason = await refusalReason(upstreamResponse);
      if (reason === "token") return sessionOver();
      return NextResponse.json(
        reason === "spent-backup-code" ? { message: "Ce code de secours a déjà été utilisé.", reason: "spent-backup-code" } : { message: "Code incorrect.", reason: "wrong-code" },
        { status: 401, headers: NO_STORE },
      );
    }

    if (upstreamResponse.status === 429) return tooManyAttempts(upstreamResponse);

    if (!upstreamResponse.ok) return upstreamFailure(upstreamResponse.status, "La connexion a échoué. Veuillez réessayer.");

    const upstreamBody: unknown = await upstreamResponse.json().catch(() => null);
    const session = readAuthApiSession(upstreamResponse, upstreamBody);
    if (!session) {
      return NextResponse.json({ message: "Le service de connexion a renvoyé une réponse invalide." }, { status: 502, headers: NO_STORE });
    }
    const response = createAuthSessionResponse(session.accessToken, session.refreshToken, undefined, readPasskeyOffer(upstreamBody));
    clearTwoFactorToken(response);
    return response;
  } catch (error) {
    return upstreamUnreachable(error);
  }
}
