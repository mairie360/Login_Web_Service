// MAIR-1389: the answers of the simulated authentication API (mock-auth-api.mjs) for the version comparison with
// the artifact « Login Mairie360 ». A scenario lists, per `METHOD /contract/template`, the answer of that route:
// { status, body } (JSON, the shapes of @mairie360/auth-api-openapi) or { status, text } (the API's plain-text
// refusals, which the contract does not type). A route a scenario does not list takes `default`, then the smallest
// contract answer. tests/design-match-dataset.test.cjs validates every JSON success answer against the contract.

const LOGIN = 'POST /api/v1/auth/login';
const POLICY = { totp_allowed: true, passkey_allowed: true, backup_codes_allowed: true };

export const scenarios = {
  default: {
    answers: {
      // The sign-in screen asks for a passkey challenge on load: the mairie accepts passkeys, as in the artifact.
      'POST /api/v1/auth/passkey/options': { status: 200, body: { id: 'design-match-ceremony', options: { publicKey: { challenge: 'ZGVzaWduLW1hdGNo', timeout: 60000, rpId: '127.0.0.1', userVerification: 'required' } } } },
      'POST /api/v1/auth/forgot_password': { status: 204 },
      [LOGIN]: { status: 401, text: 'Invalid credentials' },
    },
  },
  // « Identifiants incorrects. » (artifact screen 02).
  refused: { answers: { [LOGIN]: { status: 401, text: 'Invalid credentials' } } },
  // « Service de connexion indisponible » (screen 15).
  unavailable: { answers: { [LOGIN]: { status: 503, text: 'Service unavailable' } } },
  // First connection: a new password is required (screen 04).
  'first-connection': { answers: { [LOGIN]: { status: 412, body: { token: '00000000-0000-4000-8000-000000000001' } } } },
  // Second factor: the code of the application (screen 20).
  'two-factor': { answers: { [LOGIN]: { status: 202, body: { status: '2fa_required', token: 'design-match-login-token' } } } },
  // Mandatory second factor, none enrolled: choice of the method (screen 30).
  'setup-required': { answers: { [LOGIN]: { status: 202, body: { status: '2fa_setup_required', token: 'design-match-setup-token', policy: POLICY } } } },
};
