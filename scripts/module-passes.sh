#!/usr/bin/env bash
# MAIR-1406: sourced by security_test.sh and performance_test.sh. Runs one pass per module of test-modules.json that
# TEST_MODULES selects (comma- or space-separated; unset, empty or `all`: every module, in a row), each on a fresh
# stack, and answers non-zero when any pass fails, naming the failed modules.
#
#   run_module_passes <zap|k6> <pass function>
#
# The pass function gets the module name as $1, runs in a subshell (stack_secrets.sh exports a fresh key pair per
# pass, and nothing leaks from one pass to the next) and answers the exit code of that pass.

# Prints the selected modules of a kind, one per line (scripts/test-modules.cjs select).
select_test_modules() {
  node "$(dirname "${BASH_SOURCE[0]}")/test-modules.cjs" select "$1"
}

run_module_passes() {
  local kind="$1" pass="$2" modules module code failed=()
  modules="$(select_test_modules "$kind")" || return 1
  if [ -z "$modules" ]; then
    echo "==> No $kind module selected (TEST_MODULES=${TEST_MODULES:-}): nothing to test."
    return 0
  fi
  echo "==> $kind modules: $(echo "$modules" | tr '\n' ' ')"
  for module in $modules; do
    echo "========================================"
    echo "==> [$module] $kind pass"
    echo "========================================"
    ( "$pass" "$module" )
    code=$?
    echo "==> [$module] exit code: $code"
    [ "$code" -eq 0 ] || failed+=("$module")
  done
  echo "----------------------------------------"
  if [ "${#failed[@]}" -gt 0 ]; then
    echo "Failed $kind module(s): ${failed[*]}"
    echo "----------------------------------------"
    return 1
  fi
  echo "Every $kind module passed."
  echo "----------------------------------------"
  return 0
}
