import { RESET_TOKEN_PATTERN } from "./password-recovery-validation";

// The token of the e-mail change link has the pattern of the reset one in the published contract (ConfirmEmailView).
export const EMAIL_TOKEN_PATTERN = RESET_TOKEN_PATTERN;

/** `retryable`: the link may still be valid, so the agent can confirm again from the same screen. */
export type ConfirmEmailMessage = { title: string; description: string; retryable: boolean };

export const EMAIL_LINK_INCOMPLETE: ConfirmEmailMessage = {
  title: "Lien incomplet.",
  description: "Ouvrez à nouveau le lien reçu par e-mail. S’il ne fonctionne pas, refaites la demande depuis Paramètres.",
  retryable: false,
};
export const EMAIL_CONFIRMED_TITLE = "Adresse e-mail confirmée.";
export const EMAIL_CONFIRMED_DESCRIPTION = "Votre nouvelle adresse est désormais votre adresse de connexion. Si vous êtes déjà connecté, votre session reste ouverte.";

function delayText(seconds: number | undefined) {
  if (!seconds) return "quelques minutes";
  const minutes = Math.ceil(seconds / 60);
  return minutes > 1 ? `${minutes} minutes` : "une minute";
}

/**
 * The message of a refused or failed confirmation, by status. The API spends the token before it writes the address,
 * so a failure without an answer (5xx, timeout) may hide a change that was made, and the next attempt is then a 401,
 * or a 429 (the limit is checked before the token): none of them says that the address or the link is untouched.
 */
export function confirmEmailFailure(status: number, retryAfter?: number): ConfirmEmailMessage {
  if (status === 400 || status === 401) return {
    title: "Lien expiré ou déjà utilisé.",
    description: "Si vous avez déjà confirmé, connectez-vous avec votre nouvelle adresse. Sinon, refaites la demande depuis Paramètres.",
    retryable: false,
  };
  if (status === 409) return {
    title: "Adresse e-mail déjà utilisée.",
    description: "Un autre compte utilise désormais cette adresse. La vôtre n’a pas changé. Vous pouvez demander une autre adresse depuis Paramètres.",
    retryable: false,
  };
  if (status === 429) return {
    title: "Trop de tentatives.",
    description: `Réessayez dans ${delayText(retryAfter)}.`,
    retryable: true,
  };
  return {
    title: "La confirmation n’a pas abouti.",
    description: "Le service ne répond pas correctement. Réessayez dans un instant.",
    retryable: true,
  };
}
