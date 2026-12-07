/** Login's handoff route towards `redirectUrl`: the front receives a session of its own (the cookies are host-only). */
export function sessionHandoffPath(redirectUrl: string): string {
  return `/api/auth/handoff?${new URLSearchParams({ redirect: redirectUrl }).toString()}`;
}
