#!/usr/bin/env node
/* Reproduce vendor/ from npm.
 *
 * The app has no build step, so third-party code is committed under vendor/
 * as ready-to-serve ES modules. This script is how those files are made:
 *
 *   node tools/vendor.mjs [--workdir <dir>] [--no-install]
 *
 * It installs the versions pinned in tools/vendor/package.json (and its
 * lockfile) into a scratch directory (with --no-install it takes what is
 * installed in --workdir already, and fetches nothing), then
 *
 *   - bundles CodeMirror 6 into vendor/codemirror/ (one module for the editor
 *     core, Vim and Emacs key bindings as separate modules that share it),
 *     with the corrections listed in CORRECTIONS below;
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
const INSTALL = !argv.includes('--no-install');
mkdirSync(WORK, { recursive: true });

/* Where a package as it is published would not work once bundled, or does
 * something wrong that the app cannot get around, the bundle is made from a
 * corrected copy of the one file. Each correction names the package and the
 * version it was written for, and each of its edits has to apply exactly
 * `times` times: a new version of the package stops the build here, to be
 * looked at again. `upstream` says whether the project the package belongs
 * to has been told of the fault, and where: a correction is to go when a
 * version of the package no longer needs it (docs/upstream.md). */

/* Added to @codemirror/view for the two corrections of it below. */
const ROW_RECTS = [
  '// [Lemma] Where the text of from..to stands in its row, as the browser has laid it out: lefts and rights,',
  '// in order and merged. `row` is the two ends of the row in the text. A selection that goes on beyond the',
  '// row at either end is extended to that side of the editor, by the direction of the line.',
  'function rowRects(view, from, to, row, openStart, openEnd, ltr, leftSide, rightSide) {',
  '    let range = view.dom.ownerDocument.createRange(), top = 1e9, bottom = -1e9;',
  '    let at = view.coordsAtPos(from, from == row.to && from > row.from ? -2 : 2), y = at ? (at.top + at.bottom) / 2 : null;',
  '    function measure(from, to) {',
  '        let found = [];',
  '        if (from >= to)',
  '            return found;',
  '        let start = view.domAtPos(from, 1), end = view.domAtPos(to, -1);',
  '        range.setStart(start.node, start.offset);',
  '        range.setEnd(end.node, end.offset);',
  '        for (let rect of range.getClientRects())',
  '            if (rect.right > rect.left && (y == null || rect.top < y && rect.bottom > y)) {',
  '                found.push([rect.left, rect.right]);',
  '                top = Math.min(top, rect.top);',
  '                bottom = Math.max(bottom, rect.bottom);',
  '            }',
  '        return found;',
  '    }',
  '    let found = measure(from, to);',
  '    if (openStart || openEnd) {',
  '        let whole = measure(row.from, row.to);',
  '        let left = whole.length ? Math.min(...whole.map(r => r[0])) : at ? at.left : null;',
  '        let right = whole.length ? Math.max(...whole.map(r => r[1])) : at ? at.right : null;',
  '        if (left != null && (ltr ? openStart : openEnd) && leftSide < left)',
  '            found.push([leftSide, left]);',
  '        if (right != null && (ltr ? openEnd : openStart) && right < rightSide)',
  '            found.push([right, rightSide]);',
  '    }',
  '    found.sort((a, b) => a[0] - b[0]);',
  '    let horizontal = [];',
  '    for (let [left, right] of found) {',
  '        let last = horizontal.length - 1;',
  '        if (last > 0 && left <= horizontal[last] + 0.5)',
  '            horizontal[last] = Math.max(horizontal[last], right);',
  '        else',
  '            horizontal.push(left, right);',
  '    }',
  '    // Nothing of the row is selected (the selection ends where the row begins): a piece without width,',
  '    // which says where the row is and paints nothing.',
  '    if (at && !horizontal.length)',
  '        horizontal.push(at.left, at.left);',
  '    if (at && top > bottom) {',
  '        top = at.top;',
  '        bottom = at.bottom;',
  '    }',
  '    return { top, bottom, horizontal };',
  '}',
].join('\n');
const ROW_IN_TEXT = [
  '// [Lemma] The two ends, in the text, of the row that from and to are on. The positions at the two edges of',
  '// a row on the screen are its ends only where the row is written one way, the way of its line. In any other',
  '// line they are looked for by where the text stands: what comes before the row is above y, what comes after',
  '// it is below.',
  'function rowInText(view, inside, from, to, y) {',
  '    let line = view.state.doc.lineAt(from), order = view.bidiSpans(line);',
  '    if (order.length < 2 && (!order.length || order[0].dir == view.textDirectionAt(line.from)))',
  '        return { from, to };',
  '    let above = (pos) => { let at = view.coordsAtPos(pos, 1); return !at || at.bottom <= y; };',
  '    let below = (pos) => { let at = view.coordsAtPos(pos, -1); return !at || at.top >= y; };',
  '    for (let low = inside.from; low < from;) {',
  '        let mid = (low + from) >> 1;',
  '        if (above(mid))',
  '            low = mid + 1;',
  '        else',
  '            from = mid;',
  '    }',
  '    for (let high = inside.to; high > to;) {',
  '        let mid = (to + high + 1) >> 1;',
  '        if (below(mid))',
  '            high = mid - 1;',
  '        else',
  '            to = mid;',
  '    }',
  '    return { from, to };',
  '}',
].join('\n');

const CORRECTIONS = [
  {
    package: '@replit/codemirror-emacs',
    version: '6.1.0',
    file: 'dist/index.js',
    why: 'the two calls that fill its table of keys and of commands are marked as free of side effects, so a bundler drops them and no Emacs key does anything',
    what: 'The marks are taken off',
    upstream: 'Reported to the project in July 2022, in https://github.com/replit/codemirror-emacs/pull/2, which was still open, without an answer, at the end of 2026 (docs/upstream.md)',
    edits: [{ find: /\/\*@__PURE__\*\/(EmacsHandler\.(?:bindKey|addCommands)\()/g, replace: '$1', times: 2 }],
  },
  {
    package: '@codemirror/view',
    version: '6.44.5',
    file: 'dist/index.js',
    why: 'where it paints a selection, it reckons the place of the selected text from the two ends of each piece of a line that is written one way. In a line that is written both ways the reckoning fails in three ways: it stops at the first piece that begins behind the selection, as if the pieces came in the order of the text (they come in the order of the screen: words from the right with a number or a formula among them come last piece first); it has the space at which a row is broken stand where the browser does not put it; and a selection that goes on beyond the row is extended to the sides by the direction of the editor, not of the line. Hebrew words beside a formula were painted in part or not at all, a Hebrew word at the end of a broken row was not painted, and a selection that ended where a line of Hebrew begins painted the whole of that line (tests/e2e/browser.mjs selects such text)',
    what: 'In a line that is written both ways, or the other way than the line itself, the browser is asked where the selected text of a row stands (a function `rowRects` is added), and the sides a selection is extended to are those of the line it is in; a line from the left that is written from the left is painted as before',
    upstream: 'Not reported to CodeMirror: the report is written and kept in docs/upstream.md, with a page that shows the fault without this app, and with why it was not sent. It has the first and the third of the three ways, and one more (a selection that only touches a line paints the word at that end of the line, where the word is written the other way). The second did not show in such a page, and is left out of it',
    edits: [
      { find: /function rectanglesForRange\(view, className, range\) \{/g, replace: `${ROW_RECTS}\n$&`, times: 1 },
      {
        find: /(function drawForLine\(from, to, line\) \{\s+let top = 1e9, bottom = -1e9, horizontal = \[\];)/g,
        replace: '$1\n        let ltr = view.textDirectionAt(line.from) == Direction.LTR;',
        times: 1,
      },
      {
        find: /for \(let span of view\.bidiSpans\(docLine\)\) \{(\s+let spanFrom = span\.from \+ docLine\.from, spanTo = span\.to \+ docLine\.from;)/g,
        replace: [
          'let order = view.bidiSpans(docLine);',
          '                    if (order.length > 1 || order.length == 1 && order[0].dir != (ltr ? Direction.LTR : Direction.RTL)) {',
          '                        let rowTo = Math.min(endPos, docLine.to);',
          '                        let found = rowRects(view, pos, rowTo, line, from == null && pos <= start, to == null && rowTo >= end, ltr, leftSide, rightSide);',
          '                        top = Math.min(top, found.top);',
          '                        bottom = Math.max(bottom, found.bottom);',
          '                        horizontal.push(...found.horizontal);',
          '                        order = [];',
          '                    }',
          '                    for (let span of order) {$1',
        ].join('\n'),
        times: 1,
      },
      {
        find: /(if \(horizontal\.length == 0\)\s+addSpan\(start, from == null, end, to == null, )view\.textDirection\);/g,
        replace: '$1ltr ? Direction.LTR : Direction.RTL);',
        times: 1,
      },
    ],
  },
  {
    package: '@codemirror/view',
    version: '6.44.5',
    file: 'dist/index.js',
    why: 'where long lines are wrapped, it takes the positions at the two edges of a row on the screen for the two ends of the row in the text. In a row that begins or ends with a part written the other way they are not: a line of English that ends with a Hebrew word ends, on the screen, where that word begins. A selection that reached such a part was painted without it or not at all (a command at the beginning of a line of Hebrew, a formula at its end), and End went to the beginning of a formula that ends a line of Hebrew instead of the end of the line (tests/e2e/browser.mjs does both)',
    what: 'In a line that is written both ways, or the other way than the line itself, the ends of a row are looked for by where the text stands (a function `rowInText` is added, and called where a selection is painted and where the cursor goes to the end of a row), and the row of the end of a line is that of its last character, as the row of its beginning is that of its first; a line written one way, its own, is read as before',
    upstream: 'Not reported to CodeMirror: the report is written and kept in docs/upstream.md, with a page that shows the fault without this app, and with why it was not sent. The fault is what is left, where lines are wrapped, of https://code.haverbeke.berlin/codemirror/dev/issues/1747, which was mended in September 2026 for lines that are not',
    edits: [
      { find: /function wrappedLine\(view, pos, side, inside\) \{/g, replace: `${ROW_IN_TEXT}\n$&`, times: 1 },
      // At the end of a line there is no character after, and at its beginning none before: the browser is
      // asked for the one there is. (Asked for the place itself, it answers with the row on which a run
      // written the other way began, where that is not the row it ends on, and the other way round.)
      {
        find: /(function wrappedLine\(view, pos, side, inside\) \{\s+let coords = view\.coordsAtPos\(pos, )side \* 2\);/g,
        replace: '$1(inside.from == inside.to ? side : pos == inside.to ? -1 : pos == inside.from ? 1 : side) * 2);',
        times: 1,
      },
      {
        find: /view\.coordsAtPos\(start\.assoc < 0 && start\.head > block\.from \? start\.head - 1 : start\.head\)/g,
        replace: 'view.coordsAtPos((start.assoc < 0 || start.head == block.to) && start.head > block.from ? start.head - 1 : start.head)',
        times: 1,
      },
      {
        find: /return (\{ from: Math\.max\(inside\.from, Math\.min\(left, right\)\), to: Math\.min\(inside\.to, Math\.max\(left, right\)\) \});/g,
        replace: 'let ends = $1;\n    return rowInText(view, inside, ends.from, ends.to, y);',
        times: 1,
      },
      {
        find: /(y: \(coords\.top \+ coords\.bottom\) \/ 2 \}\);\s+if \(pos\))\s+return EditorSelection\.cursor\(pos\.pos, pos\.assoc\);/g,
        replace: [
          '$1 {',
          '            let row = rowInText(view, block, pos.pos, pos.pos, (coords.top + coords.bottom) / 2);',
          '            let end = forward ? row.to : row.from;',
          '            return end == pos.pos ? EditorSelection.cursor(pos.pos, pos.assoc) : EditorSelection.cursor(end, forward ? -1 : 1);',
          '        }',
        ].join('\n'),
        times: 1,
      },
    ],
  },
];

/* 1. install the pinned packages */
const modules = join(WORK, 'node_modules');
const pkg = (name) => JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'));
for (const name of readdirSync(SPEC)) copyFileSync(join(SPEC, name), join(WORK, name));
if (INSTALL) {
  const hasLock = existsSync(join(WORK, 'package-lock.json'));
  execSync(`npm ${hasLock ? 'ci' : 'install'} --ignore-scripts --no-audit --no-fund`, { cwd: WORK, stdio: 'inherit' });
  if (!hasLock) copyFileSync(join(WORK, 'package-lock.json'), join(SPEC, 'package-lock.json'));
} else {
  // What is installed has to be what is pinned: nothing is fetched to make it so.
  const pinned = JSON.parse(readFileSync(join(SPEC, 'package.json'), 'utf8')).dependencies;
  for (const [name, version] of Object.entries(pinned)) {
    if (!existsSync(join(modules, name, 'package.json'))) throw new Error(`--no-install: ${name} is not installed in ${WORK}`);
    if (pkg(name).version !== version) throw new Error(`--no-install: ${name} ${pkg(name).version} is installed in ${WORK}, and ${version} is pinned`);
  }
}

const esbuild = await import(pathToFileURL(join(modules, 'esbuild', 'lib', 'main.js')).href);

/* The corrections, as esbuild meets the files they are for. */
const applied = new Map(CORRECTIONS.map((fix) => [fix, 0]));
const corrections = {
  name: 'corrections',
  setup(build) {
    // A file is given to the bundler once, with all that is corrected in it, in the order of the list.
    const files = new Map();
    for (const fix of CORRECTIONS) {
      if (pkg(fix.package).version !== fix.version) {
        throw new Error(`${fix.package} is ${pkg(fix.package).version}: the correction written for ${fix.version} has to be looked at again (${fix.why})`);
      }
      if (!fix.upstream) throw new Error(`${fix.package}/${fix.file}: a correction does not say whether the project has been told of the fault (upstream)`);
      const path = join(modules, fix.package, fix.file);
      files.set(path, [...(files.get(path) ?? []), fix]);
    }
    for (const [path, fixes] of files) {
      const filter = new RegExp(`${path.replace(/[\\/]/g, '[\\\\/]').replace(/[.+*?^$(){}|]/g, '\\$&')}$`);
      build.onLoad({ filter }, () => {
        let source = readFileSync(path, 'utf8');
        for (const fix of fixes) {
          for (const { find, replace, times } of fix.edits) {
            const found = (source.match(find) ?? []).length;
            if (found !== times) throw new Error(`${fix.package}/${fix.file}: a correction applies ${found} times, not ${times} (${fix.what})`);
            source = source.replace(find, replace);
          }
          applied.set(fix, applied.get(fix) + 1);
        }
        return { contents: source, loader: 'js' };
      });
    }
  },
};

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
  plugins: [corrections],
});
for (const [fix, times] of applied) {
  if (times !== 1) throw new Error(`${fix.package}/${fix.file} was read ${times} times by the bundler: its correction was not applied`);
}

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
readme += '\n## Corrections\n\nA bundle is made from the package as it is published, but for these (see `CORRECTIONS` in `tools/vendor.mjs`):\n\n';
for (const fix of CORRECTIONS) readme += `- **${fix.package} ${fix.version}**, \`${fix.file}\`: ${fix.why}. ${fix.what}, and nothing else is changed. ${fix.upstream}.\n`;
writeFileSync(join(OUT, 'README.md'), readme);
writeFileSync(join(OUT, 'THIRD-PARTY-LICENSES.md'), licences);

console.log(`vendor/ rebuilt: ${names.length} packages, ${fonts.length} fonts (work dir: ${WORK})`);
