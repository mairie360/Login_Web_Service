/**
 * Content-Security-Policy violation reports (`report-to csp-endpoint` of the policy set by the middleware and its
 * `Reporting-Endpoints` header, lib-components 3, MAIR-1307; the `report-uri` shape is still accepted): received here, logged as one sanitized line each,
 * never forwarded to the authentication API. Same receiver as Mairie360_Web_Service.
 */
export { receiveCspReport as POST } from "../../../lib/csp-report";
