/* Running the Python engine from the JavaScript tests.
 *
 * The engine is plain Python, so the tests that check the two halves against
 * each other (does KaTeX accept what the engine emits?) run it with whatever
 * Python is installed. Without one they are skipped, except in CI, where a
 * missing interpreter is a broken setup and has to fail.
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const SCRIPT = `
import json, sys
sys.path.insert(0, "python")
from texnotes.api import compile_note
source = open(sys.argv[1], encoding="utf-8").read() if sys.argv[1] != "-" else sys.stdin.read()
sys.stdout.write(compile_note(source, sys.argv[2]))
`;

function run(command, args, input) {
  return spawnSync(command, args, {
    cwd: ROOT, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  });
}

function findPython() {
  const candidates = [process.env.PYTHON, 'python3', 'python', 'py'].filter(Boolean);
  for (const command of candidates) {
    const probe = run(command, ['-c', 'import sys; print(sys.version_info >= (3, 10))']);
    if (probe.status === 0 && probe.stdout.trim() === 'True') return command;
  }
  return null;
}

export const python = findPython();

/** Why the engine cannot be run here (to pass as a test's `skip`), or false. */
export const engineMissing = python ? false : 'no Python 3.10+ on this machine';

if (!python && process.env.CI) throw new Error('these tests need Python 3.10+, and CI must provide it');

function compile(args, input) {
  const result = run(python, ['-c', SCRIPT, ...args], input);
  if (result.status !== 0) throw new Error(`the engine failed: ${result.stderr || result.error}`);
  return JSON.parse(result.stdout);
}

const CALLS = `
import json, sys
sys.path.insert(0, "python")
from texnotes import api
json.dump([json.loads(getattr(api, name)(*args)) for name, args in json.load(sys.stdin)], sys.stdout)
`;

/**
 * Call functions of the engine's API (python/texnotes/api.py) one after the
 * other in one interpreter, so that a completion sees the labels of the
 * compilation before it: [[name, [arguments]], ...] -> [results].
 */
export function callEngine(calls) {
  const result = run(python, ['-c', CALLS], JSON.stringify(calls));
  if (result.status !== 0) throw new Error(`the engine failed: ${result.stderr || result.error}`);
  return JSON.parse(result.stdout);
}

let known = null;

/** Everything the engine can complete: the answer of api.knowledge(). */
export function knowledge() {
  known ??= callEngine([['knowledge', []]])[0];
  return known;
}

/** Compile LaTeX source text; `options` are the engine's document options. */
export function compileSource(source, options = {}) {
  return compile(['-', JSON.stringify(options)], source);
}

/** Compile a file, given relative to the repository root. */
export function compileFile(path, options = {}) {
  return compile([path, JSON.stringify(options)]);
}

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#x27;': "'" };
const FORMULA = /<(span|div) class="tex( tex-display)?"[^>]*>([\s\S]*?)<\/\1>/g;

/** Every formula in a compilation result, as { tex, display, block }. */
export function formulasOf(result) {
  const out = [];
  result.blocks.forEach((block, index) => {
    for (const match of block.html.matchAll(FORMULA)) {
      out.push({ tex: match[3].replace(/&(?:lt|gt|amp|quot|#x27);/g, (entity) => ENTITIES[entity]), display: Boolean(match[2]), block: index });
    }
  });
  return out;
}
