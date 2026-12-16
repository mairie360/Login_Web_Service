#!/usr/bin/env bash

COMPOSE_FILE="docker-compose-security.yml"
SERVICE_NAME="security-scan"

# MAIR-1406: one ZAP pass per module of test-modules.json (sign-in, recovery, legal), each on a fresh stack;
# TEST_MODULES picks some of them (unset, empty or `all`: every module, in a row). The promotion of
# mairie360/CICD runs one job per module (scripts/test-modules.sh zap).
# shellcheck source=scripts/module-passes.sh
source ./scripts/module-passes.sh || exit 1

zap_pass() {
  local module="$1"
  # .zap/module-hooks.py reads ZAP_MODULE: it scans only the pages and routes of that module.
  export ZAP_MODULE="$module"

  # Fresh Ed25519 key pair for this pass (MAIR-680): the authentication API signs the session JWTs with it, the
  # other services only get the public key; ACCESS_TOKEN (sub=2, 4 hours) is signed like the API signs it.
  # Nothing is committed.
  # shellcheck source=stack_secrets.sh
  source ./stack_secrets.sh || return 1

  echo "==> [$module] [1/4] Starting the stack and the ZAP scan..."
  # TARGET_IMAGE (CI, MAIR-516): test the published front image instead of rebuilding it here.
  # `up --build` would rebuild and retag it locally, so the build is skipped and the image pulled.
  if [ -n "${TARGET_IMAGE:-}" ]; then
    echo "Image under test: $TARGET_IMAGE (no local build)."
    docker compose -f "$COMPOSE_FILE" up -d --no-build
  else
    docker compose -f "$COMPOSE_FILE" up -d --build
  fi
  local up_exit_code=$?

  echo "==> [$module] [2/4] Waiting for the end of the security scan..."
  docker compose -f "$COMPOSE_FILE" wait "$SERVICE_NAME"
  local exit_code=$?
  # `compose wait` answers 0 when the service never started (a dependency failed at `up`):
  # the run is then a failure, not a pass without findings.
  if [ "$up_exit_code" -ne 0 ]; then
    echo "The stack did not start (docker compose up failed with code $up_exit_code): the service logs follow."
    docker compose -f "$COMPOSE_FILE" logs --no-color | grep -vE 'Running Changeset' | tail -60
    exit_code=1
  fi

  echo "==> [$module] [3/4] Report (logs)..."
  docker compose -f "$COMPOSE_FILE" logs "$SERVICE_NAME"

  echo "==> [$module] [4/4] Removing the containers..."
  if ! docker compose -f "$COMPOSE_FILE" down -v; then
    module_stack_left
    exit_code=1
  fi

  return "$exit_code"
}

run_module_passes zap zap_pass
EXIT_CODE=$?

echo "Final exit code: $EXIT_CODE"
exit $EXIT_CODE
