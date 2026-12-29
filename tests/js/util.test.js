import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clamp, debounce, escapeHtml, formatCount, hashString, timeAgo, uid } from '../../src/core/util.js';

test('clamp keeps a value inside its bounds', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-3, 0, 10), 0);
  assert.equal(clamp(42, 0, 10), 10);
});

test('debounce runs once, with the last arguments', async () => {
  const calls = [];
  const fn = debounce((value) => calls.push(value), 15);
  fn('a');
  fn('b');
  fn('c');
  assert.equal(fn.pending(), true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(calls, ['c']);
  assert.equal(fn.pending(), false);
});

test('debounce.flush runs immediately and cancel drops the call', () => {
  const calls = [];
  const fn = debounce((value) => calls.push(value), 1000);
  fn(1);
  fn.flush();
  assert.deepEqual(calls, [1]);
  fn(2);
  fn.cancel();
  fn.flush();
  assert.deepEqual(calls, [1]);
});

test('escapeHtml neutralises markup', () => {
  assert.equal(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`), '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;');
});

test('uid values are unique and carry the prefix', () => {
  const ids = new Set(Array.from({ length: 500 }, () => uid('n_')));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.match(id, /^n_[0-9a-z]+$/);
});

test('formatCount groups thousands', () => {
  assert.equal(formatCount(1234567), '1,234,567');
});

test('timeAgo picks a sensible unit', () => {
  const now = Date.UTC(2026, 11, 29, 12, 0, 0);
  assert.equal(timeAgo(now - 5_000, now), 'just now');
  assert.equal(timeAgo(now - 10 * 60_000, now), '10 min ago');
  assert.equal(timeAgo(now - 3 * 3_600_000, now), '3 h ago');
  assert.equal(timeAgo(now - 26 * 3_600_000, now), 'yesterday');
  assert.equal(timeAgo(now - 5 * 86_400_000, now), '5 days ago');
  assert.match(timeAgo(now - 90 * 86_400_000, now), /2026/);
});

test('hashString is stable and spreads similar inputs', () => {
  assert.equal(hashString(''), '811c9dc5');
  assert.equal(hashString('lemma'), hashString('lemma'));
  assert.notEqual(hashString('lemma 1'), hashString('lemma 2'));
  assert.match(hashString('x'), /^[0-9a-f]{8}$/);
});
