/* Main-thread side of the engine: owns the worker and schedules calls to it.
 *
 * The worker runs one call at a time, so calls are queued here, where they can
 * still be reordered or dropped:
 *
 *   - a call with a higher `priority` jumps the queue (a completion the user
 *     is waiting for goes before a preview refresh);
 *   - a call with a `key` replaces a queued call with the same key: when the
 *     note changes three times while one compilation runs, only the last
 *     version is compiled. The replaced call resolves to SUPERSEDED.
 *
 * A call that is running cannot be interrupted: Python has the worker's only
 * thread. One that takes longer than `timeout` is therefore given up on by
 * ending the worker, which fails it and everything queued behind it and
 * leaves the client in the error state; start() brings the engine back.
 */

import { Emitter } from '../core/events.js';

export const SUPERSEDED = Symbol('superseded');

export const DEFAULT_PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';

const THIS_COMPUTER = /^(?:localhost|127\.0\.0\.1|\[::1\]|[a-z0-9.-]+\.localhost)$/i;

/**
 * What is wrong with an address for the Python runtime ('' if nothing is).
 * What comes from it is run: it is a whole address, over https, or on this
 * computer. Not data:, blob: or anything else that is the code itself.
 */
export function runtimeUrlProblem(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return 'It has to be a whole address, such as https://example.org/pyodide/.';
  }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && THIS_COMPUTER.test(url.hostname))) return '';
  return 'It has to be an https:// address (http:// only for a copy on this computer, at localhost).';
}

const defaultWorker = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'lemma-engine' });

export class EngineClient {
  #events = new Emitter();
  #worker = null;
  #queue = [];
  #running = null;
  #nextId = 1;
  #config;
  #createWorker;
  #booted = false;
  #watchdog = null;

  /** state: 'idle' | 'loading' | 'ready' | 'error' */
  status = { state: 'idle', message: 'engine not started', info: null };

  /**
   * How long one call may run, in milliseconds; 0 for as long as it takes.
   * Starting the engine is not a call: how long the download of the runtime
   * takes is the connection's business.
   */
  timeout = 0;

  constructor({ pyodideUrl = DEFAULT_PYODIDE_URL, engineUrl, cacheKey = '', timeout = 0, createWorker = defaultWorker } = {}) {
    this.#config = { pyodideUrl, engineUrl: String(engineUrl), cacheKey };
    this.#createWorker = createWorker;
    this.timeout = timeout;
  }

  /** Listen to status changes; the listener is called with the current status at once. */
  onStatus(handler) {
    handler(this.status);
    return this.#events.on('status', handler);
  }

  /** Listen to the time each finished call took: handler(fn, milliseconds). */
  onTiming(handler) {
    return this.#events.on('timing', handler);
  }

  get ready() {
    return this.status.state === 'ready';
  }

  /** Start (or restart) the worker. Resolves with runtime info once Python is up. */
  start(overrides = {}) {
    this.stop('the engine was restarted');
    Object.assign(this.#config, overrides);
    this.#setStatus('loading', 'Starting the engine');
    let worker;
    try {
      worker = this.#createWorker();
    } catch (error) {
      this.#setStatus('error', `This browser cannot start the engine (${error.message}).`);
      return Promise.reject(error);
    }
    this.#worker = worker;
    worker.onmessage = (event) => this.#receive(worker, event.data);
    worker.onerror = (event) => {
      event.preventDefault?.();
      this.#fail(worker, event.message || 'the engine worker could not be loaded');
    };
    return this.#enqueue({ method: 'boot', params: { ...this.#config }, priority: Infinity }).then(
      (info) => {
        this.#booted = true;
        this.#setStatus('ready', 'Engine ready', info);
        return info;
      },
      (error) => {
        if (worker === this.#worker) {
          this.stop(error.message); // nothing queued behind a failed boot can ever run
          this.#setStatus('error', error.message);
        }
        throw error;
      },
    );
  }

  /** Terminate the worker; queued and running calls are rejected. */
  stop(reason = 'the engine was stopped') {
    clearTimeout(this.#watchdog);
    if (this.#worker) {
      this.#worker.onmessage = null;
      this.#worker.onerror = null;
      this.#worker.terminate();
      this.#worker = null;
    }
    const error = new Error(reason);
    const pending = this.#running ? [this.#running, ...this.#queue] : this.#queue;
    this.#running = null;
    this.#queue = [];
    this.#booted = false;
    for (const job of pending) job.reject(error);
    if (this.status.state !== 'idle') this.#setStatus('idle', 'engine stopped');
  }

  /** Call texnotes.api.<fn>(...args). Arguments and result are strings, or bytes (a Uint8Array) for an archive. */
  call(fn, args = [], { priority = 0, key = null } = {}) {
    if (!this.#worker) return Promise.reject(new Error('the engine is not running'));
    return this.#enqueue({ method: 'call', params: { fn, args }, priority, key });
  }

  #enqueue({ method, params, priority, key = null }) {
    return new Promise((resolve, reject) => {
      const job = { id: this.#nextId++, method, params, priority, key, resolve, reject };
      if (key !== null) {
        const stale = this.#queue.findIndex((queued) => queued.key === key);
        if (stale >= 0) this.#queue.splice(stale, 1)[0].resolve(SUPERSEDED);
      }
      // Keep the queue sorted by priority, first come first served within one.
      let index = this.#queue.length;
      while (index > 0 && this.#queue[index - 1].priority < priority) index -= 1;
      this.#queue.splice(index, 0, job);
      this.#pump();
    });
  }

  #pump() {
    if (this.#running || !this.#worker || this.#queue.length === 0) return;
    // Nothing but the boot call may run before the engine is up.
    if (!this.#booted && this.#queue[0].method !== 'boot') return;
    const job = this.#queue.shift();
    const worker = this.#worker;
    this.#running = job;
    worker.postMessage({ id: job.id, method: job.method, params: job.params });
    if (job.method === 'call' && this.timeout > 0) {
      const limit = this.timeout;
      this.#watchdog = setTimeout(() => {
        if (this.#running !== job) return;
        const seconds = limit >= 1000 ? `${Math.round(limit / 1000)} s` : `${limit} ms`;
        this.#fail(worker, `The engine was still busy with one request after ${seconds}, so it was stopped.`);
      }, limit);
    }
  }

  #receive(worker, message) {
    if (worker !== this.#worker) return;
    if (message.event === 'status') {
      if (this.status.state === 'loading') this.#setStatus('loading', message.message);
      return;
    }
    const job = this.#running;
    if (!job || job.id !== message.id) return;
    clearTimeout(this.#watchdog);
    this.#running = null;
    if (message.ok) {
      if (job.method === 'boot') this.#booted = true;
      else this.#events.emit('timing', job.params.fn, message.ms);
      job.resolve(message.result);
    } else {
      job.reject(new Error(message.error));
      if (message.fatal) {
        // The runtime is gone, not just this call. Say so; start() brings it back.
        this.#fail(worker, `The Python runtime crashed (${String(message.error).split('\n')[0]}).`);
        return;
      }
    }
    this.#pump();
  }

  #fail(worker, reason) {
    if (worker !== this.#worker) return;
    this.stop(reason);
    this.#setStatus('error', reason);
  }

  #setStatus(state, message, info = null) {
    this.status = { state, message, info: info || (state === 'ready' ? this.status.info : null) };
    this.#events.emit('status', this.status);
  }
}
