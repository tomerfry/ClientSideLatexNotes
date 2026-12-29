#!/usr/bin/env node
/* Reproduce vendor/ from npm.
 *
 * The app has no build step, so third-party code is committed under vendor/
 * as ready-to-serve ES modules. This script is how those files are made:
 *
 *   node tools/vendor.mjs [--workdir <dir>]
 *
 * It installs the versions pinned in tools/vendor/package.json (and its
 * lockfile) into a scratch directory, then
 *
 *   - bundles CodeMirror 6 into vendor/codemirror/ (one module for the editor
 *     core, Vim and Emacs key bindings as separate modules that share it);
 *   - minifies KaTeX's ES module into vendor/katex/katex.js and copies its
 *     stylesheet and WOFF2 fonts;
 *   - writes vendor/README.md (what is in there, which versions) and
 *     vendor/THIRD-PARTY-LICENSES.md (the licence of every bundled package).
 *
 * Nothing here runs in CI or in the browser.
 */

import { execSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC = join(ROOT, 'tools', 'vendor');
const OUT = join(ROOT, 'vendor');

const argv = process.argv.slice(2);
const workArg = argv.indexOf('--workdir');
const WORK = workArg >= 0 ? resolve(argv[workArg + 1]) : mkdtempSync(join(tmpdir(), 'lemma-vendor-'));
mkdirSync(WORK, { recursive: true });


/* 1. install the pinned packages */
for (const name of readdirSync(SPEC)) copyFileSync(join(SPEC, name), join(WORK, name));
const hasLock = existsSync(join(WORK, 'package-lock.json'));
execSync(`npm ${hasLock ? 'ci' : 'install'} --ignore-scripts --no-audit --no-fund`, { cwd: WORK, stdio: 'inherit' });
if (!hasLock) copyFileSync(join(WORK, 'package-lock.json'), join(SPEC, 'package-lock.json'));

const modules = join(WORK, 'node_modules');
const esbuild = await import(pathToFileURL(join(modules, 'esbuild', 'lib', 'main.js')).href);
const pkg = (name) => JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'));

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'codemirror'), { recursive: true });
mkdirSync(join(OUT, 'katex', 'fonts'), { recursive: true });

/* 2. CodeMirror: editor core plus optional key-binding modules, sharing one chunk */
const cm = await esbuild.build({
  absWorkingDir: WORK,
  entryPoints: { codemirror: 'codemirror.entry.js', vim: 'vim.entry.js', emacs: 'emacs.entry.js' },
  bundle: true,
  splitting: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  outdir: join(OUT, 'codemirror'),
  chunkNames: 'shared-[hash]',
  metafile: true,
  logLevel: 'warning',
});

/* 3. KaTeX: the ES module minified, the stylesheet reduced to WOFF2, the fonts */
const katex = await esbuild.build({
  absWorkingDir: WORK,
  entryPoints: [join(modules, 'katex', 'dist', 'katex.mjs')],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  outfile: join(OUT, 'katex', 'katex.js'),
  metafile: true,
  logLevel: 'warning',
});
const css = readFileSync(join(modules, 'katex', 'dist', 'katex.min.css'), 'utf8')
  .replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '');
if (/\.(woff|ttf)\)/.test(css)) throw new Error('katex.min.css: font sources were not reduced to woff2');
writeFileSync(join(OUT, 'katex', 'katex.css'), css);
const fonts = readdirSync(join(modules, 'katex', 'dist', 'fonts')).filter((f) => f.endsWith('.woff2'));
for (const font of fonts) cpSync(join(modules, 'katex', 'dist', 'fonts', font), join(OUT, 'katex', 'fonts', font));

/* 4. provenance: versions and licences of everything that ended up in a bundle */
const bundled = new Set(['katex']);
for (const meta of [cm.metafile, katex.metafile]) {
  for (const input of Object.keys(meta.inputs)) {
    const match = input.replace(/\\/g, '/').match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (match) bundled.add(match[1]);
  }
}
const names = [...bundled].sort();
const licenceFile = (name) => readdirSync(join(modules, name)).find((f) => /^licen[cs]e(\.md|\.txt)?$/i.test(f));

let readme = `# vendor/

Third-party code, committed so the app can be served without a build step.
**Do not edit these files by hand**: they are produced by \`node tools/vendor.mjs\`
from the versions pinned in \`tools/vendor/package.json\`.

| File | Contents |
|---|---|
| \`codemirror/codemirror.js\` | CodeMirror 6: state, view, commands, language, autocomplete, search, lint |
| \`codemirror/vim.js\`, \`codemirror/emacs.js\` | optional key bindings, loaded on demand |
| \`codemirror/shared-*.js\` | code shared by the modules above |
| \`katex/katex.js\` | KaTeX (ES module, minified) |
| \`katex/katex.css\`, \`katex/fonts/\` | KaTeX stylesheet and fonts (WOFF2 only) |

## Bundled packages

| Package | Version | Licence |
|---|---|---|
`;
let licences = '# Third-party licences\n\nThe files under `vendor/` contain the following packages.\n';
for (const name of names) {
  const info = pkg(name);
  readme += `| ${name} | ${info.version} | ${info.license} |\n`;
  const file = licenceFile(name);
  if (!file) throw new Error(`no licence file found for ${name}`);
  licences += `\n## ${name} ${info.version}\n\n\`\`\`\n${readFileSync(join(modules, name, file), 'utf8').trim()}\n\`\`\`\n`;
}
readme += '\nLicence texts: [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).\n';
writeFileSync(join(OUT, 'README.md'), readme);
writeFileSync(join(OUT, 'THIRD-PARTY-LICENSES.md'), licences);

console.log(`vendor/ rebuilt: ${names.length} packages, ${fonts.length} fonts (work dir: ${WORK})`);
