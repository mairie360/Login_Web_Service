/**
 * Content-Security-Policy violation reports (`report-to csp-endpoint` and `report-uri /api/csp-report` of the
 * policy set by the middleware, lib-components 3, MAIR-1307): received here, logged as one sanitized line each,
 * never forwarded to the authentication API. Same receiver as Mairie360_Web_Service.
 */
export { receiveCspReport as POST } from "../../../lib/csp-report";
