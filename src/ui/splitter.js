/* The draggable divider between the editor and the preview.
 *
 * The split is the share of the workspace the editor gets, in percent. It can
 * be dragged, moved with the arrow keys when the divider has focus, and reset
 * with a double click. `axis()` says how the panes are laid out right now:
 * 'x' (editor left), 'x-reverse' (editor right) or 'y' (editor on top).
 *
 * Neither pane can be made smaller than it can be used: the split stops
 * `MIN_SIZE` pixels from either edge, where there is room for two such panes.
 */

import { clamp } from '../core/util.js';

export const MIN_SIZE = { x: 200, y: 90 };

/** The lowest and highest split a workspace of `size` pixels allows. */
export function splitLimits(size, minSize, min = 15, max = 85) {
  const room = size > 0 ? Math.min(50, (minSize / size) * 100) : 0;
  return [Math.max(min, Math.ceil(room * 10) / 10), Math.min(max, Math.floor((100 - room) * 10) / 10)];
}

export function splitFromPointer(rect, x, y, axis) {
  if (axis === 'y') return ((y - rect.top) / Math.max(1, rect.height)) * 100;
  const share = ((x - rect.left) / Math.max(1, rect.width)) * 100;
  return axis === 'x-reverse' ? 100 - share : share;
}

export function attachSplitter({ handle, container, axis, min = 15, max = 85, reset = 50, get, preview, commit }) {
  const limits = () => {
    const rect = container.getBoundingClientRect();
    return axis() === 'y' ? splitLimits(rect.height, MIN_SIZE.y, min, max) : splitLimits(rect.width, MIN_SIZE.x, min, max);
  };
  const limit = (value) => clamp(Math.round(value * 10) / 10, ...limits());
  let dragging = false;

  const describe = (value) => {
    const [low, high] = limits();
    handle.setAttribute('aria-valuemin', String(Math.round(low)));
    handle.setAttribute('aria-valuemax', String(Math.round(high)));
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
    else if (event.key === 'Home') value = 0;
    else if (event.key === 'End') value = 100;
    else return;
    event.preventDefault();
    commit(limit(value));
    describe(limit(value));
  });

  return { describe };
}
