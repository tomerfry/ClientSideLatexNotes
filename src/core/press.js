/*
 * One press does one thing.
 *
 * A key that is held down is one press, and the keyboard repeats it. What it
 * repeats belongs where the press began. When that place is gone (Enter chose
 * what a question offered and the question closed, a key was given to a
 * command and the listening is over) the focus is somewhere else, and the
 * repeats would act there: a held Enter types lines into the note, a held F5
 * loads the page again. They are nobody's instead, and are taken at the
 * window before anything hears them.
 *
 * Two things make a repeat nobody's. Whoever took the key says so (`spend`):
 * that holds wherever the focus is afterwards, also where it has come back.
 * And the focus has moved since the key went down. The keys whose business is
 * to move the focus are left alone in that: Tab and the arrows go on through
 * a list while they are held.
 */

const MOVING = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const nameOf = (event) => event.code || event.key || '';
const placeOf = (event) => event.target ?? null;

export function createPress() {
  let began = null;      // the key that went down last, and where: { name, place }
  let spent = false;
  return {
    /** What this key was pressed for is done: whatever it repeats is nobody's. */
    spend(event) {
      began = { name: nameOf(event), place: placeOf(event) };
      spent = true;
    },
    /**
     * Whether this keydown is the rest of a press, and nobody's. Every keydown is to be asked
     * about, in the order they come, before anything else hears them.
     */
    rest(event) {
      if (!event.repeat) {
        began = { name: nameOf(event), place: placeOf(event) };
        spent = false;
        return false;
      }
      // A press that did not begin here (the key went down in another window) is left as it is.
      if (!began || began.name !== nameOf(event)) return false;
      if (spent) return true;
      if (event.isComposing) return false;
      return began.place !== placeOf(event) && !MOVING.has(event.key);
    },
  };
}

/** The presses of this page. */
export const press = createPress();

/**
 * Keep the rule for everything `target` hears: to be called before anything else listens there
 * for keys. What is nobody's goes no further, and is not the browser's either.
 */
export function keepPresses(target = globalThis, keeper = press) {
  const onKey = (event) => {
    if (!keeper.rest(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  target.addEventListener('keydown', onKey, true);
  return () => target.removeEventListener('keydown', onKey, true);
}
