import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EngineClient, SUPERSEDED } from '../../src/engine/client.js';

/** A stand-in for the worker: records what it is sent and answers on demand. */
class FakeWorker {
  sent = [];
  terminated = false;

  postMessage(message) {
    this.sent.push(message);
  }

  terminate() {
    this.terminated = true;
  }

  reply(result, extra = {}) {
    const { id } = this.sent[this.sent.length - 1];
    this.onmessage({ data: { id, ok: true, result, ms: 1, ...extra } });
  }

  refuse(error, extra = {}) {
    const { id } = this.sent[this.sent.length - 1];
    this.onmessage({ data: { id, ok: false, error, ...extra } });
  }

  get last() {
    return this.sent[this.sent.length - 1];
  }
}

function setup() {
  const workers = [];
  const client = new EngineClient({
    engineUrl: 'https://example.test/python/',
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
  });
  return { client, workers, get worker() { return workers[workers.length - 1]; } };
}

async function booted() {
  const context = setup();
  const starting = context.client.start();
  context.worker.reply({ engine: '0.1.0', python: '3.14.2', pyodide: '314.0.8', ms: 5 });
  await starting;
  return context;
}

test('start boots the worker with the configured URLs and reports status', async () => {
  const { client, workers } = setup();
  const states = [];
  client.onStatus((status) => states.push(status.state));
  const starting = client.start();
  const worker = workers[0];
  assert.equal(worker.last.method, 'boot');
  assert.equal(worker.last.params.engineUrl, 'https://example.test/python/');
  assert.match(worker.last.params.pyodideUrl, /^https:\/\/cdn\.jsdelivr\.net\/pyodide\/v[\d.]+\/full\/$/);
  worker.onmessage({ data: { event: 'status', state: 'loading', message: 'Starting Python' } });
  assert.equal(client.status.message, 'Starting Python');
  worker.reply({ engine: '0.1.0' });
  const info = await starting;
  assert.equal(info.engine, '0.1.0');
  assert.equal(client.ready, true);
  assert.equal(client.status.info.engine, '0.1.0');
  assert.deepEqual(states, ['idle', 'loading', 'loading', 'ready']);
});

test('calls wait for the boot to finish', async () => {
  const { client, workers } = setup();
  const starting = client.start();
  const call = client.call('compile_note', ['x']);
  assert.equal(workers[0].sent.length, 1, 'only the boot message has been sent');
  workers[0].reply({});
  await starting;
  assert.equal(workers[0].last.params.fn, 'compile_note');
  workers[0].reply('{"blocks":[]}');
  assert.equal(await call, '{"blocks":[]}');
});

test('one call runs at a time, in order', async () => {
  const { client, worker } = await booted();
  const first = client.call('a');
  const second = client.call('b');
  assert.equal(worker.last.params.fn, 'a');
  worker.reply('A');
  assert.equal(await first, 'A');
  assert.equal(worker.last.params.fn, 'b');
  worker.reply('B');
  assert.equal(await second, 'B');
});

test('a queued call with the same key is superseded by a newer one', async () => {
  const { client, worker } = await booted();
  const running = client.call('compile_note', ['v1'], { key: 'compile' });
  const stale = client.call('compile_note', ['v2'], { key: 'compile' });
  const latest = client.call('compile_note', ['v3'], { key: 'compile' });
  assert.equal(await stale, SUPERSEDED);
  worker.reply('r1');
  assert.equal(await running, 'r1', 'the call already running is not affected');
  assert.deepEqual(worker.last.params.args, ['v3']);
  worker.reply('r3');
  assert.equal(await latest, 'r3');
  assert.equal(worker.sent.length, 3, 'boot, v1 and v3: v2 never reached the worker');
});

test('a higher priority jumps the queue', async () => {
  const { client, worker } = await booted();
  client.call('running');
  const low = client.call('compile_note', [], { priority: 0 });
  const high = client.call('complete', [], { priority: 10 });
  worker.reply('');
  assert.equal(worker.last.params.fn, 'complete');
  worker.reply('c');
  assert.equal(await high, 'c');
  assert.equal(worker.last.params.fn, 'compile_note');
  worker.reply('n');
  assert.equal(await low, 'n');
});

test('an engine error rejects the call and the queue moves on', async () => {
  const { client, worker } = await booted();
  const bad = client.call('explode');
  const good = client.call('fine');
  worker.refuse('ValueError: nope');
  await assert.rejects(bad, /ValueError: nope/);
  worker.reply('ok');
  assert.equal(await good, 'ok');
});

test('timings are reported per function', async () => {
  const { client, worker } = await booted();
  const seen = [];
  client.onTiming((fn, ms) => seen.push([fn, ms]));
  const call = client.call('compile_note');
  worker.reply('x', { ms: 12.5 });
  await call;
  assert.deepEqual(seen, [['compile_note', 12.5]]);
});

test('a crash of the Python runtime stops the engine instead of failing call after call', async () => {
  const context = await booted();
  const { client, worker } = context;
  const states = [];
  client.onStatus((status) => states.push(status.state));
  const running = client.call('compile_note', ['a']);
  const queued = client.call('complete', ['b']);
  worker.refuse('RangeError: Maximum call stack size exceeded\n  at wasm', { fatal: true });
  await assert.rejects(running, /Maximum call stack/);
  await assert.rejects(queued, /The Python runtime crashed \(RangeError: Maximum call stack size exceeded\)/);
  assert.equal(client.status.state, 'error');
  assert.match(client.status.message, /crashed/);
  assert.equal(worker.terminated, true);
  assert.deepEqual(states, ['ready', 'idle', 'error']);
  await assert.rejects(client.call('compile_note', ['c']), /not running/);

  // and it can be started again, on a new worker
  const restarting = client.start();
  assert.notEqual(context.worker, worker);
  assert.equal(context.worker.last.method, 'boot');
  context.worker.reply({ engine: '0.1.0' });
  await restarting;
  assert.equal(client.ready, true);
});

test('a failed boot leaves the client in the error state and rejects what was queued', async () => {
  const { client, workers } = setup();
  const starting = client.start();
  const queued = client.call('compile_note');
  workers[0].refuse('The Python runtime could not be downloaded');
  await assert.rejects(starting, /could not be downloaded/);
  await assert.rejects(queued, /could not be downloaded/);
  assert.equal(client.status.state, 'error');
  assert.equal(client.status.message, 'The Python runtime could not be downloaded');
  assert.equal(client.ready, false);
  assert.equal(workers[0].terminated, true);
  await assert.rejects(client.call('compile_note'), /not running/);
});

test('a worker that fails to load rejects what was pending', async () => {
  const { client, workers } = setup();
  const starting = client.start();
  const call = client.call('compile_note');
  workers[0].onerror({ message: 'Failed to fetch worker script' });
  await assert.rejects(starting, /Failed to fetch/);
  await assert.rejects(call, /Failed to fetch/);
  assert.equal(client.status.state, 'error');
  assert.equal(workers[0].terminated, true);
});

test('restart replaces the worker and rejects calls of the old one', async () => {
  const { client, workers } = await booted();
  const orphan = client.call('compile_note');
  const restarting = client.start({ pyodideUrl: 'https://mirror.test/pyodide/' });
  await assert.rejects(orphan, /restarted/);
  assert.equal(workers.length, 2);
  assert.equal(workers[0].terminated, true);
  assert.equal(workers[1].last.params.pyodideUrl, 'https://mirror.test/pyodide/');
  workers[1].reply({});
  await restarting;
  assert.equal(client.ready, true);
});

test('messages from a replaced worker are ignored', async () => {
  const { client, workers } = await booted();
  const old = workers[0];
  const handler = old.onmessage;
  const restarting = client.start();
  handler?.({ data: { id: 999, ok: true, result: 'ghost' } });
  workers[1].reply({});
  await restarting;
  assert.equal(client.ready, true);
});

test('a call that does not come back is given up on, with the engine', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, workers } = await booted();
  client.timeout = 5000;
  const states = [];
  client.onStatus((status) => states.push(status.state));
  const stuck = client.call('compile_note', ['x', '{}']);
  const queued = client.call('compile_note', ['y', '{}']);
  t.mock.timers.tick(4999);
  assert.equal(workers[0].terminated, false);
  t.mock.timers.tick(1);
  assert.equal(workers[0].terminated, true);
  await assert.rejects(stuck, /still busy with one request after 5 s/);
  await assert.rejects(queued, /still busy/);
  assert.equal(client.status.state, 'error');
  assert.match(client.status.message, /after 5 s, so it was stopped/);
  assert.deepEqual(states, ['ready', 'idle', 'error']);
  await assert.rejects(client.call('compile_note', ['z', '{}']), /not running/);

  // start() brings it back, and the limit applies to the new worker as well
  const starting = client.start();
  workers[1].reply({ engine: '0.1.0' });
  await starting;
  const again = client.call('compile_note', ['x', '{}']);
  t.mock.timers.tick(5000);
  await assert.rejects(again, /still busy/);
  assert.equal(workers[1].terminated, true);
});

test('the limit is per call, counts running time only, and leaves the boot alone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, workers } = setup();
  client.timeout = 1000;
  const starting = client.start();
  const early = client.call('compile_note', ['x', '{}']);   // waits for the boot
  t.mock.timers.tick(60000);                                // a slow download is not a stuck call
  assert.equal(workers[0].terminated, false);
  workers[0].reply({ engine: '0.1.0' });
  await starting;

  const second = client.call('compile_note', ['y', '{}']);
  t.mock.timers.tick(900);
  workers[0].reply('one');                                  // in time: the clock starts again for the next
  assert.equal(await early, 'one');
  t.mock.timers.tick(900);
  assert.equal(workers[0].terminated, false);
  workers[0].reply('two');
  assert.equal(await second, 'two');
  t.mock.timers.tick(60000);                                // nothing running: nothing to give up on
  assert.equal(client.status.state, 'ready');

  client.timeout = 0;                                       // 0: wait for as long as it takes
  const patient = client.call('compile_note', ['z', '{}']);
  t.mock.timers.tick(10 * 60000);
  assert.equal(workers[0].terminated, false);
  workers[0].reply('three');
  assert.equal(await patient, 'three');
});

test('calling a stopped engine is an error, not a hang', async () => {
  const { client } = setup();
  await assert.rejects(client.call('compile_note'), /not running/);
});
