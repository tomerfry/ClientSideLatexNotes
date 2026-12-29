/* The application frame: top bar, sidebar, workspace panes and status bar.
 * Feature modules mount themselves into the regions returned by mountShell(). */

import { h } from '../core/dom.js';
import { formatCount } from '../core/util.js';
import { icon } from './icons.js';

function brand() {
  const mark = icon('logo');
  mark.setAttribute('class', 'brand-mark');
  return h('div', { class: 'brand', title: 'Lemma' }, mark, h('span', { class: 'brand-name' }, 'Lemma'), h('span', { class: 'brand-tag' }, 'live LaTeX notes'));
}

const plural = (count, word) => `${formatCount(count)} ${word}${count === 1 ? '' : 's'}`;

export function mountShell(root) {
  const topbarActions = h('div', { class: 'topbar-group', id: 'topbar-actions' });
  const sidebarToggle = h('button', {
    class: 'btn icon ghost', id: 'sidebar-toggle', type: 'button', 'aria-controls': 'sidebar', 'aria-expanded': 'false',
    title: 'Notes and outline', 'aria-label': 'Notes and outline',
  }, icon('menu'));
  const topbar = h('header', { class: 'topbar' }, sidebarToggle, brand(), h('div', { class: 'topbar-spacer' }), topbarActions);

  const sidebar = h('aside', { class: 'sidebar', id: 'sidebar', 'aria-label': 'Notes and outline', hidden: true });
  const sidebarBackdrop = h('div', { class: 'sidebar-backdrop', hidden: true });
  const editorPane = h('section', { class: 'pane pane-editor', id: 'pane-editor', 'aria-label': 'Editor' });
  const previewPane = h('section', { class: 'pane pane-preview', id: 'pane-preview', 'aria-label': 'Preview' });
  const splitter = h('div', {
    class: 'splitter', id: 'splitter', role: 'separator', tabIndex: 0,
    'aria-orientation': 'vertical', 'aria-label': 'Resize the editor and the preview', 'aria-controls': 'pane-editor',
  });
  const workspace = h('main', { class: 'workspace', id: 'workspace' }, editorPane, splitter, previewPane);

  const engineDot = h('span', { class: 'status-dot', dataset: { state: 'idle' } });
  const engineText = h('span', 'engine not started');
  const problems = h('button', { class: 'status-item status-button', id: 'status-problems', type: 'button', hidden: true });
  // "Saved" changes with every pause in typing, so it is not announced; "Not saved" is.
  const saved = h('span', { class: 'status-item status-saved', id: 'status-saved' });
  const unsaved = h('span', { class: 'status-item status-unsaved', id: 'status-unsaved', role: 'status', hidden: true }, icon('warning'), 'Not saved');
  const timing = h('span', { class: 'status-item', id: 'status-timing', title: 'Time the engine took to compile the note' });
  const position = h('span', { class: 'status-item', id: 'status-position' });
  const counts = h('span', { class: 'status-item', id: 'status-counts' });
  const versionText = h('span', { class: 'status-item status-version' });
  const statusbar = h(
    'footer',
    { class: 'statusbar' },
    h('span', { class: 'status-item', id: 'status-engine', role: 'status' }, engineDot, engineText),
    problems,
    saved,
    unsaved,
    h('span', { class: 'status-spacer' }),
    timing, position, counts, versionText,
  );

  root.replaceChildren(topbar, sidebar, workspace, statusbar, sidebarBackdrop);

  let problemsAction = null;
  problems.addEventListener('click', () => problemsAction?.());

  return {
    topbar, topbarActions, sidebar, sidebarToggle, sidebarBackdrop, workspace, editorPane, previewPane, splitter, statusbar,

    setEngineStatus(state, text) {
      engineDot.dataset.state = state;
      engineText.textContent = text;
    },

    /** Show how many problems the note has; `onClick` goes to the next one. */
    setProblems({ errors = 0, warnings = 0, notes = 0 }, onClick = null) {
      problemsAction = onClick;
      problems.hidden = false;
      const parts = [];
      if (errors) parts.push(h('span', { class: 'status-count', dataset: { severity: 'error' } }, icon('close'), String(errors)));
      if (warnings) parts.push(h('span', { class: 'status-count', dataset: { severity: 'warning' } }, icon('warning'), String(warnings)));
      if (notes) parts.push(h('span', { class: 'status-count', dataset: { severity: 'info' } }, icon('info'), String(notes)));
      if (parts.length === 0) {
        problems.replaceChildren(h('span', { class: 'status-count', dataset: { severity: 'ok' } }, icon('check'), 'No problems'));
        problems.title = 'The note compiles cleanly';
        problems.disabled = true;
        return;
      }
      const words = [errors && plural(errors, 'error'), warnings && plural(warnings, 'warning'), notes && plural(notes, 'note')];
      problems.replaceChildren(...parts);
      problems.title = `${words.filter(Boolean).join(', ')} \u2014 click to go to the next one`;
      problems.disabled = false;
    },

    /**
     * Whether what was typed is stored: 'saved', 'saving', or 'unsaved' with
     * the reason it cannot be stored.
     */
    setSaveState(state, reason = '') {
      unsaved.hidden = state !== 'unsaved';
      unsaved.title = reason;
      saved.hidden = state === 'unsaved';
      if (saved.dataset.state === state || state === 'unsaved') return;
      saved.dataset.state = state;
      if (state === 'saving') saved.replaceChildren('Saving\u2026');
      else saved.replaceChildren(icon('check'), 'Saved');
    },

    setCompileTime(ms) {
      timing.textContent = ms == null ? '' : `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
    },

    setCursor(line, column) {
      position.textContent = `Ln ${line}, Col ${column}`;
    },

    setCounts({ words, formulas }) {
      counts.textContent = `${plural(words, 'word')} \u00b7 ${plural(formulas, 'formula')}`;
    },

    setVersion(text) {
      versionText.textContent = text;
    },
  };
}
