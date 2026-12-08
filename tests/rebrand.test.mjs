import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rebrand, replaceName, setPrimaryColor, parseArgs } from '../tools/rebrand.mjs';

const quiet = () => {};

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rebrand-'));
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  put('frontend/src/App.jsx', `const title = 'Welcome to StayHaven';\nexport const isStayHavenBooking = (b) => b.source === 'stayhaven';\nconst tip = "Line\\nStayHaven";\n`);
  put('frontend/index.html', '<title>StayHaven</title>');
  put('frontend/src/index.css', ':root {\n  --color-primary: #10b981;\n  --color-primary-hover: #059669;\n}\n.dark {\n  --color-primary: #34d399;\n}\n');
  put('frontend/public/manifest.webmanifest', JSON.stringify({ name: 'StayHaven - Hotels', short_name: 'StayHaven' }));
  fs.mkdirSync(path.join(root, 'frontend/public/icons'), { recursive: true });
  put('backend/mail.js', 'const from = "StayHaven";\nconst db = "stayhaven_demo";\n');
  put('backend/node_modules/lib/x.js', 'StayHaven');
  return root;
}

test('changes only the whole word, keeps code names and lowercase values', () => {
  const root = fixture();
  rebrand({ root, name: "Bob's Inns", short: 'Bob', apply: true }, quiet);
  const app = fs.readFileSync(path.join(root, 'frontend/src/App.jsx'), 'utf8');
  assert.match(app, /'Welcome to Bob’s Inns'/, 'apostrophe becomes the typographic one');
  assert.match(app, /isStayHavenBooking/);
  assert.match(app, /'stayhaven'/);
  assert.match(app, /Line\\nBob’s Inns/);
  assert.equal(fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8'), '<title>Bob’s Inns</title>');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'frontend/public/manifest.webmanifest'), 'utf8'));
  assert.deepEqual(manifest, { name: 'Bob’s Inns - Hotels', short_name: 'Bob' });
  const mail = fs.readFileSync(path.join(root, 'backend/mail.js'), 'utf8');
  assert.match(mail, /"Bob’s Inns"/);
  assert.match(mail, /stayhaven_demo/);
  assert.equal(fs.readFileSync(path.join(root, 'backend/node_modules/lib/x.js'), 'utf8'), 'StayHaven', 'dependencies untouched');
  // the changed JS still parses
  assert.doesNotThrow(() => new Function(app.replace(/^export /gm, '')));
});

test('preview writes nothing', () => {
  const root = fixture();
  const before = fs.readFileSync(path.join(root, 'frontend/src/App.jsx'), 'utf8');
  const { total } = rebrand({ root, name: 'Other' }, quiet);
  assert.ok(total > 0);
  assert.equal(fs.readFileSync(path.join(root, 'frontend/src/App.jsx'), 'utf8'), before);
});

test('colour changes the light theme only, with a darker hover', () => {
  const { css, changed } = setPrimaryColor(':root{--color-primary: #10b981;--color-primary-hover: #059669;}.dark{--color-primary: #34d399;}', '#2563EB');
  assert.equal(changed, 2);
  assert.match(css, /:root\{--color-primary: #2563eb;--color-primary-hover: #[0-9a-f]{6};\}/);
  assert.match(css, /\.dark\{--color-primary: #34d399;\}/);
  assert.throws(() => setPrimaryColor('--color-primary: #fff', 'blue'), /hex colour/);
});

test('rename twice with --from', () => {
  const root = fixture();
  rebrand({ root, name: 'First', apply: true }, quiet);
  rebrand({ root, name: 'Second', from: 'First', apply: true }, quiet);
  assert.equal(fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8'), '<title>Second</title>');
});

test('logo must be a PNG; options are checked', () => {
  const root = fixture();
  const notPng = path.join(root, 'logo.jpg');
  fs.writeFileSync(notPng, 'not an image');
  assert.throws(() => rebrand({ root, name: 'X', logo: notPng }, quiet), /PNG/);
  assert.throws(() => parseArgs(['--name']), /needs a value/);
  assert.throws(() => parseArgs(['--bogus']), /Unknown option/);
  assert.throws(() => rebrand({ root, name: 'A <b>' }, quiet), /can't contain/);
  assert.equal(replaceName('StayHavenX StayHaven', 'a.md', 'StayHaven', 'Y').text, 'StayHavenX Y');
});
