#!/usr/bin/env node
/* Static checks that need no dependencies:
 *
 *   1. every first-party JavaScript file parses (node --check);
 *   2. every relative import / fetch target named in an import statement
 *      exists on disk (a typo there only fails in the browser otherwise);
 *   3. python/manifest.json lists exactly the engine's .py files, because the
 *      worker downloads the engine file by file from that list.
 *
 * Run with `npm run check`.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JS_DIRS = ['src', 'tests/js', 'tools'];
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
const IMPORT_RE = /(?:^|[\s;])(?:import|export)\s+(?:[^'"()]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
for (const file of jsFiles) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] || m[2];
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

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`ok - ${jsFiles.length} JavaScript files checked`);
