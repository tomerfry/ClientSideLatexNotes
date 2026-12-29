/* The draggable divider between the editor and the preview.
 *
 * The split is the share of the workspace the editor gets, in percent. It can
 * be dragged, moved with the arrow keys when the divider has focus, and reset
 * with a double click. `axis()` says how the panes are laid out right now:
 * 'x' (editor left), 'x-reverse' (editor right) or 'y' (editor on top).
 */

import { clamp } from '../core/util.js';

export function splitFromPointer(rect, x, y, axis) {
  if (axis === 'y') return ((y - rect.top) / Math.max(1, rect.height)) * 100;
  const share = ((x - rect.left) / Math.max(1, rect.width)) * 100;
  return axis === 'x-reverse' ? 100 - share : share;
}

export function attachSplitter({ handle, container, axis, min = 15, max = 85, reset = 50, get, preview, commit }) {
  const limit = (value) => clamp(Math.round(value * 10) / 10, min, max);
  let dragging = false;

  const describe = (value) => {
    handle.setAttribute('aria-valuemin', String(min));
    handle.setAttribute('aria-valuemax', String(max));
    handle.setAttribute('aria-valuenow', String(Math.round(value)));
    handle.setAttribute('aria-orientation', axis() === 'y' ? 'horizontal' : 'vertical');
  };
  describe(get());

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('dragging');
    container.classList.add('resizing');
    event.preventDefault();
  });
  handle.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    preview(limit(splitFromPointer(container.getBoundingClientRect(), event.clientX, event.clientY, axis())));
  });
  const finish = (event) => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    container.classList.remove('resizing');
    const value = limit(splitFromPointer(container.getBoundingClientRect(), event.clientX, event.clientY, axis()));
    commit(value);
    describe(value);
  };
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    container.classList.remove('resizing');
    preview(get());
  });
  handle.addEventListener('dblclick', () => {
    commit(reset);
    describe(reset);
  });
  handle.addEventListener('keydown', (event) => {
    const forward = axis() === 'y' ? 'ArrowDown' : axis() === 'x-reverse' ? 'ArrowLeft' : 'ArrowRight';
    const backward = axis() === 'y' ? 'ArrowUp' : axis() === 'x-reverse' ? 'ArrowRight' : 'ArrowLeft';
    let value;
    if (event.key === forward) value = get() + 2;
    else if (event.key === backward) value = get() - 2;
    else if (event.key === 'Home') value = min;
    else if (event.key === 'End') value = max;
    else return;
    event.preventDefault();
    commit(limit(value));
    describe(limit(value));
  });

  return { describe };
}
