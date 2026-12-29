/* A popup menu: a short list of actions, opened at a button or where the
 * pointer is. One menu is open at a time; it closes on a choice, on Escape,
 * and on anything that happens outside it.
 *
 *   openMenu(button, [
 *     { label: 'Duplicate', icon: 'duplicate', run },
 *     { label: 'By name', checked: true, run },
 *     null,                                        // a separator
 *     { label: 'Delete', icon: 'trash', danger: true, run },
 *   ]);
 */

import { h } from '../core/dom.js';
import { icon } from './icons.js';

const GAP = 4;
let closeCurrent = null;

export function openMenu(anchor, items, { point = null, align = 'start' } = {}) {
  closeCurrent?.();

  const menu = h('div', { class: 'menu', role: 'menu', tabIndex: -1 });
  const buttons = [];
  for (const item of items) {
    if (!item) {
      menu.append(h('div', { class: 'menu-separator', role: 'separator' }));
      continue;
    }
    if (item.heading) {
      menu.append(h('div', { class: 'menu-heading', role: 'presentation' }, item.heading));
      continue;
    }
    const checkable = 'checked' in item;
    const button = h(
      'button',
      {
        class: ['menu-item', item.danger && 'danger'],
        type: 'button',
        role: checkable ? 'menuitemradio' : 'menuitem',
        'aria-checked': checkable ? String(Boolean(item.checked)) : null,
        disabled: Boolean(item.disabled),
        tabIndex: -1,
      },
      checkable ? icon(item.checked ? 'check' : 'blank') : icon(item.icon ?? 'blank'),
      h('span', { class: 'menu-label' }, item.label),
      item.hint ? h('kbd', item.hint) : null,
    );
    button.addEventListener('click', () => {
      close();
      item.run?.();
    });
    buttons.push(button);
    menu.append(button);
  }

  const enabled = () => buttons.filter((button) => !button.disabled);
  const move = (step) => {
    const list = enabled();
    if (list.length === 0) return;
    const index = list.indexOf(document.activeElement);
    list[(index + step + list.length) % list.length].focus();
  };

  let closed = false;
  function close({ refocus = true } = {}) {
    if (closed) return;
    closed = true;
    closeCurrent = null;
    document.removeEventListener('pointerdown', outside, true);
    removeEventListener('blur', away);
    removeEventListener('resize', away);
    document.removeEventListener('scroll', away, true);
    menu.remove();
    anchor?.setAttribute('aria-expanded', 'false');
    if (refocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
  }
  const outside = (event) => {
    if (!menu.contains(event.target)) close({ refocus: false });
  };
  const away = () => close({ refocus: false });

  menu.addEventListener('keydown', (event) => {
    const list = enabled();
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'Home') list[0]?.focus();
    else if (event.key === 'End') list[list.length - 1]?.focus();
    else if (event.key === 'Escape') close();
    else if (event.key === 'Tab') close();
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // A letter goes to the next action that begins with it.
      const letter = event.key.toLowerCase();
      const from = list.indexOf(document.activeElement);
      const next = [...list.slice(from + 1), ...list.slice(0, from + 1)]
        .find((button) => button.querySelector('.menu-label').textContent.trim().toLowerCase().startsWith(letter));
      next?.focus();
      if (!next) return;
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  menu.addEventListener('contextmenu', (event) => event.preventDefault());
  // A key that leads elsewhere (a command's) leaves no menu behind.
  menu.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) close({ refocus: false });
  });

  document.body.append(menu);
  place(menu, anchor, point, align);
  anchor?.setAttribute('aria-haspopup', 'menu');
  anchor?.setAttribute('aria-expanded', 'true');
  (enabled()[0] ?? menu).focus({ preventScroll: true });

  // Listen from the next task on: the click that opened the menu is still on its way.
  setTimeout(() => {
    if (closed) return;
    document.addEventListener('pointerdown', outside, true);
    addEventListener('blur', away);
    addEventListener('resize', away);
    document.addEventListener('scroll', away, true);
  }, 0);

  closeCurrent = close;
  return { element: menu, close };
}

/* Below the anchor (or at the point), moved back inside the window where it would leave it. */
function place(menu, anchor, point, align) {
  const { width, height } = menu.getBoundingClientRect();
  const space = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
  let left;
  let top;
  if (point) {
    left = point.x;
    top = point.y;
  } else {
    const box = anchor.getBoundingClientRect();
    left = align === 'end' ? box.right - width : box.left;
    top = box.bottom + GAP;
    if (top + height > space.height - GAP && box.top - GAP - height >= GAP) top = box.top - GAP - height;
  }
  menu.style.left = `${Math.round(Math.max(GAP, Math.min(left, space.width - width - GAP)))}px`;
  menu.style.top = `${Math.round(Math.max(GAP, Math.min(top, space.height - height - GAP)))}px`;
}
