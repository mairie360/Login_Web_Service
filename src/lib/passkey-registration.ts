import { NextRequest, NextResponse } from "next/server";
import { requestSessionTokens } from "@mairie360/lib-components/next";
import { configuredAuthApiUrl } from "./auth-api";
import { authCookieOptions } from "./auth-session";
import { NO_STORE } from "./auth-refusal";
import { trustedClientIpHeaders } from "./trusted-client-ip";

/** Longest passkey name the authentication API accepts (`PasskeyRegisterView.label`, `PasskeyRenameView.label`). */
export const PASSKEY_LABEL_MAX_LENGTH = 100;

/**
 * The routes of a signed-in agent (passkey proposal F8, unusual-activity alert F9) send the session the Login just opened,
 * read from Login's access cookie, as the Bearer header the authentication API expects. Without a session, or without a
 * configured API, nothing is called.
 */
export function signedInHeaders(request: NextRequest): { headers: Record<string, string> } | { refused: NextResponse } {
  const accessToken = requestSessionTokens(request, authCookieOptions()).access ?? "";
  if (!accessToken) {
    return { refused: NextResponse.json({ message: "Votre session a expiré.", reason: "session" }, { status: 401, headers: NO_STORE }) };
  }
  if (!configuredAuthApiUrl()) {
    return { refused: NextResponse.json({ message: "Le service de connexion n’est pas configuré." }, { status: 503, headers: NO_STORE }) };
  }
  return {
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      ...trustedClientIpHeaders(request),
    },
  };
}

/** The French answer to a refusal of the authentication API on the passkey routes of a signed-in agent. */
export function passkeyRefusal(status: number, fallback: string) {
  if (status === 401) return NextResponse.json({ message: "Votre session a expiré.", reason: "session" }, { status, headers: NO_STORE });
  if (status === 403) return NextResponse.json({ message: "Votre mairie n’accepte pas les passkeys.", reason: "not-accepted" }, { status, headers: NO_STORE });
  if (status === 409) return NextResponse.json({ message: "Cette passkey est déjà enregistrée.", reason: "already-registered" }, { status, headers: NO_STORE });
  if (status === 503) return NextResponse.json({ message: "La création de passkey est indisponible pour le moment.", reason: "unavailable" }, { status, headers: NO_STORE });
  return NextResponse.json({ message: status >= 500 ? "Le service de connexion est indisponible. Veuillez réessayer." : fallback }, { status, headers: NO_STORE });
}
