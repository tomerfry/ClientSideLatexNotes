/* A minimal event emitter. on() returns its own remover. */

export class Emitter {
  #listeners = new Map();

  on(type, handler) {
    let set = this.#listeners.get(type);
    if (!set) this.#listeners.set(type, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }

  emit(type, ...args) {
    const set = this.#listeners.get(type);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        handler(...args);
      } catch (error) {
        // One broken listener must not stop the others (or the emitter's caller).
        console.error(`listener for "${type}" failed`, error);
      }
    }
  }
}
