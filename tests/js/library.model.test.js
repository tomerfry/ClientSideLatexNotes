/* The notes library against a model: several tabs on one store do random
 * things in a random order (typing, pinning, the trash, deleting, writes
 * that are held or fail, tabs that close in the middle of a write), and when
 * all is quiet nothing that was typed may be missing.
 *
 * Checked once everything is written and every tab has heard of it, and
 * again after the next visit has taken back what closed pages left:
 *
 *   - every piece of text that was typed is in the store, unless a tab
 *     deleted a note that showed it;
 *   - no text is there twice;
 *   - every tab shows exactly what is stored, and has nothing left to write;
 *   - the journal is empty.
 *
 * A run is decided by its seed, so one that fails can be run again:
 *
 *   LEMMA_MODEL_RUNS=20000 LEMMA_MODEL_SEED=1 node --test tests/js/library.model.test.js
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Library, storageJournal } from '../../src/notes/library.js';
import { MemoryStore } from '../../src/notes/store.js';
import { hub, settle, shelf } from './library-helpers.js';

const RUNS = Number(process.env.LEMMA_MODEL_RUNS ?? 2000);
const FIRST = Number(process.env.LEMMA_MODEL_SEED ?? 1);
const RUN_TIMEOUT = 5000;

/* The same seed gives the same numbers (mulberry32). */
function numbers(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const tokensIn = (text) => text.match(/\[t\d+\]/g) ?? [];

/**
 * One run. With `eager`, every step waits long enough for work that is
 * queued to begin, which is another order of the same events.
 */
async function run(seed, { eager = false } = {}) {
  const random = numbers(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const chance = (share) => random() < share;
  const shared = new MemoryStore();
  const said = hub();
  const storage = shelf();
  const log = [];
  const problems = [];
  const typed = new Map();          // token -> { note, tab, released }: text is `released` once a tab deletes a note that shows it
  const tabs = [];
  let time = 1_000_000;
  let ids = 0;
  let revs = 0;
  let tokens = 0;
  let names = 0;

  async function open() {
    const tab = { name: `T${(names += 1)}`, gate: null, mode: 'alive', failing: 0 };
    // The store as this tab reaches it: its writes can be held, can fail, and can be cut off by the page closing.
    const store = {
      kind: 'memory',
      persistent: true,
      reason: null,
      all: () => shared.all(),
      get: (list) => shared.get(list),
      async write(batch) {
        if (tab.gate) await tab.gate.promise;
        if (tab.mode === 'dead') return new Promise(() => {});          // the page was gone before the write
        if (tab.failing > 0) {
          tab.failing -= 1;
          throw new Error('the write failed');
        }
        const result = await shared.write(batch);
        if (tab.mode === 'zombie') return new Promise(() => {});        // it was written; the page never learns
        return result;
      },
      close() {},
    };
    tab.lib = new Library({
      store,
      channel: said.channel(),
      journal: storageJournal(storage),
      saveDelay: 3_600_000,           // nothing is written unless a step says so
      trashDays: 0,
      now: () => (time += 1000),
      newId: () => `n${(ids += 1)}`,
      newRev: () => `r${(revs += 1)}`,
    });
    const recovered = await tab.lib.load();
    log.push(`${tab.name} opens; recovered ${JSON.stringify(recovered)}`);
    tabs.push(tab);
    return tab;
  }

  const live = () => tabs.filter((tab) => tab.mode === 'alive');
  const notesOf = (tab) => [...tab.lib.list(), ...tab.lib.trashed()];
  const hold = (tab) => {
    let release = null;
    const promise = new Promise((resolve) => { release = resolve; });
    tab.gate = { promise, release };
  };
  const release = (tab) => {
    const gate = tab.gate;
    tab.gate = null;
    gate?.release();
  };
  const type = (tab, note) => {
    const token = `[t${(tokens += 1)}]`;
    typed.set(token, { note, tab: tab.name, released: false });
    return token;
  };

  await open();
  await open();
  const steps = 25 + Math.floor(random() * 30);
  for (let step = 0; step < steps; step += 1) {
    if (eager) await shared.all();
    const alive = live();
    if (alive.length === 0) {
      await open();
      continue;
    }
    const tab = pick(alive);
    const { lib } = tab;
    const all = notesOf(tab);
    const usable = lib.list();
    const dice = random();
    if (dice < 0.08) {
      const empty = chance(0.3);
      const note = lib.create({ text: '' });
      if (!empty) lib.edit(note.id, type(tab, note.id));
      log.push(`${tab.name} create ${note.id} ${JSON.stringify(lib.get(note.id).text)}`);
    } else if (dice < 0.40 && usable.length > 0) {
      const note = pick(usable);
      const token = type(tab, note.id);
      lib.edit(note.id, `${note.text}${token}`);
      log.push(`${tab.name} edit ${note.id} +${token}`);
    } else if (dice < 0.46 && usable.length > 0) {
      const note = pick(usable);
      lib.pin(note.id, !note.pinned);
      log.push(`${tab.name} pin ${note.id} ${!note.pinned}`);
    } else if (dice < 0.50 && usable.length > 0) {
      const note = pick(usable);
      lib.setTitle(note.id, `title ${step}`);
      log.push(`${tab.name} title ${note.id}`);
    } else if (dice < 0.55 && usable.length > 0) {
      const note = pick(usable);
      lib.trash(note.id);
      log.push(`${tab.name} trash ${note.id}`);
    } else if (dice < 0.58 && lib.trashed().length > 0) {
      const note = pick(lib.trashed());
      lib.restore(note.id);
      log.push(`${tab.name} restore ${note.id}`);
    } else if (dice < 0.64 && all.length > 0) {
      // A delete lets go of what the note showed in this tab, and of nothing else.
      const note = pick(all);
      for (const token of tokensIn(note.text)) typed.get(token).released = true;
      lib.remove(note.id);
      log.push(`${tab.name} remove ${note.id} (it showed ${JSON.stringify(note.text)})`);
    } else if (dice < 0.74) {
      lib.flush().catch(() => {});
      log.push(`${tab.name} flush`);
      if (chance(0.6)) await settle();
    } else if (dice < 0.79) {
      if (tab.gate) {
        release(tab);
        log.push(`${tab.name} release`);
        await settle();
      } else {
        hold(tab);
        log.push(`${tab.name} hold`);
      }
    } else if (dice < 0.82) {
      tab.failing += 1;
      log.push(`${tab.name}: its next write fails`);
    } else if (dice < 0.90) {
      await said.deliver();
      log.push('the tabs hear of each other');
    } else if (dice < 0.94) {
      lib.refresh().catch(() => {});
      log.push(`${tab.name} refresh`);
      if (chance(0.5)) await settle();
    } else if (dice < 0.97) {
      // The page closes: it parks, and then its write lands or not, and the page learns of it or not.
      const end = pick(['dead', 'zombie', 'clean']);
      if (end !== 'clean') tab.mode = end;
      lib.park();
      release(tab);
      await settle();
      if (end === 'clean') tab.mode = 'closed';
      lib.close();
      log.push(`${tab.name} closes (${end})`);
    } else if (alive.length < 3) {
      await open();
    }
  }

  // Quiet: everything is released, written, heard, and read again.
  for (let round = 0; round < 5; round += 1) {
    for (const tab of live()) {
      release(tab);
      tab.failing = 0;
    }
    await settle();
    for (const tab of live()) await tab.lib.flush();
    await said.deliver();
    for (const tab of live()) await tab.lib.refresh();
    await settle();
  }
  log.push('--- quiet');

  async function check(when) {
    const records = await shared.all();
    const kept = new Set(records.flatMap((record) => tokensIn(record.text)));
    // Until the next visit, what a closed page left in the journal is not lost.
    if (when === 'quiet') for (const entry of storage.entries()) for (const token of tokensIn(entry.text ?? '')) kept.add(token);
    for (const [token, entry] of typed) {
      if (!entry.released && !kept.has(token)) problems.push(`${when}: ${token}, typed in ${entry.note} by ${entry.tab}, is lost`);
    }
    const seen = new Map();
    for (const record of records) {
      if (record.text && seen.has(record.text)) problems.push(`${when}: ${JSON.stringify(record.text)} is there twice, as ${seen.get(record.text)} and ${record.id}`);
      seen.set(record.text, record.id);
    }
    const stored = new Map(records.map((record) => [record.id, record]));
    for (const tab of live()) {
      const shown = new Map(notesOf(tab).map((note) => [note.id, note]));
      for (const [id, note] of shown) {
        const record = stored.get(id);
        if (!record) {
          problems.push(`${when}: ${tab.name} shows ${id}, which is not stored`);
          continue;
        }
        for (const field of ['text', 'pinned', 'trashed', 'title']) {
          if ((note[field] ?? null) !== (record[field] ?? null)) {
            problems.push(`${when}: ${tab.name} has ${id}.${field} = ${JSON.stringify(note[field])}, stored is ${JSON.stringify(record[field])}`);
          }
        }
      }
      for (const id of stored.keys()) if (!shown.has(id)) problems.push(`${when}: ${tab.name} does not show ${id}, which is stored`);
      if (tab.lib.pending) problems.push(`${when}: ${tab.name} still has something to write`);
    }
  }

  await check('quiet');
  // The next visit: what the pages that closed left in the journal is taken back.
  await open();
  await said.deliver();
  for (const tab of live()) await tab.lib.refresh();
  await settle();
  await check('next visit');
  const left = storage.entries().length;
  if (left > 0) problems.push(`next visit: ${left} journal entries are left`);
  for (const tab of tabs) tab.lib.close();
  return { problems, log };
}

test(`several tabs on one store: ${RUNS} random histories lose no text`, async () => {
  for (let seed = FIRST; seed < FIRST + RUNS; seed += 1) {
    let timer = null;
    const outcome = await Promise.race([
      run(seed, { eager: seed % 3 === 0 }),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ problems: ['the run never came to an end'], log: [] }), RUN_TIMEOUT); }),
    ]);
    clearTimeout(timer);
    assert.deepEqual(outcome.problems, [], `seed ${seed}${seed % 3 === 0 ? ' (eager)' : ''}:\n${outcome.log.join('\n')}`);
  }
});
