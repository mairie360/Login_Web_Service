// Accepted versions for the @mairie360/auth-api-openapi contract package.
//
// - `X.Y.Z`: release published by semantic-release.
// - `0.0.0-dev-<sha7>`: package published by the CICD Release Dev job for each commit of the API's `main`.
// - `0.0.0-staging.<sha7>`: the same commit once released on staging.
// - `X.Y.Z-dev.N` / `X.Y.Z-rc.N`: the packages mairie360/CICD v6 publishes for a commit of the API's `main` and
//   for the same commit once on staging.
// - `0.0.0-pr-<n>-<sha7>`: preview of an open pull request of the API (MAIR-1244, dist-tag `pr`), so that a
//   front pull request can be tested against a contract change before the API merges it. The `contract_pins`
//   check of mairie360/CICD fails while such a pin remains: replace it by the `0.0.0-dev-<sha7>` of the merge
//   commit before merging.
// The stacks do not run the image built from that commit: they run the API image of the stage under
// test, `${UPSTREAM_TAG:-dev}`, so the package is only bumped when the code needs it.
const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;
const PRERELEASE_VERSION = /^0\.0\.0-(dev-|staging\.)[0-9a-f]{7}$/;
const NUMBERED_PRERELEASE_VERSION = /^\d+\.\d+\.\d+-(dev|rc)\.\d+$/;
const PREVIEW_VERSION = /^0\.0\.0-pr-[1-9]\d*-[0-9a-f]{7}$/;

export function isAcceptedContractVersion(version) {
  return typeof version === 'string' && (RELEASE_VERSION.test(version) || PRERELEASE_VERSION.test(version) || NUMBERED_PRERELEASE_VERSION.test(version) || PREVIEW_VERSION.test(version));
}
