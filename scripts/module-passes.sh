#!/usr/bin/env bash
# MAIR-1406: sourced by security_test.sh and performance_test.sh. Runs one pass per module of test-modules.json that
# TEST_MODULES selects (comma- or space-separated; unset, empty or `all`: every module, in a row), each on a fresh
# stack, and answers non-zero when any pass fails, naming the failed modules.
#
#   run_module_passes <zap|k6> <pass function>
#
# The pass function gets the module name as $1, runs in a subshell (stack_secrets.sh exports a fresh key pair per
# pass, and nothing leaks from one pass to the next) and answers the exit code of that pass. When it cannot remove
# its stack it calls `module_stack_left`: the pass fails and no other module starts on the stack left behind.

# Called by a pass whose `docker compose down -v` failed.
module_stack_left() {
  echo "The stack of this module could not be removed: no other module starts on it."
  : > "${MODULE_PASSES_STACK_LEFT:?run_module_passes sets it}"
}

# Prints the selected modules of a kind, one per line (scripts/test-modules.cjs select).
select_test_modules() {
  node "$(dirname "${BASH_SOURCE[0]}")/test-modules.cjs" select "$1"
}

run_module_passes() {
  local kind="$1" pass="$2" modules module code failed=() skipped=()
  local state_dir stack_left
  modules="$(select_test_modules "$kind")" || return 1
  if [ -z "$modules" ]; then
    echo "==> No $kind module selected (TEST_MODULES=${TEST_MODULES:-}): nothing to test."
    return 0
  fi
  # A private directory, created before any pass: the marker of a stack left behind can always be written there.
  state_dir="$(mktemp -d)" || { echo "Cannot create a temporary directory (TMPDIR=${TMPDIR:-}): no $kind pass is run."; return 1; }
  stack_left="$state_dir/stack-left"
  export MODULE_PASSES_STACK_LEFT="$stack_left"
  echo "==> $kind modules: $(echo "$modules" | tr '\n' ' ')"
  for module in $modules; do
    if [ -e "$stack_left" ]; then
      skipped+=("$module")
      continue
    fi
    echo "========================================"
    echo "==> [$module] $kind pass"
    echo "========================================"
    ( "$pass" "$module" )
    code=$?
    [ ! -e "$stack_left" ] || [ "$code" -ne 0 ] || code=1
    echo "==> [$module] exit code: $code"
    [ "$code" -eq 0 ] || failed+=("$module")
  done
  rm -rf "$state_dir"
  echo "----------------------------------------"
  [ "${#skipped[@]}" -eq 0 ] || echo "Not run, a stack was left behind: ${skipped[*]}"
  if [ "${#failed[@]}" -gt 0 ] || [ "${#skipped[@]}" -gt 0 ]; then
    echo "Failed $kind module(s): ${failed[*]}"
    echo "----------------------------------------"
    return 1
  fi
  echo "Every $kind module passed."
  echo "----------------------------------------"
  return 0
}
