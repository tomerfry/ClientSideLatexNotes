#!/usr/bin/env node
/* Assemble the deployable site into _site/.
 *
 * There is no bundling step: the app is served as written. This script only
 * copies the files the browser needs (so tests, tools and docs stay out of the
 * published site) and stamps version.json with the commit being deployed.
 *
 *   node tools/build-site.mjs [outDir]
 */

import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, process.argv[2] || '_site');
const RUNTIME = ['index.html', 'assets', 'src', 'styles', 'python', 'vendor', 'lessons'];
const SKIP = /(^|[\\/])(__pycache__|\.DS_Store|Thumbs\.db)$|\.pyc$/;

function currentCommit() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const copied = [];
for (const entry of RUNTIME) {
  const from = join(ROOT, entry);
  if (!existsSync(from)) continue;
  cpSync(from, join(OUT, entry), { recursive: true, filter: (src) => !SKIP.test(src) });
  copied.push(entry);
}

const { version } = JSON.parse(readFileSync(join(ROOT, 'version.json'), 'utf8'));
const info = { version, commit: currentCommit(), builtAt: new Date().toISOString() };
writeFileSync(join(OUT, 'version.json'), `${JSON.stringify(info, null, 2)}\n`);
writeFileSync(join(OUT, '.nojekyll'), '');

console.log(`site -> ${OUT}`);
console.log(`  ${copied.join(', ')}`);
console.log(`  version ${info.version} @ ${info.commit.slice(0, 7)}`);
