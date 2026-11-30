import process from 'node:process';
import console from 'node:console';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { PACKAGE_NAME, buildOrvalOpenApi, resolveOrvalPackage } from './orval-contract.mjs';
import { isAcceptedContractVersion } from './contract-version.mjs';

// The only contract this front uses is the authentication API's, published in @mairie360/auth-api-openapi
// and pinned to an exact version (release X.Y.Z, or the dev/staging package of a commit of the API's main,
// see contract-version.mjs). contracts/openapi.json is its committed reconstruction (read by the proxy at
// build time and by the tests); it is never copied from a checkout of the API.
//   --sync   (alias --generate): rebuilds contracts/openapi.json from the installed package
//   --check: fails when the version is not exact, when the installed package differs from package.json,
//            when a BFF contract package is present or when contracts/openapi.json is stale

const mode = process.argv[2] ?? '--check';
const spec = resolve('contracts/openapi.json');

function checkPinnedPackage() {
  const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  const pinned = dependencies[PACKAGE_NAME] ?? devDependencies[PACKAGE_NAME];
  if (!pinned) throw new Error(`${PACKAGE_NAME} must be a dependency of package.json.`);
  if (!isAcceptedContractVersion(pinned)) throw new Error(`${PACKAGE_NAME} must be pinned to an exact published version (X.Y.Z, 0.0.0-dev-<sha7> or 0.0.0-staging.<sha7>), found "${pinned}".`);
  const bffPackages = Object.keys({ ...dependencies, ...devDependencies }).filter((name) => /^@mairie360\/bff-.*-openapi$/.test(name));
  if (bffPackages.length !== 0) throw new Error(`This front has no BFF: remove ${bffPackages.join(', ')}.`);
  const installed = resolveOrvalPackage().version;
  if (installed !== pinned) throw new Error(`${PACKAGE_NAME}@${installed} is installed but package.json pins ${pinned}: run npm ci.`);
  return pinned;
}

const version = checkPinnedPackage();
const expected = `${JSON.stringify(buildOrvalOpenApi(), null, 2)}\n`;

if (mode === '--sync' || mode === '--generate') {
  mkdirSync(resolve('contracts'), { recursive: true });
  writeFileSync(spec, expected);
  console.log(`contracts/openapi.json rebuilt from ${PACKAGE_NAME}@${version}.`);
} else if (mode === '--check') {
  if (!existsSync(spec) || readFileSync(spec, 'utf8') !== expected) {
    throw new Error(`contracts/openapi.json does not match ${PACKAGE_NAME}@${version}. Run npm run contracts:sync.`);
  }
  console.log(`contracts/openapi.json matches ${PACKAGE_NAME}@${version}.`);
} else {
  throw new Error(`Unknown mode: ${mode} (--sync, --generate or --check).`);
}
