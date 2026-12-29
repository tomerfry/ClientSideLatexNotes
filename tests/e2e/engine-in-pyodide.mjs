/* Run the engine's Python tests on the Python the app really uses.
 *
 * `npm run test:py` runs them on whatever CPython is installed. In the browser
 * the engine runs on Pyodide: another Python version, compiled to WebAssembly,
 * with its own limits (recursion depth above all). This runs the same suite
 * there, in Node, with the repository mounted into Pyodide's file system.
 *
 *   npm ci --prefix tests/e2e        once
 *   node tests/e2e/engine-in-pyodide.mjs [unittest name pattern]
 */

import { fileURLToPath } from 'node:url';
import { loadPyodide, version } from 'pyodide';

const root = fileURLToPath(new URL('../../', import.meta.url));
const pattern = process.argv[2] || '';

const pyodide = await loadPyodide({ stdout: (line) => console.log(line), stderr: (line) => console.log(line) });
pyodide.FS.mkdirTree('/repo');
pyodide.FS.mount(pyodide.FS.filesystems.NODEFS, { root }, '/repo');
pyodide.globals.set('PATTERN', pattern);

const outcome = await pyodide.runPythonAsync(`
import os, sys, unittest

sys.dont_write_bytecode = True          # the repository is mounted: leave no __pycache__ in it
os.chdir("/repo")
sys.path.insert(0, "/repo/tests/python")
print(f"Python {sys.version.split()[0]} on {sys.platform}, recursion limit {sys.getrecursionlimit()}")

loader = unittest.TestLoader()
if PATTERN:
    loader.testNamePatterns = [f"*{PATTERN}*"]
suite = loader.discover("tests/python", top_level_dir="tests/python")
result = unittest.TextTestRunner(stream=sys.stdout, verbosity=1).run(suite)
[result.testsRun, len(result.failures) + len(result.errors), len(result.skipped)]
`);

const [ran, failed, skipped] = outcome.toJs();
console.log(`Pyodide ${version}: ${ran} tests, ${failed} failed, ${skipped} skipped`);
if (failed > 0 || ran === 0) process.exit(1);
