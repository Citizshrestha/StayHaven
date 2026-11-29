import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The icon font is trimmed to the icons in use. A new icon name that isn't in
// it would show as a word, so fail here and say how to rebuild.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'scripts', 'material-symbols');
const allNames = new Set(fs.readFileSync(path.join(dir, 'all-names.txt'), 'utf8').split(/\s+/).filter(Boolean));
const included = new Set(JSON.parse(fs.readFileSync(path.join(dir, 'included.json'), 'utf8')));
// Published names plus aliases the font also knows (found by build.py).
for (const name of included) allNames.add(name);

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(d, e.name);
  if (e.isDirectory()) return walk(p);
  return /\.jsx?$/.test(e.name) ? [p] : [];
});

test('every Material Symbols icon used in the code is in the shipped font', () => {
  const missing = new Set();
  for (const file of walk(path.join(root, 'src'))) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('material-symbols') && !file.includes(`${path.sep}superadmin${path.sep}`)) continue;
    // Property names (row.notes, { notes: ... }) are data fields, never icons.
    for (const word of text.match(/(?<![.\w])[a-z0-9_]+(?![\w]|\s*:(?!:))/g) || []) {
      if (allNames.has(word) && !included.has(word)) missing.add(`${word} (${path.relative(root, file)})`);
    }
  }
  assert.deepEqual([...missing], [], 'Rebuild the icon font: see scripts/material-symbols/README.md');
});

test('the icon font is served from the app, not Google Fonts', () => {
  const css = walk(path.join(root, 'src')).length && fs.readdirSync(path.join(root, 'src'), { recursive: true })
    .filter((f) => String(f).endsWith('.css'))
    .map((f) => fs.readFileSync(path.join(root, 'src', String(f)), 'utf8'))
    .join('\n');
  assert.ok(!/fonts\.googleapis\.com\/css2\?family=Material\+Symbols/.test(css));
  assert.ok(fs.statSync(path.join(root, 'src', 'shared', 'styles', 'fonts', 'material-symbols-outlined.woff2')).size < 100_000);
});
