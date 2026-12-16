import { NextRequest, NextResponse } from "next/server";
import { authApiOperations, authApiUrl } from "../../../../lib/auth-api";
import { rejectUnsafeAuthRequest } from "../../../../lib/auth-request";
import { upstreamUnreachable, NO_STORE, tooManyAttempts } from "../../../../lib/auth-refusal";
import { passkeyRefusal, signedInHeaders } from "../../../../lib/passkey-registration";

/** Longest password the authentication API accepts. */
const PASSWORD_MAX_LENGTH = 255;

/**
 * F8, step 1: the creation challenge of a passkey for the agent who just signed in with a password. A session alone
 * starts no registration: the password the agent just typed is sent again as the proof (`current_password`).
 */
export async function POST(request: NextRequest) {
  const rejected = rejectUnsafeAuthRequest(request, true);
  if (rejected) return rejected;
  const body = (await request.json().catch(() => null)) as { currentPassword?: unknown } | null;
  const currentPassword = body?.currentPassword;
  // Counted in code points like the sign-in contract (255), not in UTF-16 units: a password that signs in is a valid proof.
  if (typeof currentPassword !== "string" || !currentPassword || [...currentPassword].length > PASSWORD_MAX_LENGTH) {
    return NextResponse.json({ message: "Saisissez votre mot de passe.", reason: "proof" }, { status: 400, headers: NO_STORE });
  }
  const session = signedInHeaders(request);
  if ("refused" in session) return session.refused;

  try {
    const upstreamResponse = await fetch(authApiUrl(authApiOperations.getPasskeyRegisterOptionsUrl()), {
      method: "POST",
      headers: session.headers,
      body: JSON.stringify({ current_password: currentPassword }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (upstreamResponse.status === 429) return tooManyAttempts(upstreamResponse);
    // A wrong proof is a 422; a 403 means the mairie does not accept passkeys.
    if (upstreamResponse.status === 422) {
      return NextResponse.json({ message: "Le mot de passe n’a pas pu être vérifié.", reason: "proof" }, { status: 403, headers: NO_STORE });
    }
    if (!upstreamResponse.ok) return passkeyRefusal(upstreamResponse.status, "La création de la passkey a échoué. Veuillez réessayer.");

    const body = (await upstreamResponse.json().catch(() => null)) as { options?: unknown } | null;
    if (typeof body?.options !== "object" || body.options === null) {
      return NextResponse.json({ message: "Le service de connexion a renvoyé une réponse invalide." }, { status: 502, headers: NO_STORE });
    }
    return NextResponse.json({ options: body.options }, { headers: NO_STORE });
  } catch (error) {
    return upstreamUnreachable(error);
  }
}
