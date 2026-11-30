import contract from '../../contracts/openapi.json';

/**
 * The only routes of the authentication API the catch-all relays as they are: its probes. Every route that opens,
 * renews or ends a session answers the tokens in a header or a body, so the browser never reaches it directly: it
 * goes through the `src/app/api/` handlers, which keep the tokens in HttpOnly cookies. Everything else of the
 * contract answers 404 here.
 */
const RELAYED_EXACT = ['/health', '/ready'];

export function isRelayedPath(template: string) {
  return RELAYED_EXACT.includes(template);
}

/** The published paths the catch-all relays: the contract filtered by `isRelayedPath`. */
export const relayedPaths = Object.fromEntries(Object.entries(contract.paths).filter(([template]) => isRelayedPath(template))) as Partial<typeof contract.paths>;
