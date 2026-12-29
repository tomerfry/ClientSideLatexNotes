/* Lemma: the pieces, put together.
 *
 *   editor ──text──▶ compiler ──▶ engine (Python, in a worker)
 *      ▲                              │ blocks + problems
 *      └── problems, cursor ◀── preview ◀┘
 */

import { nextDiagnostic } from '../vendor/codemirror/codemirror.js';
import { LiveCompiler } from './app/compiler.js';
import { loadDraft, saveDraft } from './app/draft.js';
import { h } from './core/dom.js';
import { SCHEMA } from './core/settings-schema.js';
import { Settings } from './core/settings.js';
import { debounce } from './core/util.js';
import { createCompletion } from './editor/completion.js';
import { createEditor } from './editor/editor.js';
import { EngineClient } from './engine/client.js';
import { Preview } from './preview/preview.js';
import { icon } from './ui/icons.js';
import { mountShell } from './ui/shell.js';
import { attachSplitter } from './ui/splitter.js';
import { describeBuild, loadBuildInfo } from './version.js';

const WELCOME = new URL('../assets/notes/welcome.tex', import.meta.url);
const DEFAULT_TITLE = 'Lemma \u2014 live LaTeX notes';

function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;   // storage is blocked: settings last for this visit only
  }
}

async function firstText(storage) {
  const draft = storage && loadDraft(storage);
  if (draft) return draft.text;
  try {
    const response = await fetch(WELCOME);
    return response.ok ? await response.text() : '';
  } catch {
    return '';
  }
}

function layoutSwitch(settings) {
  const modes = [
    ['editor', 'code', 'Editor only'],
    ['split', 'columns', 'Editor and preview'],
    ['preview', 'eye', 'Preview only'],
  ];
  const buttons = modes.map(([mode, name, label]) => h(
    'button',
    { class: 'btn icon ghost', type: 'button', title: label, 'aria-label': label, dataset: { mode }, onClick: () => settings.set('layout.mode', mode) },
    icon(name),
  ));
  settings.watch('layout.mode', (value) => {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.mode === value));
  }, { immediate: true });
  return h('div', { class: 'segmented', role: 'group', 'aria-label': 'Panes' }, buttons);
}

export async function startApp(root) {
  const storage = browserStorage();
  const settings = new Settings({ schema: SCHEMA, storage });
  const shell = mountShell(root);
  const [build, text] = await Promise.all([loadBuildInfo(), firstText(storage)]);
  shell.setVersion(describeBuild(build));

  /* ── layout ─────────────────────────────────────────────── */
  const applyLayout = () => {
    shell.workspace.dataset.mode = settings.get('layout.mode');
    shell.workspace.dataset.side = settings.get('layout.previewSide');
    shell.workspace.style.setProperty('--split', `${settings.get('layout.split')}%`);
  };
  applyLayout();
  settings.watch('layout.', applyLayout);
  shell.topbarActions.append(layoutSwitch(settings));
  attachSplitter({
    handle: shell.splitter,
    container: shell.workspace,
    axis: () => {
      const direction = getComputedStyle(shell.workspace).flexDirection;
      if (direction.startsWith('column')) return 'y';
      return direction === 'row-reverse' ? 'x-reverse' : 'x';
    },
    get: () => settings.get('layout.split'),
    preview: (value) => shell.workspace.style.setProperty('--split', `${value}%`),
    commit: (value) => settings.set('layout.split', value),
  });

  /* ── engine, editor, preview ────────────────────────────── */
  const engine = new EngineClient({
    pyodideUrl: settings.get('engine.pyodideUrl'),
    engineUrl: new URL('../python/', import.meta.url),
    cacheKey: build.commit === 'dev' ? '' : build.commit,
    timeout: settings.get('engine.timeout') * 1000,
  });
  settings.watch('engine.timeout', (seconds) => {
    engine.timeout = seconds * 1000;
  });

  let shown = null;          // { result, snapshot, math } for what the preview shows
  let compiler = null;

  const showProblems = (list) => {
    editor.setDiagnostics(shown.snapshot.id, list);
    const count = (...severities) => list.filter((problem) => severities.includes(problem.severity)).length;
    shell.setProblems(
      { errors: count('error'), warnings: count('warning'), notes: count('info', 'hint') },
      () => {
        nextDiagnostic(editor.view);
        editor.focus();
      },
    );
  };

  const preview = new Preview({
    parent: shell.previewPane,
    settings,
    onJump: (pos) => shown && editor.reveal(editor.mapPos(shown.snapshot.id, pos)),
    onDiagnostics: (math) => {
      if (!shown) return;
      shown.math = math;
      showProblems([...shown.result.diagnostics, ...math]);
    },
  });

  let cursorFrame = 0;
  const syncCursor = () => {
    cursorFrame = 0;
    const { state } = editor.view;
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    shell.setCursor(line.number, head - line.from + 1);
    if (shown) preview.setCursor(editor.mapBack(shown.snapshot.id, head));
  };

  // Without storage, or with it full, the note lasts as long as the tab: say so.
  const NOT_KEPT = 'The browser will not store the note (its storage is full or switched off): it is lost when this tab closes.';
  if (!storage) shell.setSaveProblem(NOT_KEPT);
  const saveSoon = debounce(() => shell.setSaveProblem(saveDraft(editor.text, storage) ? null : NOT_KEPT), 600);
  const compileNow = () => {
    saveSoon.flush();
    compiler.run();
    return true;
  };

  const editor = createEditor({
    parent: shell.editorPane,
    text,
    settings,
    // Suggestions come from the engine; their formulas are typeset as the preview's are.
    completion: createCompletion({ engine, settings, renderMath: (tex, display) => preview.renderMath(tex, display) }),
    keys: [
      { key: 'Mod-Enter', run: compileNow, preventDefault: true },
      { key: 'Mod-s', run: compileNow, preventDefault: true },
    ],
    onChange: () => {
      compiler.changed();
      if (storage) saveSoon();
    },
    onCursor: () => {
      if (!cursorFrame) cursorFrame = requestAnimationFrame(syncCursor);
    },
  });

  compiler = new LiveCompiler({
    engine,
    editor,
    settings,
    onResult: (result, snapshot) => {
      shown = { result, snapshot, math: null };
      preview.setNotice(null);
      preview.update(result, snapshot.text, editor.mapBack(snapshot.id, editor.cursor));
      if (shown.math === null) showProblems(result.diagnostics);   // formulas are still being typeset
      shell.setCompileTime(result.stats.ms);
      shell.setCounts(result.stats);
      document.title = result.title ? `${result.title} \u2014 Lemma` : DEFAULT_TITLE;
      if (result.crashed) console.error('The engine failed on this note:\n', result.trace);
    },
    onError: (error) => {
      if (engine.status.state !== 'error') console.error(error);
    },
  });

  settings.watch('document.', () => compiler.run());
  settings.watch('preview.live', (live) => {
    if (live && compiler.stale) compiler.run();
  });

  const startEngine = () => {
    engine.start({ pyodideUrl: settings.get('engine.pyodideUrl') }).catch(() => { /* shown by onStatus */ });
    compiler.run();
  };

  let engineFailed = false;
  let engineWasUp = false;     // since the last start: tells a crash from a failure to start
  engine.onStatus((status) => {
    if (status.state === 'ready') {
      shell.setEngineStatus('ready', `Engine ready \u00b7 Python ${status.info?.python ?? ''}`.trim());
      // After a failure the note on screen is still what was last compiled: show it again.
      if (engineFailed && shown) preview.setNotice(null);
      engineFailed = false;
      engineWasUp = true;
    } else if (status.state === 'loading') {
      engineWasUp = false;
      shell.setEngineStatus('loading', status.message);
      if (!shown || engineFailed) {
        preview.setNotice({
          busy: true,
          title: 'Starting the Python engine',
          text: `${status.message}\u2026 The first visit downloads the Python runtime (about 6 MB); after that it starts from the browser's cache.`,
        });
      }
    } else if (status.state === 'error') {
      engineFailed = true;
      shell.setEngineStatus('error', engineWasUp ? 'Engine stopped' : 'Engine failed to start');
      preview.setNotice({
        tone: 'error',
        title: engineWasUp ? 'The engine stopped working' : 'The engine could not start',
        text: status.message.split('\n')[0],
        action: { label: engineWasUp ? 'Restart it' : 'Try again', run: startEngine },
      });
      engineWasUp = false;
    } else {
      shell.setEngineStatus('idle', status.message);
    }
  });

  addEventListener('pagehide', () => saveSoon.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveSoon.flush();
  });

  syncCursor();
  startEngine();
  editor.focus();

  const app = { settings, engine, editor, preview, compiler, shell };
  globalThis.lemma = app;   // for the console, and for the browser tests
  return app;
}
