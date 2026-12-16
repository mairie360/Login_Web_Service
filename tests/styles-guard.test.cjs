// MAIR-1389 (epic MAIR-1386): the typography and the native controls belong to @mairie360/lib-components. A sheet
// of the front that sets its own font, a size in pixels or a rule on a bare element (html, body, a heading, a
// control) drifts from the artifact « Login Mairie360 » without anyone seeing it. This guard reads every sheet under
// src/ (same rules as Mairie360_Web_Service, MAIR-1388); an exception names its selector and why it cannot go.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const postcss = createRequire(require.resolve('next/package.json'))('postcss');

const root = path.join(__dirname, '..');
const sheets = readdirSync(path.join(root, 'src'), { recursive: true })
  .filter(name => String(name).endsWith('.css')).map(name => `src/${String(name).split(path.sep).join('/')}`).sort();
const BASE_SHEET = 'src/app/globals.css';

// Elements whose look is the lib's (or the document's, for html and body).
const GUARDED = new Set(['html', 'body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'input', 'button', 'select', 'textarea']);

// Justified exceptions: `file` + exact selector (whitespace collapsed) + why it cannot be a class of the front.
const EXCEPTIONS = [
  { file: BASE_SHEET, selector: 'html', reason: 'base sheet of the document: the root size the artifacts use (MAIR-1261)' },
  { file: BASE_SHEET, selector: 'html:has(body.mairie-ui)', reason: 'same root size against the 17 px of lib-components <= 2.15 (MAIR-1387)' },
  { file: BASE_SHEET, selector: 'body', reason: 'base sheet of the document: its font and colours' },
];

const collapse = text => text.replace(/\s+/g, ' ').trim();

/** Splits a selector on its combinators (outside parentheses and brackets). */
function compounds(selector) {
  const parts = []; let depth = 0; let current = '';
  for (const char of selector) {
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth -= 1;
    if (depth === 0 && /[\s>+~]/.test(char)) { if (current) parts.push(current); current = ''; continue; }
    current += char;
  }
  if (current) parts.push(current);
  return parts;
}

/** The bare elements a compound selects: its own tag, or the tags listed in its :is() / :where(), without a
 * class, an id or an attribute to anchor them. */
function bareElements(compound) {
  const anchored = /[.#[]/.test(compound.replace(/:(?:is|where|not|has)\([^)]*\)/g, ''));
  if (anchored) return [];
  const own = /^([a-z][a-z0-9]*)/i.exec(compound);
  const listed = [...compound.matchAll(/:(?:is|where)\(([^)]*)\)/g)]
    .flatMap(match => match[1].split(',').map(item => item.trim()))
    .filter(item => /^[a-z][a-z0-9]*$/i.test(item));
  return [...(own ? [own[1]] : []), ...listed].map(name => name.toLowerCase()).filter(name => GUARDED.has(name));
}

function findings(file) {
  const css = readFileSync(path.join(root, file), 'utf8');
  const out = [];
  postcss.parse(css, { from: file }).walkRules(rule => {
    if (rule.parent?.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return;
    for (const raw of rule.selectors) {
      const selector = collapse(raw);
      const excepted = EXCEPTIONS.some(item => item.file === file && item.selector === selector);
      const subject = compounds(selector).at(-1) ?? '';
      const elements = bareElements(subject);
      if (elements.length && !excepted) out.push(`${file}: « ${selector} » styles the bare element ${elements.join(', ')}`);
      if (file === BASE_SHEET && excepted) continue;
      rule.walkDecls(declaration => {
        if (declaration.prop === 'font-family' || (declaration.prop === 'font' && !/^inherit$/i.test(declaration.value))) {
          out.push(`${file}: « ${selector} » sets its own font (${declaration.value})`);
        }
        if (declaration.prop === 'font-size' && /-?\d*\.?\d+px/.test(declaration.value)) {
          out.push(`${file}: « ${selector} » sets a size in pixels (${declaration.value}): use a --mairie-text-* token`);
        }
      });
    }
  });
  return out;
}

test('MAIR-1389 the sheets of the front set no font, no size in pixels and no rule on a bare element', () => {
  assert.ok(sheets.includes(BASE_SHEET), `found ${sheets.join(', ')}`);
  assert.deepEqual(sheets.flatMap(findings), []);
});

test('MAIR-1389 every exception still matches a rule', () => {
  for (const exception of EXCEPTIONS) {
    let found = false;
    postcss.parse(readFileSync(path.join(root, exception.file), 'utf8')).walkRules(rule => {
      if (rule.selectors.some(selector => collapse(selector) === exception.selector)) found = true;
    });
    assert.ok(found, `${exception.file}: « ${exception.selector} » is listed but no longer exists: remove the exception`);
  }
});

test('MAIR-1389 the guard refuses what it is meant to refuse', () => {
  assert.deepEqual(bareElements('input'), ['input']);
  assert.deepEqual(bareElements(':where(h1, h2, p)'), ['h1', 'h2']);
  assert.deepEqual(bareElements('main.login-page'), []);
  assert.deepEqual(compounds('body.mairie-ui main.login-page'), ['body.mairie-ui', 'main.login-page']);
});
