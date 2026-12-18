import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');

test('no page requires remote Google Fonts at runtime', () => {
  const sources = fs.readdirSync(new URL('src/', root), { recursive: true })
    .filter(file => /\.(css|js|jsx)$/.test(file)).map(file => 'src/' + file.replaceAll('\\', '/'));
  for (const file of ['index.html', ...sources]) {
    assert.doesNotMatch(read(file), /fonts\.(googleapis|gstatic)\.com/i, file);
  }
});

test('global typography ships valid local WOFF2 faces with their licenses', () => {
  assert.match(read('src/index.css'), /@import ["']\.\/shared\/styles\/typography\.css/);
  const css = read('src/shared/styles/typography.css');
  const faces = [...css.matchAll(/url\('\/(fonts\/([\w-]+)-latin-[\w-]+\.woff2)'\)/g)];
  assert.equal(faces.length, 6);
  for (const [, file, family] of faces) {
    const bytes = fs.readFileSync(new URL('public/' + file, root));
    assert.equal(bytes.toString('ascii', 0, 4), 'wOF2');
    assert.equal(bytes.readUInt32BE(8), bytes.length);
    assert.match(read(`public/fonts/${family}-OFL.txt`), /SIL Open Font License, Version 1\.1/);
  }
});
