/* The application frame: top bar, workspace panes and status bar. Feature
 * modules mount themselves into the regions returned by mountShell(). */

import { h } from '../core/dom.js';
import { icon } from './icons.js';

function brand() {
  const mark = icon('logo');
  mark.setAttribute('class', 'brand-mark');
  return h('div', { class: 'brand', title: 'Lemma' }, mark, 'Lemma', h('span', { class: 'brand-tag' }, 'live LaTeX notes'));
}

function welcome() {
  const mark = icon('logo');
  mark.setAttribute('class', 'welcome-mark');
  return h(
    'div',
    { class: 'welcome' },
    mark,
    h('h1', 'Lemma'),
    h('p', 'Live LaTeX notes, compiled in your browser by a Python engine. Nothing leaves your machine.'),
  );
}

export function mountShell(root) {
  const topbarActions = h('div', { class: 'topbar-group', id: 'topbar-actions' });
  const topbar = h('header', { class: 'topbar' }, brand(), h('div', { class: 'topbar-spacer' }), topbarActions);

  const sidebar = h('aside', { class: 'sidebar', id: 'sidebar', hidden: true });
  const editorPane = h('section', { class: 'pane pane-editor', id: 'pane-editor', 'aria-label': 'Editor' });
  const previewPane = h('section', { class: 'pane pane-preview', id: 'pane-preview', 'aria-label': 'Preview' }, welcome());
  const splitter = h('div', { class: 'splitter', id: 'splitter', role: 'separator', 'aria-orientation': 'vertical' });
  const workspace = h('main', { class: 'workspace', id: 'workspace' }, editorPane, splitter, previewPane);

  const engineDot = h('span', { class: 'status-dot', dataset: { state: 'idle' } });
  const engineText = h('span', 'engine not started');
  const versionText = h('span', { class: 'status-item' });
  const statusbar = h(
    'footer',
    { class: 'statusbar' },
    h('span', { class: 'status-item', id: 'status-engine' }, engineDot, engineText),
    h('span', { class: 'status-spacer' }),
    versionText,
  );

  root.replaceChildren(topbar, sidebar, workspace, statusbar);

  return {
    topbar, topbarActions, sidebar, workspace, editorPane, previewPane, splitter, statusbar,
    setEngineStatus(state, text) {
      engineDot.dataset.state = state;
      engineText.textContent = text;
    },
    setVersion(text) {
      versionText.textContent = text;
    },
  };
}
