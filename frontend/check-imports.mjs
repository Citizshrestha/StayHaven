import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';

const root = resolve('src');
const files = [];
const walk = (d) => {
  for (const e of readdirSync(d)) {
    const p = join(d, e);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(jsx?|mjs)$/.test(e)) files.push(p);
  }
};
walk(root);

const exts = ['', '.js', '.jsx', '.mjs', '.css', '/index.js', '/index.jsx'];
let broken = 0;
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  const re = /(?:import\s[^'"]*?from\s*|import\s*\(\s*|require\s*\(\s*)['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    const spec = m[1];
    const base = resolve(dirname(f), spec);
    if (!exts.some((e) => existsSync(base + e))) {
      console.log(`${f.replace(root, 'src')}: ${spec}`);
      broken++;
    }
  }
}
console.log(broken === 0 ? 'ALL RELATIVE IMPORTS RESOLVE' : `\n${broken} BROKEN IMPORT(S)`);
