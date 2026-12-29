/* Web Worker that hosts the Python engine.
 *
 * It loads Pyodide (CPython compiled to WebAssembly), writes the engine's
 * source files into Pyodide's in-memory filesystem and then answers calls to
 * the functions of texnotes/api.py. What the engine takes and returns is a
 * string (JSON) or, for an archive of notes, bytes: nothing else crosses the
 * worker boundary.
 *
 * Protocol
 *   in:   { id, method: 'boot', params: { pyodideUrl, engineUrl, cacheKey } }
 *         { id, method: 'call', params: { fn, args } }
 *   out:  { id, ok: true, result, ms }  |  { id, ok: false, error, fatal }
 *         (fatal: the Python runtime itself crashed and has to be restarted)
 *         { event: 'status', state, message }          (progress while booting)
 *
 * This must be a module worker: Pyodide no longer supports importScripts().
 */

let pyodide = null;
let api = null;
const functions = new Map();   // name -> Python function. Looked up once: each lookup makes a proxy.

const post = (message) => self.postMessage(message);
const progress = (message) => post({ event: 'status', state: 'loading', message });

function describe(error) {
  if (!error) return 'unknown error';
  const text = String(error.message || error);
  // A Python traceback ends with the line that matters.
  const lines = text.trim().split('\n');
  return lines.length > 1 ? `${lines[lines.length - 1]}\n\n${text}` : text;
}

async function fetchText(url, cacheKey) {
  const target = new URL(url);
  if (cacheKey) target.searchParams.set('v', cacheKey);
  const response = await fetch(target);
  if (!response.ok) throw new Error(`could not load ${target.pathname} (HTTP ${response.status})`);
  return response.text();
}

async function boot({ pyodideUrl, engineUrl, cacheKey }) {
  if (api) return describeRuntime(0);
  const started = performance.now();
  const base = pyodideUrl.endsWith('/') ? pyodideUrl : `${pyodideUrl}/`;

  progress('Downloading the Python runtime');
  let loadPyodide;
  try {
    ({ loadPyodide } = await import(`${base}pyodide.mjs`));
  } catch (error) {
    throw new Error(`The Python runtime could not be downloaded from ${base} (${error.message}). Are you online?`);
  }

  progress('Starting Python');
  pyodide = await loadPyodide({ indexURL: base });

  progress('Loading the LaTeX engine');
  const manifest = JSON.parse(await fetchText(new URL('manifest.json', engineUrl), cacheKey));
  const sources = await Promise.all(
    manifest.files.map(async (path) => [path, await fetchText(new URL(path, engineUrl), cacheKey)]),
  );
  const root = '/lemma';
  for (const [path, text] of sources) {
    const full = `${root}/${path}`;
    pyodide.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
    pyodide.FS.writeFile(full, text);
  }
  pyodide.runPython(`import sys\nif "${root}" not in sys.path:\n    sys.path.insert(0, "${root}")`);
  api = pyodide.pyimport(`${manifest.package}.api`);
  return describeRuntime(Math.round(performance.now() - started));
}

function describeRuntime(ms) {
  return {
    engine: api.version(),
    python: pyodide.runPython('import sys; sys.version.split()[0]'),
    pyodide: pyodide.version,
    ms,
  };
}

function call({ fn, args }) {
  if (!api) throw new Error('the engine has not been started');
  if (typeof fn !== 'string' || !/^[a-z][a-z0-9_]*$/.test(fn)) throw new Error(`not an engine function: ${fn}`);
  let target = functions.get(fn);
  if (!target) {
    target = api[fn];
    if (typeof target !== 'function') throw new Error(`the engine has no function "${fn}"`);
    functions.set(fn, target);
  }
  const result = target(...(args || []));
  // Bytes come back as a view into Python's memory: copy them out, and let Python have its memory back.
  if (result !== null && typeof result === 'object' && typeof result.toJs === 'function') {
    try {
      return result.toJs();
    } finally {
      result.destroy?.();
    }
  }
  return result;
}

/** Pyodide marks the error that broke it, and refuses every call after it. */
function isFatal(error) {
  return Boolean(error?.pyodide_fatal_error) || /fatally failed/.test(String(error?.message || ''));
}

const METHODS = { boot, call };

self.onmessage = async ({ data }) => {
  const { id, method, params } = data;
  const started = performance.now();
  try {
    const handler = METHODS[method];
    if (!handler) throw new Error(`unknown method: ${method}`);
    const result = await handler(params || {});
    const message = { id, ok: true, result, ms: performance.now() - started };
    if (result instanceof Uint8Array) self.postMessage(message, [result.buffer]);     // handed over, not copied
    else post(message);
  } catch (error) {
    post({ id, ok: false, error: describe(error), fatal: isFatal(error) });
  }
};
