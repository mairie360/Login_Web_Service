#!/usr/bin/env bash
# MAIR-1406: prints the modules of the ZAP (`zap`) or k6 (`k6`) passes, one name per line, for the staging
# promotion of mairie360/CICD, which runs one matrix job per module with TEST_MODULES=<module>. The list comes from
# test-modules.json, the file security_test.sh and performance_test.sh loop over. Needs node only (no npm ci).
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: scripts/test-modules.sh <zap|k6>" >&2
  exit 2
fi

exec node "$(dirname "${BASH_SOURCE[0]}")/test-modules.cjs" list "$1"
