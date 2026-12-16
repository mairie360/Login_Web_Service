import type { ForceChangePasswordView } from '@mairie360/auth-api-openapi/model';
import { NextRequest, NextResponse } from "next/server";
import { authApiOperations, authApiUrl, configuredAuthApiUrl } from "../../../../lib/auth-api";
import { trustedClientIpHeaders } from "../../../../lib/trusted-client-ip";
import { rejectUnsafeAuthRequest } from "../../../../lib/auth-request";
import { PASSWORD_POLICY_MESSAGE, PASSWORD_REUSED_MESSAGE } from "../../../../lib/password-recovery-validation";
import { isPasswordReused } from "../../../../lib/auth-refusal";

type ForceChangePasswordBody = {
  newPassword?: unknown;
};

function clearPasswordChangeToken(response: NextResponse) {
  response.cookies.set("passwordChangeToken", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/auth",
    maxAge: 0,
  });
}

// The messages of the API are technical English: the interface shows its own message per status. A 400 is a password
// the policy refused; the screen shows the whole policy rather than the rule the API names.
function getErrorMessage(status: number) {
  if (status === 400) {
    return PASSWORD_POLICY_MESSAGE;
  }

  if (status === 401 || status === 403) {
    return "Le lien de changement de mot de passe est invalide ou expiré. Reconnectez-vous.";
  }

  if (status >= 500) {
    return "Le service de changement de mot de passe est indisponible. Veuillez réessayer.";
  }

  return "Le mot de passe n’a pas pu être modifié.";
}

export async function POST(request: NextRequest) {
  const rejected = rejectUnsafeAuthRequest(request, true);
  if (rejected) return rejected;

  let body: ForceChangePasswordBody;

  try {
    body = (await request.json()) as ForceChangePasswordBody;
  } catch {
    return NextResponse.json(
      { message: "La requête est invalide." },
      { status: 400 },
    );
  }

  const newPassword =
    typeof body.newPassword === "string" ? body.newPassword : "";
  const token = request.cookies.get("passwordChangeToken")?.value ?? "";

  if (!newPassword || !token) {
    return NextResponse.json(
      {
        message: "Votre session de changement de mot de passe a expiré.",
        restartLogin: true,
      },
      { status: 400 },
    );
  }

  if (!configuredAuthApiUrl()) {
    return NextResponse.json(
      { message: "Le service de changement de mot de passe n’est pas configuré." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const upstreamResponse = await fetch(
      authApiUrl(authApiOperations.getForceChangePasswordUrl()),
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...trustedClientIpHeaders(request),
        },
        body: JSON.stringify({
          new_password: newPassword,
          token,
        } satisfies ForceChangePasswordView),
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!upstreamResponse.ok) {
      // MAIR-1417: a password used recently. The token is still valid (the cookie is kept, no restart of the
      // sign-in): the agent stays on the screen and chooses another password.
      if (await isPasswordReused(upstreamResponse)) {
        return NextResponse.json({ message: PASSWORD_REUSED_MESSAGE }, { status: 409 });
      }

      // 401: first-connection token unknown, expired or already used; 403: the account is past its first connection.
      const shouldRestartLogin =
        upstreamResponse.status === 401 || upstreamResponse.status === 403;
      const response = NextResponse.json(
        {
          message: upstreamResponse.status === 400 ? "Mot de passe refusé." : getErrorMessage(upstreamResponse.status),
          ...(upstreamResponse.status === 400 ? { description: PASSWORD_POLICY_MESSAGE } : {}),
          ...(shouldRestartLogin ? { restartLogin: true } : {}),
        },
        { status: upstreamResponse.status },
      );

      if (shouldRestartLogin) {
        clearPasswordChangeToken(response);
      }

      return response;
    }

    const response = NextResponse.json({ success: true });

    clearPasswordChangeToken(response);

    return response;
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";

    return NextResponse.json(
      {
        message: timedOut
          ? "Le service met trop de temps à répondre."
          : "Le service de changement de mot de passe est indisponible.",
      },
      { status: timedOut ? 504 : 502 },
    );
  }
}
