/* A question that has to be answered before anything else: a modal dialog.
 * The browser's own <dialog> keeps the focus inside it and closes on Escape. */

import { h } from '../core/dom.js';

/**
 * Call `handler` when the backdrop of a modal dialog is clicked: pressed and
 * released outside the dialog's box. A click on the dialog's own margin is not
 * one, and neither is a selection dragged out of it.
 */
export function onBackdropClick(dialog, handler) {
  const outside = (event) => {
    const box = dialog.getBoundingClientRect();
    return event.target === dialog
      && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom);
  };
  let pressed = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressed = outside(event);
  });
  dialog.addEventListener('click', (event) => {
    if (pressed && outside(event)) handler();
    pressed = false;
  });
}

/**
 * Ask a yes-or-no question. Resolves to true if it was confirmed.
 * With `danger`, the answer that changes nothing has the focus.
 * `body` is what the question is about, where a sentence does not show it: nodes, under the text.
 */
export function confirmDialog({ title, text, body = null, confirm = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const yes = h('button', { class: ['btn', danger ? 'danger' : 'primary'], type: 'button' }, confirm);
    const no = h('button', { class: 'btn', type: 'button' }, cancel);
    const heading = h('h2', { class: 'dialog-title', id: 'dialog-title' }, title);
    const dialog = h(
      'dialog',
      { class: 'dialog', 'aria-labelledby': 'dialog-title' },
      heading,
      text ? h('p', { class: 'dialog-text' }, text) : null,
      body,
      h('div', { class: 'dialog-actions' }, no, yes),
    );
    const before = document.activeElement;
    yes.addEventListener('click', () => dialog.close('confirm'));
    no.addEventListener('click', () => dialog.close('cancel'));
    onBackdropClick(dialog, () => dialog.close('cancel'));
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (before?.isConnected) before.focus({ preventScroll: true });
      resolve(dialog.returnValue === 'confirm');
    });
    document.body.append(dialog);
    dialog.showModal();
    (danger ? no : yes).focus();
  });
}
