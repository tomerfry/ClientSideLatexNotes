/* The sidebar: a few panels (the notes, the outline) behind tabs.
 *
 * On a wide screen it sits beside the workspace, and whether it is shown is a
 * setting. On a narrow one it is a drawer over the workspace: it opens when
 * asked for and closes again when something in it was chosen, so being open
 * is not something to remember there.
 */

import { h } from '../core/dom.js';
import { icon } from './icons.js';

const NARROW = '(max-width: 760px)';

/** panels: `[{ id, label, icon, panel: { element, render } }]` */
export function mountSidebar({ sidebar, toggle, backdrop, settings, panels }) {
  const narrow = matchMedia(NARROW);
  let drawerOpen = false;

  const tabs = panels.map(({ id, label, icon: name, panel }) => {
    const button = h('button', {
      class: 'sidebar-tab', type: 'button', role: 'tab', id: `sidebar-tab-${id}`, 'aria-controls': `sidebar-panel-${id}`,
    }, icon(name), label);
    panel.element.id = `sidebar-panel-${id}`;
    panel.element.setAttribute('role', 'tabpanel');
    panel.element.setAttribute('aria-labelledby', button.id);
    button.addEventListener('click', () => settings.set('layout.sidebarPanel', id));
    return { id, button, panel };
  });
  const close = h('button', { class: 'btn icon ghost sidebar-close', type: 'button', title: 'Close', 'aria-label': 'Close the sidebar' }, icon('close'));
  const tablist = h('div', { class: 'sidebar-tabs', role: 'tablist', 'aria-label': 'Sidebar' }, tabs.map((tab) => tab.button));
  sidebar.replaceChildren(h('div', { class: 'sidebar-head' }, tablist, close), ...tabs.map((tab) => tab.panel.element));

  const isOpen = () => (narrow.matches ? drawerOpen : settings.get('layout.sidebar'));

  function apply() {
    const open = isOpen();
    const active = tabs.find((tab) => tab.id === settings.get('layout.sidebarPanel')) ?? tabs[0];
    sidebar.hidden = !open;
    sidebar.classList.toggle('drawer', narrow.matches);
    sidebar.style.setProperty('--sidebar-w', `${settings.get('layout.sidebarWidth')}px`);
    backdrop.hidden = !(open && narrow.matches);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-pressed', String(open));
    for (const tab of tabs) {
      const selected = tab === active;
      tab.button.setAttribute('aria-selected', String(selected));
      tab.button.tabIndex = selected ? 0 : -1;
      tab.panel.element.hidden = !selected;
    }
    if (open) active.panel.render?.();
  }

  function setOpen(open, { focus = false } = {}) {
    const wasOpen = isOpen();
    if (narrow.matches) {
      drawerOpen = open;
      apply();
    } else {
      settings.set('layout.sidebar', open);      // apply() follows from the setting
    }
    if (!focus) return;
    if (open && !wasOpen) tabs.find((tab) => tab.button.tabIndex === 0)?.button.focus();
    else if (!open && wasOpen && sidebar.contains(document.activeElement)) toggle.focus();
  }

  toggle.addEventListener('click', () => setOpen(!isOpen(), { focus: narrow.matches }));
  close.addEventListener('click', () => setOpen(false, { focus: true }));
  backdrop.addEventListener('click', () => setOpen(false));
  sidebar.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && narrow.matches && !event.defaultPrevented) {
      setOpen(false);
      toggle.focus();
    }
  });
  tablist.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const index = tabs.findIndex((tab) => tab.button === document.activeElement);
    const next = tabs[(index + step + tabs.length) % tabs.length];
    settings.set('layout.sidebarPanel', next.id);
    next.button.focus();
    event.preventDefault();
  });

  const onNarrow = () => {
    drawerOpen = false;
    apply();
  };
  narrow.addEventListener('change', onNarrow);
  const stop = settings.watch(['layout.sidebar', 'layout.sidebarPanel', 'layout.sidebarWidth'], apply);
  apply();

  return {
    isOpen,
    setOpen,
    /** Open the sidebar on a panel. */
    show(id, options) {
      settings.set('layout.sidebarPanel', id);
      setOpen(true, options);
    },
    /** Something was chosen: a drawer has done its work. */
    chosen() {
      if (narrow.matches && drawerOpen) setOpen(false);
    },
    get narrow() {
      return narrow.matches;
    },
    destroy() {
      stop();
      narrow.removeEventListener('change', onNarrow);
    },
  };
}
