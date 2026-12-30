/* Live compilation: turns "the text changed" into "here is a new result".
 *
 * Typing schedules a compilation after a short pause. The engine compiles one
 * version at a time; versions that pile up behind it are dropped in favour of
 * the newest (see EngineClient). Each result is delivered with the snapshot
 * of the text it was compiled from, so positions in it can be translated to
 * the text as it is by then.
 *
 * It compiles a note as the settings say. A lesson has an editor of its own
 * and is compiled another way (always with the same options, and with what the
 * lesson asks looked for): `key`, `live`, `options` and `request` say how.
 */

import { debounce } from '../core/util.js';
import { SUPERSEDED } from '../engine/client.js';

const MAX_DELAY = 1500;
const OPTION_PREFIX = 'document.';

/** JavaScript strings may hold half surrogate pairs; Python strings may not. */
export function wellFormed(text) {
  if (typeof text.toWellFormed === 'function') return text.toWellFormed();
  return text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
}

/** The engine's options: every `document.*` setting, without the prefix. */
export function documentOptions(settings) {
  const options = {};
  for (const { key } of settings.schema) {
    if (key.startsWith(OPTION_PREFIX)) options[key.slice(OPTION_PREFIX.length)] = settings.get(key);
  }
  return options;
}

/** How long to wait after a keystroke: the setting, or longer when the note is slow to compile. */
export function compileDelay(setting, lastCompileMs) {
  return Math.round(Math.max(setting, Math.min(MAX_DELAY, lastCompileMs * 1.5)));
}

export class LiveCompiler {
  #engine;
  #editor;
  #settings;
  #onResult;
  #onError;
  #ahead;
  #key;
  #live;
  #options;
  #request;
  #schedule;
  #lastMs = 0;
  #shown = null;     // snapshot of the result on screen
  #stale = true;     // the text changed since the last compilation was requested
  #epoch = 0;        // goes up when the text is replaced: results from before are for another note

  /**
   * `key` names the queue in the engine: of two compilations with one key that wait, the older
   * is dropped. `live()` says whether typing compiles. `options()` is the engine's options as
   * JSON, and `request(text, options)` the call to make: `[name of the function, its arguments]`.
   * `ahead(text)` is told every text that is about to be compiled: for what the page can fetch
   * while the engine works.
   */
  constructor({
    engine, editor, settings, onResult, onError = () => {}, ahead = () => {},
    key = 'compile',
    live = () => settings.get('preview.live'),
    options = () => JSON.stringify(documentOptions(settings)),
    request = (text, given) => ['compile_note', [text, given]],
  }) {
    this.#engine = engine;
    this.#editor = editor;
    this.#settings = settings;
    this.#onResult = onResult;
    this.#onError = onError;
    this.#ahead = ahead;
    this.#key = key;
    this.#live = live;
    this.#options = options;
    this.#request = request;
    this.#schedule = debounce(() => this.run(), () => compileDelay(settings.get('preview.delay'), this.#lastMs));
  }

  /** The snapshot the current result was compiled from (null before the first). */
  get shown() {
    return this.#shown;
  }

  /** True when the preview does not show the current text. */
  get stale() {
    return this.#stale;
  }

  /** The text changed. */
  changed() {
    this.#stale = true;
    if (this.#live()) this.#schedule();
  }

  /** The text was replaced altogether (another note): old snapshots mean nothing now. */
  reset() {
    this.#schedule.cancel();
    this.#shown = null;
    this.#stale = true;
    this.#epoch += 1;
  }

  /** Compile the current text now. */
  async run() {
    this.#schedule.cancel();
    const snapshot = this.#editor.snapshot();
    const epoch = this.#epoch;
    this.#stale = false;
    this.#ahead(snapshot.text);
    let raw;
    try {
      const [name, args] = this.#request(wellFormed(snapshot.text), this.#options());
      raw = await this.#engine.call(name, args, { key: this.#key });
    } catch (error) {
      this.#editor.release(snapshot.id);
      if (epoch !== this.#epoch) return;
      this.#stale = true;
      this.#onError(error);
      return;
    }
    if (raw === SUPERSEDED || epoch !== this.#epoch) {
      this.#editor.release(snapshot.id);
      return;
    }
    let result;
    try {
      result = JSON.parse(raw);
    } catch (error) {
      this.#editor.release(snapshot.id);
      this.#stale = true;   // nothing was shown for this text
      this.#onError(new Error(`the engine returned something unreadable (${error.message})`));
      return;
    }
    this.#lastMs = result.stats?.ms ?? 0;
    const previous = this.#shown;
    this.#shown = snapshot;
    if (previous) this.#editor.release(previous.id);
    this.#onResult(result, snapshot);
  }
}
