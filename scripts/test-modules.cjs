#!/usr/bin/env node
'use strict';

// MAIR-1406: the modules of the ZAP and k6 passes, read from test-modules.json (the single source of truth, also
// read by .zap/module-hooks.py and load-test.js). Plain Node, no dependency: the promotion runs it before `npm ci`.
//
//   node scripts/test-modules.cjs list <zap|k6>     every module of that kind, one per line
//   node scripts/test-modules.cjs select <zap|k6>   the modules TEST_MODULES names (unset, empty or `all`: every one)
//
// Only module names go to stdout; errors go to stderr with a non-zero exit code.

const fs = require('node:fs');
const path = require('node:path');

const KINDS = ['zap', 'k6'];
const NAME = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULT_FILE = path.join(__dirname, '..', 'test-modules.json');

function loadModules(file = DEFAULT_FILE) {
  const { modules } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!modules || typeof modules !== 'object') throw new Error(`${file} has no "modules" object`);
  for (const name of Object.keys(modules)) {
    if (!NAME.test(name) || name === 'all') throw new Error(`${file}: invalid module name ${JSON.stringify(name)}`);
  }
  return modules;
}

function checkKind(kind) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind ${JSON.stringify(kind)}: expected ${KINDS.join(' or ')}`);
}

/** Every module taking part in `kind`, in file order. */
function listModules(kind, modules = loadModules()) {
  checkKind(kind);
  return Object.keys(modules).filter((name) => modules[name][kind]);
}

/**
 * The modules `requested` (TEST_MODULES: comma- or space-separated) selects for `kind`, in file order. A module of
 * the file that has no pass of that kind (e.g. `legal` for k6) selects nothing; a name the file does not know throws,
 * so a typo never passes green.
 */
function selectModules(kind, requested, modules = loadModules()) {
  const known = listModules(kind, modules);
  const names = String(requested ?? '').split(/[\s,]+/).filter(Boolean);
  // Every name but `all` is checked first: `all,signin` must fail on the typo, not start every module.
  const unknown = names.filter((name) => name !== 'all' && !Object.hasOwn(modules, name));
  if (unknown.length) {
    throw new Error(`TEST_MODULES names unknown module(s): ${unknown.join(', ')} (known: ${Object.keys(modules).join(', ')})`);
  }
  if (names.length === 0 || names.includes('all')) return known;
  return known.filter((name) => names.includes(name));
}

function main(argv, env = process.env, out = process.stdout, err = process.stderr) {
  const [command, kind] = argv;
  try {
    let modules;
    if (command === 'list') modules = listModules(kind);
    else if (command === 'select') modules = selectModules(kind, env.TEST_MODULES);
    else throw new Error('usage: test-modules.cjs <list|select> <zap|k6>');
    if (modules.length) out.write(`${modules.join('\n')}\n`);
    return 0;
  } catch (error) {
    err.write(`test-modules: ${error.message}\n`);
    return 2;
  }
}

module.exports = { KINDS, loadModules, listModules, selectModules, main };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
