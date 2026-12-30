#!/usr/bin/env node
/* Static checks that need no dependencies:
 *
 *   1. every first-party JavaScript file parses (node --check);
 *   2. every relative path named in an import statement, or resolved with
 *      new URL('...', import.meta.url), exists on disk (a typo there only
 *      fails in the browser otherwise);
 *   3. python/manifest.json lists exactly the engine's .py files, because the
 *      worker downloads the engine file by file from that list;
 *   4. the Pyodide the app downloads is the Pyodide the tests run the engine
 *      on, and every stylesheet the page or the preview links exists;
 *   5. what a stylesheet fetches (a font) is a file of the site: named by a
 *      path beside the stylesheet, there on disk, and in a folder that
 *      tools/build-site.mjs publishes.
 *
 * Run with `npm run check`.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIRS = ['src', 'tests/js', 'tests/e2e', 'tools'];
const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git']);

const rel = (p) => relative(ROOT, p).split(sep).join('/');
const problems = [];

function walk(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, exts, out);
    else if (exts.includes(extname(name))) out.push(full);
  }
  return out;
}

/* 1. syntax */
const jsFiles = JS_DIRS.flatMap((d) => walk(join(ROOT, d), ['.js', '.mjs']));
for (const file of jsFiles) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) problems.push(`syntax: ${rel(file)}\n${res.stderr.trim()}`);
}

/* 2. relative imports resolve */
const IMPORT_RE = /(?:^|[\s;])(?:import|export)\s+(?:[^'"()]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|new URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
for (const file of jsFiles) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] || m[2] || m[3];
    const target = resolve(dirname(file), spec);
    if (!existsSync(target)) problems.push(`import: ${rel(file)} -> ${spec} (missing ${rel(target)})`);
  }
}

/* 3. python manifest in sync */
const manifestPath = join(ROOT, 'python', 'manifest.json');
if (existsSync(manifestPath)) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const listed = new Set(manifest.files);
  const actual = new Set(
    walk(join(ROOT, 'python'), ['.py', '.json'])
      .map((f) => relative(join(ROOT, 'python'), f).split(sep).join('/'))
      .filter((f) => f !== 'manifest.json'),
  );
  for (const f of actual) if (!listed.has(f)) problems.push(`manifest: python/${f} is not listed in python/manifest.json`);
  for (const f of listed) if (!actual.has(f)) problems.push(`manifest: python/manifest.json lists missing file ${f}`);
}

/* 4. one Pyodide version everywhere; linked files exist */
const client = readFileSync(join(ROOT, 'src', 'engine', 'client.js'), 'utf8');
const downloaded = /DEFAULT_PYODIDE_URL = '[^']*\/v(\d[\w.]*)\/full\/'/.exec(client)?.[1];
const tested = JSON.parse(readFileSync(join(ROOT, 'tests', 'e2e', 'package.json'), 'utf8')).dependencies.pyodide;
if (!downloaded) problems.push('pyodide: cannot read the version from DEFAULT_PYODIDE_URL in src/engine/client.js');
else if (downloaded !== tested) problems.push(`pyodide: the app downloads ${downloaded} but tests/e2e/package.json has ${tested}`);

const index = readFileSync(join(ROOT, 'index.html'), 'utf8');
for (const m of index.matchAll(/(?:href|src)="([^"#:]+)"/g)) {
  if (!existsSync(join(ROOT, m[1]))) problems.push(`index.html: ${m[1]} does not exist`);
}

/* 5. what the stylesheets fetch is published with them */
const published = /const RUNTIME = \[([^\]]*)\]/.exec(readFileSync(join(ROOT, 'tools', 'build-site.mjs'), 'utf8'))?.[1]
  .match(/'[^']+'/g)?.map((name) => name.slice(1, -1));
if (!published) problems.push('site: cannot read what is published (RUNTIME) from tools/build-site.mjs');
let fetched = 0;
for (const sheet of walk(join(ROOT, 'styles'), ['.css'])) {
  const css = readFileSync(sheet, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
    const target = m[2];
    if (target.startsWith('data:')) continue;
    fetched += 1;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) {
      problems.push(`${rel(sheet)}: url(${target}) is not a path beside the stylesheet: the site is served from a sub-path, and its styles fetch nothing from elsewhere`);
      continue;
    }
    const file = resolve(dirname(sheet), target.replace(/[?#].*$/, ''));
    if (!existsSync(file)) problems.push(`${rel(sheet)}: url(${target}) does not exist`);
    else if (published && !published.includes(rel(file).split('/')[0])) problems.push(`${rel(sheet)}: url(${target}) is in a folder that tools/build-site.mjs does not publish`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`ok - ${jsFiles.length} JavaScript files checked, ${fetched} ${fetched === 1 ? 'file' : 'files'} fetched by the stylesheets`);
