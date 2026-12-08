#!/usr/bin/env node
/**
 * Rebrand the app in one step: the product name everywhere guests and staff
 * see it (pages, emails, PDFs, the installable app, browser tab), and
 * optionally the main colour and the logo.
 *
 *   node tools/rebrand.mjs --name "Himalaya Stays"                       # preview only
 *   node tools/rebrand.mjs --name "Himalaya Stays" --apply               # change the files
 *   node tools/rebrand.mjs --name "Himalaya Stays" --short "Himalaya" \
 *        --color "#2563eb" --logo ./my-logo.png --apply
 *
 * What it changes
 *   - The word "StayHaven" (exactly, as a whole word) in frontend, backend,
 *     docs and tests. Code names such as `isStayHavenBooking`, lowercase
 *     values such as `stayhaven.test` demo emails, database names and storage
 *     keys are left alone, so nothing breaks.
 *   - frontend/public/manifest.webmanifest: name and short_name.
 *   - --color: the main colour (--color-primary) in frontend/src/index.css,
 *     light theme, with a darker hover shade worked out from it.
 *   - --logo: copies a PNG to frontend/public/logo.png and the app icons
 *     (frontend/public/icons/*.png). Use a square PNG of at least 512×512.
 *
 * Run it once on a clean checkout, then `npm run check`, then commit.
 * Running it again with another name works too: pass the current name with
 * --from "Old Name".
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEXT = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.css', '.html', '.md', '.json', '.webmanifest', '.txt', '.yml', '.yaml', '.ejs', '.hbs']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'coverage', '.vite', 'uploads']);
const SKIP_FILES = new Set(['package-lock.json']);
const AREAS = ['frontend/src', 'frontend/index.html', 'frontend/public', 'frontend/tests', 'backend', 'docs', 'tests', 'README.md', 'INSTALL.md', 'package.json', 'frontend/package.json', 'backend/package.json'];

export function parseArgs(argv) {
  const out = { apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (['--name', '--short', '--color', '--logo', '--from', '--root'].includes(a)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${a} needs a value`);
      out[a.slice(2)] = value;
      i += 1;
    } else throw new Error(`Unknown option ${a}`);
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The old name as a whole word. "\nStayHaven" inside a string still counts
// (the "n" belongs to the escape), "isStayHavenBooking" does not.
export function nameRegex(from) {
  return new RegExp(`(^|\\\\n|[^A-Za-z0-9_$])${escapeRe(from)}(?![A-Za-z0-9_$])`, 'g');
}

// The name lands in JS strings, JSX text, HTML, JSON and emails. Rather than
// escape it differently for each, allow only characters that are safe in all
// of them; a typed apostrophe becomes the typographic one (Bob’s Inns).
export function cleanName(raw) {
  const name = String(raw || '').trim().replace(/'/g, '\u2019').replace(/\s+/g, ' ');
  if (/["`\\<>{}$]/.test(name)) throw new Error('The name can\'t contain " ` \\ < > { } or $');
  return name;
}

function safeFor(file, name) {
  return path.extname(file) === '.html' ? name.replace(/&/g, '&amp;') : name;
}

export function replaceName(text, file, from, to) {
  const re = nameRegex(from);
  let count = 0;
  const next = text.replace(re, (_, lead) => { count += 1; return `${lead}${safeFor(file, to)}`; });
  return { text: next, count };
}

function* walk(abs) {
  if (!fs.existsSync(abs)) return;
  const st = fs.statSync(abs);
  if (st.isFile()) { yield abs; return; }
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(path.join(abs, entry.name));
    } else if (entry.isFile()) yield path.join(abs, entry.name);
  }
}

export function darker(hex, amount = 0.15) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error('--color must be a hex colour such as #2563eb');
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c * (1 - amount)));
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

export function setPrimaryColor(css, hex) {
  if (!/^#?[0-9a-f]{6}$/i.test(String(hex).trim())) throw new Error('--color must be a hex colour such as #2563eb');
  const color = `#${hex.trim().replace('#', '').toLowerCase()}`;
  let done = 0;
  // Only the first (light theme) block; the dark theme keeps its lighter shade.
  const out = css
    .replace(/(--color-primary:\s*)#[0-9a-fA-F]{3,8}/, (_, k) => { done += 1; return `${k}${color}`; })
    .replace(/(--color-primary-hover:\s*)#[0-9a-fA-F]{3,8}/, (_, k) => { done += 1; return `${k}${darker(color)}`; });
  return { css: out, changed: done };
}

export function rebrand(opts, log = console.log) {
  const root = path.resolve(opts.root || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const from = opts.from || 'StayHaven';
  const name = cleanName(opts.name);
  if (!name) throw new Error('Give the new name: --name "Your Brand"');
  if (name.length > 60) throw new Error('Keep the name under 60 characters');
  const short = cleanName(opts.short || name).slice(0, 30);
  const changes = [];

  const seen = new Set();
  for (const area of AREAS) {
    for (const file of walk(path.join(root, area))) {
      if (seen.has(file)) continue;
      seen.add(file);
      if (!TEXT.has(path.extname(file)) || SKIP_FILES.has(path.basename(file))) continue;
      if (file.endsWith(path.join('tools', 'rebrand.mjs'))) continue;
      const text = fs.readFileSync(file, 'utf8');
      let { text: next, count } = replaceName(text, file, from, name);
      if (file.endsWith('manifest.webmanifest')) {
        const json = JSON.parse(next);
        if (json.short_name !== short) { json.short_name = short; count += 1; }
        next = `${JSON.stringify(json, null, 2)}\n`;
      }
      if (count > 0 && next !== text) {
        changes.push({ file: path.relative(root, file), count });
        if (opts.apply) fs.writeFileSync(file, next);
      }
    }
  }

  if (opts.color) {
    const cssFile = path.join(root, 'frontend/src/index.css');
    const { css, changed } = setPrimaryColor(fs.readFileSync(cssFile, 'utf8'), opts.color);
    if (!changed) throw new Error('Could not find --color-primary in frontend/src/index.css');
    changes.push({ file: 'frontend/src/index.css (main colour)', count: changed });
    if (opts.apply) fs.writeFileSync(cssFile, css);
  }

  if (opts.logo) {
    const src = path.resolve(opts.logo);
    const buf = fs.readFileSync(src);
    if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('--logo must be a PNG file');
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width < 512 || height < 512 || width !== height) log(`  Note: the logo is ${width}×${height}. A square PNG of at least 512×512 looks best as an app icon.`);
    const targets = ['frontend/public/logo.png', ...fs.readdirSync(path.join(root, 'frontend/public/icons')).filter((f) => f.endsWith('.png')).map((f) => `frontend/public/icons/${f}`)];
    for (const t of targets) {
      changes.push({ file: `${t} (logo)`, count: 1 });
      if (opts.apply) fs.copyFileSync(src, path.join(root, t));
    }
  }

  const total = changes.reduce((s, c) => s + c.count, 0);
  log(`${opts.apply ? 'Changed' : 'Would change'} ${total} place(s) in ${changes.length} file(s): "${from}" → "${name}"${short !== name ? ` (short name "${short}")` : ''}`);
  for (const c of changes) log(`  ${c.file}: ${c.count}`);
  if (!opts.apply) log('\nNothing was written. Add --apply to make these changes.');
  else log('\nDone. Next: npm run check, look through the site, then commit.');
  return { changes, total };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help || !opts.name) {
      console.log('Usage: node tools/rebrand.mjs --name "Your Brand" [--short "Short"] [--color "#2563eb"] [--logo logo.png] [--from "StayHaven"] [--apply]');
      process.exit(opts.help ? 0 : 1);
    }
    rebrand(opts);
  } catch (err) {
    console.error(`rebrand: ${err.message}`);
    process.exit(1);
  }
}
