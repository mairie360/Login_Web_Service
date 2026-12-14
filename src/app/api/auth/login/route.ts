import type { LoginView, LoginFirstConnectionResponseView } from '@mairie360/auth-api-openapi/model';
import { NextRequest, NextResponse } from "next/server";
import { authApiOperations, authApiUrl, configuredAuthApiUrl } from "../../../../lib/auth-api";
import { trustedClientIpHeaders } from "../../../../lib/trusted-client-ip";
import { rejectUnsafeAuthRequest } from "../../../../lib/auth-request";
import { createAuthSessionResponse } from "../../../../lib/auth-session";
import { readPasskeyOffer } from "../../../../lib/passkey-offer";
import { readAuthApiSession } from "../../../../lib/auth-api-session";
import { setTwoFactorSetupToken, setTwoFactorToken } from "../../../../lib/two-factor-token";

type LoginBody = {
  email?: unknown;
  password?: unknown;
};

type FirstConnectionResponse = Partial<LoginFirstConnectionResponseView>;

const PASSWORD_CHANGE_TOKEN_MAX_AGE = 10 * 60;

// The e-mail format is not kept by the orval output of the published package: an address that does not look
// like one is never sent to the API.
const EMAIL_PATTERN =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

// The refusals of the API are plain technical English: the interface shows its own messages, chosen by status.
function getErrorMessage(status: number) {
  if (status === 400) {
    return "Les informations saisies sont invalides.";
  }

  if (status === 401) {
    return "Identifiants incorrects.";
  }

  if (status === 412) {
    return "Votre mot de passe doit être modifié lors de cette première connexion.";
  }

  if (status >= 500) {
    return "Le service de connexion est indisponible. Veuillez réessayer.";
  }

  return "La connexion a échoué. Veuillez réessayer.";
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function getSecondStepToken(body: unknown, status: "2fa_required" | "2fa_setup_required" = "2fa_required") {
  if (typeof body !== "object" || body === null) return null;
  const { status: kind, token } = body as { status?: unknown; token?: unknown };
  return kind === status && typeof token === "string" && token ? token : null;
}

/** What the administrator allows, carried by `2fa_setup_required`: three booleans, or nothing when the API sends none. */
function getSetupPolicy(body: unknown) {
  const policy = typeof body === "object" && body !== null ? (body as { policy?: unknown }).policy : undefined;
  if (typeof policy !== "object" || policy === null) return undefined;
  const { totp_allowed: totp, passkey_allowed: passkey, backup_codes_allowed: backupCodes } = policy as Record<string, unknown>;
  return typeof totp === "boolean" && typeof passkey === "boolean" && typeof backupCodes === "boolean"
    ? { totp, passkey, backupCodes }
    : undefined;
}

function getPasswordChangeToken(body: unknown) {
  if (typeof body !== "object" || body === null) {
    return null;
  }

  const { token } = body as FirstConnectionResponse;

  return typeof token === "string" && token ? token : null;
}

export async function POST(request: NextRequest) {
  const rejected = rejectUnsafeAuthRequest(request, true);
  if (rejected) return rejected;

  let body: LoginBody;

  try {
    body = (await request.json()) as LoginBody;
  } catch {
    return NextResponse.json(
      { message: "La requête de connexion est invalide." },
      { status: 400 },
    );
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!email || !password) {
    return NextResponse.json(
      { message: "L’email et le mot de passe sont obligatoires." },
      { status: 400 },
    );
  }

  if (!EMAIL_PATTERN.test(email)) {
    return NextResponse.json(
      { message: "L’adresse email n’est pas valide." },
      { status: 400 },
    );
  }

  if (!configuredAuthApiUrl()) {
    return NextResponse.json(
      { message: "Le service de connexion n’est pas configuré." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const cookieDomain = process.env.COOKIE_DOMAIN?.trim();
  if (process.env.NODE_ENV === "production" && !cookieDomain) {
    return NextResponse.json(
      { message: "La session partagée n’est pas configurée." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const upstreamResponse = await fetch(authApiUrl(authApiOperations.getLoginUrl()), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...trustedClientIpHeaders(request),
      },
      body: JSON.stringify({
        email,
        password,
        // The device recorded with the session: the browser's User-Agent.
        device_info: request.headers.get("user-agent") || "Navigateur inconnu",
      } satisfies LoginView),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const upstreamBody = await readResponseBody(upstreamResponse);

    if (upstreamResponse.status === 412) {
      const passwordChangeToken = getPasswordChangeToken(upstreamBody);

      if (passwordChangeToken) {
        const response = NextResponse.json({
          requiresPasswordChange: true,
          message: "Vous devez choisir un nouveau mot de passe.",
        });

        response.cookies.set("passwordChangeToken", passwordChangeToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: "strict",
          path: "/api/auth",
          maxAge: PASSWORD_CHANGE_TOKEN_MAX_AGE,
        });

        return response;
      }
    }

    // Protected account: correct password, no session; the login token never leaves the server.
    if (upstreamResponse.status === 202 && getSecondStepToken(upstreamBody)) {
      const response = NextResponse.json({ requiresTwoFactor: true }, { headers: { "Cache-Control": "no-store" } });
      setTwoFactorToken(response, getSecondStepToken(upstreamBody) as string);
      return response;
    }

    // Correct password, but the instance requires a second factor and the account has none: the agent enrols
    // one before any session. The enrolment token stays on the server.
    if (upstreamResponse.status === 202 && getSecondStepToken(upstreamBody, "2fa_setup_required")) {
      const policy = getSetupPolicy(upstreamBody);
      const response = NextResponse.json({ requiresTwoFactorSetup: true, ...(policy ? { policy } : {}) }, { headers: { "Cache-Control": "no-store" } });
      setTwoFactorSetupToken(response, getSecondStepToken(upstreamBody, "2fa_setup_required") as string);
      return response;
    }

    if (!upstreamResponse.ok) {
      return NextResponse.json(
        // MAIR-1261: the mock-up's refused sign-in is « Identifiants incorrects. » with its hint as description (F1).
        { message: getErrorMessage(upstreamResponse.status), ...(upstreamResponse.status === 401 ? { description: "Vérifiez votre email et votre mot de passe." } : {}) },
        { status: upstreamResponse.status },
      );
    }

    const session = readAuthApiSession(upstreamResponse, upstreamBody);
    if (!session) {
      return NextResponse.json(
        { message: "Le service de connexion a renvoyé une réponse invalide." },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    return createAuthSessionResponse(session.accessToken, session.refreshToken, undefined, readPasskeyOffer(upstreamBody));
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";

    return NextResponse.json(
      {
        message: timedOut
          ? "Le service de connexion met trop de temps à répondre."
          : "Le service de connexion est indisponible.",
      },
      { status: timedOut ? 504 : 502 },
    );
  }
}
