import { NextResponse } from "next/server";

export const NO_STORE = { "Cache-Control": "no-store" };

export type RefusalReason = "token" | "spent-backup-code";

/**
 * The authentication API answers its refusals in `text/plain`. Three 401 of the second step and of the mandatory
 * enrolment are told apart from a wrong code by their text: the login or enrolment session is over (`token`), or
 * the backup code was already used (`spent-backup-code`). A Map, so that a body such as `toString` matches nothing.
 */
const REFUSALS: ReadonlyMap<string, RefusalReason> = new Map([
  ["Invalid or expired login token.", "token"],
  ["Invalid or expired enrolment token.", "token"],
  ["Backup code already used.", "spent-backup-code"],
]);

export async function refusalReason(response: Response): Promise<RefusalReason | undefined> {
  try {
    return REFUSALS.get((await response.text()).trim());
  } catch {
    return undefined;
  }
}

/**
 * MAIR-1417: `409 text/plain` `password_reused: …` of `force_change_password` and `reset_password`, a new password
 * equal to the current one or to one of the last five. The one-time token is not spent: the agent tries another.
 */
export async function isPasswordReused(response: Response): Promise<boolean> {
  if (response.status !== 409) return false;
  try {
    return (await response.text()).trim().startsWith("password_reused");
  } catch {
    return false;
  }
}

/** 429 of the API: the French message and the `Retry-After` delay the field waits for. */
export function tooManyAttempts(response: Response) {
  const retryAfter = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
  const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
  return NextResponse.json(
    { message: "Trop de tentatives.", ...(delay ? { retryAfter: delay } : {}) },
    { status: 429, headers: { ...NO_STORE, ...(delay ? { "Retry-After": String(delay) } : {}) } },
  );
}

/** Any other refusal or failure of the API: a French message chosen by status, never the technical English one. */
export function upstreamFailure(status: number, fallback: string) {
  const unavailable = status >= 500;
  return NextResponse.json(
    { message: unavailable ? "Le service de connexion est indisponible. Veuillez réessayer." : fallback },
    { status, headers: NO_STORE },
  );
}

/** The API could not be reached, or took more than the timeout. */
export function upstreamUnreachable(error: unknown) {
  const timedOut = error instanceof Error && error.name === "TimeoutError";
  return NextResponse.json(
    { message: timedOut ? "Le service de connexion met trop de temps à répondre." : "Le service de connexion est indisponible." },
    { status: timedOut ? 504 : 502, headers: NO_STORE },
  );
}
