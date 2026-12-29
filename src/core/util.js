/* Small pure helpers shared by the UI modules (unit-tested in tests/js). */

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Trailing-edge debounce. The returned function has .cancel() and .flush(). */
export function debounce(fn, wait) {
  let timer = null;
  let lastArgs = null;
  const run = () => {
    timer = null;
    const args = lastArgs;
    lastArgs = null;
    fn(...args);
  };
  const debounced = (...args) => {
    lastArgs = args;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(run, typeof wait === 'function' ? wait() : wait);
  };
  debounced.cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    lastArgs = null;
  };
  debounced.flush = () => {
    if (timer === null) return;
    clearTimeout(timer);
    run();
  };
  debounced.pending = () => timer !== null;
  return debounced;
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** Short, sortable, collision-resistant id (time prefix + random suffix). */
export function uid(prefix = '') {
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return `${prefix}${time}${rand}`;
}

/** 1234 -> "1,234"; used for word / character counts. */
export function formatCount(n) {
  return Number(n).toLocaleString('en-US');
}

/** Human "time ago" for note lists. `now` is injectable for tests. */
export function timeAgo(timestamp, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return days === 1 ? 'yesterday' : `${days} days ago`;
  return new Date(timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * A name inside a sentence of the interface: a name in Hebrew keeps its own
 * order, and its last "?" or "1" stays with it, whatever is written around it.
 */
export function isolate(text) {
  return `\u2068${text}\u2069`;
}

/** Stable 32-bit FNV-1a hash of a string, as 8 hex digits. */
export function hashString(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
