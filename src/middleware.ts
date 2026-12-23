import { NextRequest, NextResponse } from "next/server";
import {
  buildContentSecurityPolicy,
  buildReportingEndpoints,
  createNonce,
  NONCE_REQUEST_HEADER,
} from "@mairie360/lib-components/shared";

// Pages whose URL can carry a one-time token: never cached, no Referer.
const TOKEN_PAGES = ["/reset-password", "/forgot-password", "/confirm-email"];

// La page de connexion est publique : pas de garde d'authentification ici.
// Le middleware pose uniquement une Content-Security-Policy avec un nonce par
// requête. Next.js lit la CSP de la requête pour poser le nonce sur ses propres
// scripts : les pages doivent donc être rendues à la demande (voir src/app/layout.tsx).
export function middleware(request: NextRequest) {
  const nonce = createNonce();
  const contentSecurityPolicy = buildContentSecurityPolicy(
    nonce,
    process.env.NODE_ENV === "development",
  );
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(NONCE_REQUEST_HEADER, nonce);
  requestHeaders.set("Content-Security-Policy", contentSecurityPolicy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", contentSecurityPolicy);
  // lib-components 3 (MAIR-1307): the policy reports its violations to /api/csp-report (report-to csp-endpoint).
  response.headers.set("Reporting-Endpoints", buildReportingEndpoints());
  if (TOKEN_PAGES.includes(request.nextUrl.pathname)) {
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Cache-Control", "no-store");
  }

  return response;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
