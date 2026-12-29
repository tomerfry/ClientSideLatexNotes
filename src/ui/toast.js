/* Short messages that need no answer: what just happened, and a way to take
 * it back. They are announced to screen readers and go away by themselves. */

import { h } from '../core/dom.js';
import { icon } from './icons.js';

const DEFAULT_MS = 7000;

export function createToasts(parent = document.body) {
  const region = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  parent.append(region);

  /**
   * Show `text`. `action: { label, run }` adds a button (Undo); `tone` is
   * 'info', 'ok' or 'error'. Returns `{ dismiss }`.
   */
  function show(text, { action = null, tone = 'info', duration = DEFAULT_MS } = {}) {
    let timer = 0;
    const dismiss = () => {
      clearTimeout(timer);
      toast.remove();
    };
    const toast = h(
      'div',
      { class: 'toast', dataset: { tone } },
      h('span', { class: 'toast-text' }, text),
      action ? h('button', { class: 'btn ghost toast-action', type: 'button', onClick: () => { dismiss(); action.run(); } }, action.label) : null,
      h('button', { class: 'btn icon ghost toast-close', type: 'button', 'aria-label': 'Dismiss', onClick: dismiss }, icon('close')),
    );
    // Something that can be taken back stays while the pointer or the keyboard is on it.
    const arm = () => {
      clearTimeout(timer);
      if (duration > 0) timer = setTimeout(dismiss, duration);
    };
    toast.addEventListener('pointerenter', () => clearTimeout(timer));
    toast.addEventListener('pointerleave', arm);
    toast.addEventListener('focusin', () => clearTimeout(timer));
    toast.addEventListener('focusout', arm);
    region.append(toast);
    while (region.children.length > 4) region.firstElementChild.remove();
    arm();
    return { dismiss, element: toast };
  }

  return { region, show };
}
