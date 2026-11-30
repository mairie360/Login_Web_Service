// Accepted versions for the @mairie360/auth-api-openapi contract package.
//
// - `X.Y.Z`: release published by semantic-release.
// - `0.0.0-dev-<sha7>`: package published by the CICD Release Dev job for each commit of the API's `main`.
// - `0.0.0-staging.<sha7>`: the same commit once released on staging.
// The stacks do not run the image built from that commit: they run the API image of the stage under
// test, `${UPSTREAM_TAG:-dev}`, so the package is only bumped when the code needs it.
const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;
const PRERELEASE_VERSION = /^0\.0\.0-(dev-|staging\.)[0-9a-f]{7}$/;

export function isAcceptedContractVersion(version) {
  return typeof version === 'string' && (RELEASE_VERSION.test(version) || PRERELEASE_VERSION.test(version));
}
