/* Lemma: the pieces, put together.
 *
 *   library ──a note──▶ editor ──text──▶ compiler ──▶ engine (Python, in a worker)
 *      ▲                  │  ▲                            │ blocks + problems
 *      └────── text ──────┘  └── problems, cursor ◀── preview ◀┘
 *
 * There are two places: the notes, and the lessons (src/ui/lesson-room.js),
 * which have an editor and pages of their own and ask the same engine. One of
 * the two is shown; the address of the page says which (#/note/…, #/lessons,
 * #/lesson/…), so that Back leads from one to the other.
 */

import { Transaction, nextDiagnostic } from '../vendor/codemirror/codemirror.js';
import { mountAppearance } from './app/appearance.js';
import { COMMANDS } from './app/command-list.js';
import { createCommands } from './app/commands.js';
import { LiveCompiler } from './app/compiler.js';
import { dropDraft, loadDraft } from './app/draft.js';
import {
  commandsPage, createRecent, helpPage, lessonsPage, notesPage, outlinePage, settingsPage, themesPage,
} from './app/palette-pages.js';
import { AUTO, THEMES } from './app/themes.js';
import { createTransfer } from './app/transfer.js';
import { h } from './core/dom.js';
import { keepPresses } from './core/press.js';
import { SCHEMA } from './core/settings-schema.js';
import { Settings } from './core/settings.js';
import { isolate } from './core/util.js';
import { createCompletion } from './editor/completion.js';
import { createEditor } from './editor/editor.js';
import { EngineClient } from './engine/client.js';
import { loadCourse } from './lessons/course.js';
import { PROGRESS_KEY, createProgress } from './lessons/progress.js';
import { lessonRoute, routeOf } from './lessons/task.js';
import { Library, nameOf, storageJournal, tabChannel } from './notes/library.js';
import { MemoryStore, openNoteStore } from './notes/store.js';
import { hebrewAhead } from './preview/fonts.js';
import { Preview } from './preview/preview.js';
import { confirmDialog } from './ui/dialog.js';
import { icon } from './ui/icons.js';
import { createLessonRoom } from './ui/lesson-room.js';
import { openMenu } from './ui/menu.js';
import { createNotesPanel } from './ui/notes-panel.js';
import { createOutlinePanel } from './ui/outline-panel.js';
import { createPalette } from './ui/palette.js';
import { openSettings } from './ui/settings-dialog.js';
import { mountShell } from './ui/shell.js';
import { mountSidebar } from './ui/sidebar.js';
import { attachSplitter } from './ui/splitter.js';
import { createToasts } from './ui/toast.js';
import { describeBuild, loadBuildInfo } from './version.js';

const WELCOME = new URL('../assets/notes/welcome.tex', import.meta.url);
const WELCOME_ID = 'welcome';
/* The notes that come with Lemma: where each is, and what it is called until its text says. */
const SHIPPED = {
  welcome: { id: WELCOME_ID, url: WELCOME, file: 'Welcome to Lemma' },
  hebrew: { id: 'example-hebrew', url: new URL('../assets/notes/hebrew.tex', import.meta.url), file: 'A note in Hebrew' },
};
const DRAFT_ID = 'draft';
const DEFAULT_TITLE = 'Lemma \u2014 live LaTeX notes';
const LAST_NOTE = 'lemma.lastNote';
const ROUTE = /^#\/note\/([A-Za-z0-9_-]{1,64})$/;

function webStorage(name) {
  try {
    return globalThis[name] ?? null;
  } catch {
    return null;   // storage is blocked: settings last for this visit only
  }
}

async function welcomeText(url = WELCOME) {
  try {
    const response = await fetch(url);
    return response.ok ? await response.text() : '';
  } catch {
    return '';
  }
}

/* The notes, from the browser's storage; in memory, and saying so, where that cannot be read. */
async function openLibrary(settings, storage) {
  const options = {
    channel: tabChannel(),
    saveDelay: () => settings.get('notes.saveDelay'),
    trashDays: () => settings.get('notes.trashDays'),
  };
  const library = new Library({ store: await openNoteStore(), journal: storageJournal(storage), ...options });
  try {
    await library.load();
    return library;
  } catch (error) {
    library.close();
    const reason = `The notes stored in this browser could not be read (${error?.message || error?.name || 'unknown reason'}).`;
    const fallback = new Library({ store: new MemoryStore({ reason }), ...options });
    await fallback.load();
    return fallback;
  }
}

/* A first visit begins with the welcome note; a visit after an earlier version, with its draft. */
async function firstNotes(library, storage) {
  if (library.size > 0) return;
  // Each under one id in every tab: two tabs opened at once make one note of it, not two.
  const draft = storage && loadDraft(storage);
  if (draft) {
    library.add([{ id: DRAFT_ID, text: draft.text, updated: draft.savedAt }]);
    if (await library.flush()) dropDraft(storage);
    return;
  }
  const text = await welcomeText();
  library.add([{ id: WELCOME_ID, text, file: text ? 'Welcome to Lemma' : '' }]);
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
  const storage = webStorage('localStorage');
  const session = webStorage('sessionStorage');
  const settings = new Settings({ schema: SCHEMA, storage });
  // A setting changed in another tab is changed in this one. From the first moment: a change that
  // came while this tab was starting, and was missed, would be undone by the first thing this tab stores.
  addEventListener('storage', (event) => {
    if (event.storageArea === storage && (event.key === null || event.key === settings.storageKey)) settings.reload();
  });
  const appearance = mountAppearance({ settings });
  const shell = mountShell(root);
  const toasts = createToasts(document.body);
  const commands = createCommands();
  settings.onKept((kept) => {
    // The settings dialog says it itself, where it can be read: a toast is drawn behind a dialog.
    if (kept || document.querySelector('dialog.settings[open]')) return;
    toasts.show('The settings could not be stored: the browser\u2019s storage is full, or closed to this page. What is set holds until the page is closed.', { tone: 'error', duration: 14_000 });
  });

  const [build, library] = await Promise.all([loadBuildInfo(), openLibrary(settings, storage)]);
  await firstNotes(library, storage);
  shell.setVersion(describeBuild(build));

  /* ── which note is open ─────────────────────────────────── */
  const usable = (id) => {
    const note = id ? library.get(id) : null;
    return note && !note.trashed ? note : null;
  };
  const remembered = () => {
    try {
      return session?.getItem(LAST_NOTE) ?? storage?.getItem(LAST_NOTE) ?? null;
    } catch {
      return null;
    }
  };
  const first = usable(ROUTE.exec(location.hash)?.[1]) ?? usable(remembered()) ?? library.list()[0] ?? library.create();
  let current = first.id;
  const places = new Map();      // where the cursor was in each note opened in this visit

  /* ── layout ─────────────────────────────────────────────── */
  const applyLayout = () => {
    shell.workspace.dataset.mode = settings.get('layout.mode');
    shell.workspace.dataset.side = settings.get('layout.previewSide');
    shell.workspace.style.setProperty('--split', `${settings.get('layout.split')}%`);
  };
  applyLayout();
  settings.watch(['layout.mode', 'layout.previewSide', 'layout.split'], applyLayout);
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
  let room = null;           // the lessons: made further down, when there is what they are made of
  let away = null;           // where the note was, in its source and on its page, when it was left for the lessons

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

  /* To a heading or a theorem of the note, in the source and in the preview. */
  const goToEntry = (entry) => {
    if (!shown) return;
    editor.reveal(editor.mapPos(shown.snapshot.id, entry.pos));
    preview.scrollToId(entry.id);
  };
  const outline = createOutlinePanel({
    onJump: (entry) => {
      goToEntry(entry);
      sidebar.chosen();
    },
  });

  let cursorFrame = 0;
  const syncCursor = () => {
    cursorFrame = 0;
    const { state } = editor.view;
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    shell.setCursor(line.number, head - line.from + 1);
    if (!shown) return;
    const pos = editor.mapBack(shown.snapshot.id, head);
    preview.setCursor(pos);
    outline.setActive(pos);
  };

  const compileNow = () => {
    library.flush();
    compiler.run();
    return true;
  };

  let appKey = () => false;       // runs the command a key stands for: set where the commands are
  const editor = createEditor({
    parent: shell.editorPane,
    text: first.text,
    settings,
    dark: appearance.theme.dark,
    onKey: (event) => appKey(event),
    // The editor's commands have their keys from the same table, read the same way.
    commandFor: (event) => {
      const command = commands.target(event);
      return command?.scope === 'editor' ? command.id : null;
    },
    // Suggestions come from the engine; their formulas are typeset as the preview's are.
    completion: createCompletion({ engine, settings, renderMath: (tex, display) => preview.renderMath(tex, display) }),
    onChange: (update) => {
      compiler.changed();
      // What another tab wrote is in the library already: it came from there.
      if (!update.transactions.some((transaction) => transaction.annotation(Transaction.remote))) library.edit(current, editor.text);
    },
    onCursor: () => {
      if (!cursorFrame) cursorFrame = requestAnimationFrame(syncCursor);
    },
  });

  appearance.onTheme((theme) => editor.setDark(theme.dark));

  const titleOf = (result) => {
    const note = library.get(current);
    return result?.title || (note ? nameOf(note) : '');
  };
  /* What the page is called: after the lesson, in the lessons; after the note, in the notes. */
  const showTitle = () => {
    const name = room?.isOpen ? room.title() : titleOf(shown?.result);
    document.title = name ? `${name} \u2014 Lemma` : DEFAULT_TITLE;
  };

  compiler = new LiveCompiler({
    engine,
    editor,
    settings,
    // A note with Hebrew in it: its face is fetched while the engine starts, or compiles.
    ahead: hebrewAhead(settings),
    onResult: (result, snapshot) => {
      shown = { result, snapshot, math: null };
      preview.setNotice(null);
      preview.update(result, snapshot.text, editor.mapBack(snapshot.id, editor.cursor));
      if (shown.math === null) showProblems(result.diagnostics);   // formulas are still being typeset
      shell.setCompileTime(result.stats.ms);
      shell.setCounts(result.stats);
      outline.update(result.outline, result.dir);
      outline.setActive(editor.mapBack(snapshot.id, editor.cursor));
      if (!result.crashed) library.setTitle(current, result.title);   // a note is called what its text says
      showTitle();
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

  /* ── notes ──────────────────────────────────────────────── */
  const remember = (id, history) => {
    try {
      session?.setItem(LAST_NOTE, id);
      storage?.setItem(LAST_NOTE, id);
    } catch {
      // Not remembered: the next visit opens the note changed last.
    }
    const route = `#/note/${id}`;
    if (location.hash === route || history === 'none') return;
    globalThis.history[history === 'replace' ? 'replaceState' : 'pushState'](null, '', route);
  };

  /**
   * Show a note in the editor. `history`: 'push' (a step Back returns from), 'replace', or 'none'.
   * Whoever is in the lessons is taken to the notes by it, unless it is `behind`: then the note
   * is changed where it is not seen, and the lesson stays.
   */
  function openNote(id, { focus = true, history = 'push', behind = false } = {}) {
    const note = usable(id);
    if (!note) return false;
    const unseen = behind && room.isOpen;
    if (note.id !== current) {
      const left = library.get(current);
      places.set(current, editor.place);
      away = null;            // what was kept of the place in a note is not the place in another
      current = note.id;
      compiler.reset();
      shown = null;
      editor.setText(note.text);
      editor.place = places.get(note.id);
      preview.setStale();
      preview.scroller.scrollTop = 0;
      outline.update([]);
      compiler.run();
      syncCursor();
      // A note that was begun and left without a word in it is not kept.
      if (left && !left.trashed && left.text.trim() === '') {
        places.delete(left.id);
        library.remove(left.id);
      }
    }
    remember(note.id, unseen ? 'none' : history);
    notes.setCurrent(note.id);
    if (unseen) return true;
    leaveLessons();
    showTitle();
    sidebar.chosen();
    if (focus) editor.focus();
    return true;
  }

  /* There is always a note open: the one changed last, or a new one. */
  const openAnother = (options) => openNote((library.list()[0] ?? library.create()).id, options);

  const transfer = createTransfer({ library, engine, settings, toasts, open: openNote, current: () => current });

  const NOT_KEPT = 'It is lost when this tab closes: download what you want to keep.';
  const showSaveState = () => {
    if (!library.persistent) shell.setSaveState('unsaved', `${library.reason ?? 'The browser gives no storage.'} ${NOT_KEPT}`);
    else if (library.failure) shell.setSaveState('unsaved', `The browser could not store the notes (${library.failure.message || library.failure.name}). ${NOT_KEPT}`);
    else shell.setSaveState(library.pending ? 'saving' : 'saved');
  };

  library.on('change', (ids, origin) => {
    showSaveState();
    if (!ids.includes(current)) return;
    const note = usable(current);
    if (!note) openAnother({ focus: false, history: 'replace', behind: true });        // thrown away, here or in another tab
    else if (origin === 'remote' && note.text !== editor.text) editor.syncText(note.text);
  });
  library.on('saved', showSaveState);
  library.on('failed', showSaveState);
  library.on('conflict', (copy) => {
    toasts.show('Another tab changed this note at the same time. Its version is kept as a note of its own.', {
      duration: 20_000,
      action: { label: 'Show it', run: () => openNote(copy.id) },
    });
  });
  // A note deleted here that another tab had written in is not deleted. Where that was asked
  // for (it was in the trash), it is said; an empty note that was merely left needs no words.
  library.on('spared', (note, was) => {
    if (!was?.trashed) return;
    toasts.show(`\u201c${isolate(nameOf(note))}\u201d was not deleted: another tab has written in it since.`, {
      duration: 20_000,
      action: note.trashed ? null : { label: 'Show it', run: () => openNote(note.id) },
    });
  });

  function trashNote(id) {
    const note = library.get(id);
    if (!note || note.trashed) return;
    const wasOpen = id === current;
    library.trash(id);
    toasts.show(`\u201c${isolate(nameOf(note))}\u201d is in the trash.`, {
      action: {
        label: 'Undo',
        run: () => {
          library.restore(id);
          if (wasOpen) openNote(id);
        },
      },
    });
  }

  async function removeNote(id) {
    const note = library.get(id);
    if (!note) return;
    const sure = await confirmDialog({
      title: `Delete \u201c${isolate(nameOf(note))}\u201d for good?`,
      text: 'It is taken out of the trash and cannot be brought back.',
      confirm: 'Delete for good',
      danger: true,
    });
    if (sure) library.remove(id);
  }

  async function emptyTrash() {
    const thrown = library.trashed().length;
    if (thrown === 0) return;
    const sure = await confirmDialog({
      title: thrown === 1 ? 'Delete the note in the trash for good?' : `Delete the ${thrown} notes in the trash for good?`,
      text: 'They cannot be brought back.',
      confirm: 'Empty the trash',
      danger: true,
    });
    if (sure) library.emptyTrash();
  }

  function newNote() {
    openNote(library.create().id);
    globalThis.navigator?.storage?.persist?.().catch(() => {});       // ask the browser not to clear the notes
  }

  /* Open one of the notes that come with Lemma: the copy in the library, if it is as it came. */
  async function openShipped({ id, url, file }) {
    const text = await welcomeText(url);
    if (!text) {
      toasts.show('That note could not be loaded. Are you online?', { tone: 'error' });
      return;
    }
    const { added } = library.add([{ id, text, file }]);
    const note = added[0] ?? library.list().find((entry) => entry.text === text) ?? library.trashed().find((entry) => entry.text === text);
    if (!note) return;
    if (note.trashed) library.restore(note.id);
    openNote(note.id);
  }

  async function printNote() {
    await compiler.run();              // what is printed is what is written
    preview.typesetAll();
    globalThis.print();
  }

  const notes = createNotesPanel({
    library,
    settings,
    actions: {
      open: (id) => openNote(id),
      create: newNote,
      duplicate: (id) => {
        const copy = library.duplicate(id);
        if (copy) openNote(copy.id);
      },
      download: transfer.downloadNote,
      pin: (id, pinned) => library.pin(id, pinned),
      trash: trashNote,
      restore: (id) => library.restore(id),
      remove: removeNote,
      emptyTrash,
      importFiles: () => transfer.importFiles(),
      exportAll: transfer.exportAll,
      welcome: () => openShipped(SHIPPED.welcome),
      hebrew: () => openShipped(SHIPPED.hebrew),
    },
  });

  const sidebar = mountSidebar({
    sidebar: shell.sidebar,
    toggle: shell.sidebarToggle,
    backdrop: shell.sidebarBackdrop,
    settings,
    panels: [
      { id: 'notes', label: 'Notes', icon: 'note', panel: notes },
      { id: 'outline', label: 'Outline', icon: 'outline', panel: outline },
    ],
  });

  /* ── the lessons: the other place there is ──────────────── */
  const progress = createProgress({ storage });
  // What was solved in another tab is solved in this one.
  addEventListener('storage', (event) => {
    if (event.storageArea === storage && (event.key === null || event.key === PROGRESS_KEY)) progress.reload();
  });
  const lessonsButton = h('button', { class: 'btn ghost', id: 'open-lessons', type: 'button', 'aria-pressed': 'false' }, icon('lessons'), h('span', 'Lessons'));
  let lessonHere = null;      // the lesson that was open when the lessons were last left, in this visit
  /* Which of the two places is shown, said wherever it shows. */
  const showPlace = () => {
    const inLessons = room.isOpen;
    if (inLessons) lessonHere = room.current;
    root.dataset.place = inLessons ? 'lessons' : 'notes';
    lessonsButton.setAttribute('aria-pressed', String(inLessons));
    showTitle();
  };
  room = createLessonRoom({
    parent: root,
    settings,
    engine,
    progress,
    loadCourse: () => loadCourse({ base: new URL('../lessons/', import.meta.url), cacheKey: build.commit === 'dev' ? '' : build.commit }),
    navigate: (id) => goLessons(id),
    onPlace: showPlace,
    dark: () => appearance.theme.dark,
    onKey: (event) => appKey(event),
    commandFor: (event) => {
      const command = commands.target(event);
      return command?.scope === 'editor' ? command.id : null;
    },
    keyOf: (id) => commands.hint(id),
    restartEngine: () => startEngine(),
  });
  appearance.onTheme((theme) => room.setDark(theme.dark));

  /** Show the lessons: one of them, or (null) all of them to choose from. `history` as for a note. */
  function goLessons(id = null, { history = 'push', focus = true } = {}) {
    if (!room.isOpen) {
      library.flush();
      away = { place: editor.place, preview: preview.scroller.scrollTop };
      sidebar.chosen();
    }
    const route = routeOf(id);
    if (history !== 'none' && location.hash !== route) globalThis.history[history === 'replace' ? 'replaceState' : 'pushState'](null, '', route);
    return room.show(id, { focus }).then((what) => {
      // No such lesson: the address says what is shown in its place.
      if (what === 'unknown' && lessonRoute(location.hash)?.lesson === id) globalThis.history.replaceState(null, '', routeOf(null));
      return what;
    });
  }
  /* The notes again, as they were left: a pane that was not shown has forgotten how far it was scrolled. */
  function leaveLessons() {
    if (!room.isOpen) return;
    room.hide();
    if (away) {
      editor.place = away.place;
      preview.scroller.scrollTop = away.preview;
    }
    away = null;
  }

  /* ── the palette: a field that finds a note, a command, a heading, a theme, a setting, a lesson ── */
  const showSettings = (focus = null) => openSettings({ settings, version: build.version, focus });
  const pages = [
    notesPage({ library, settings, current: () => current, open: (id) => openNote(id) }),
    commandsPage({ commands, recent: createRecent({ storage }) }),
    outlinePage({
      outline: () => shown?.result.outline ?? [],
      dir: () => shown?.result.dir ?? 'ltr',
      // The line it is on now: the note may have been written in since it was compiled.
      lineOf: (entry) => editor.view.state.doc.lineAt(Math.min(editor.mapPos(shown.snapshot.id, entry.pos), editor.view.state.doc.length)).number,
      go: goToEntry,
    }),
    themesPage({ settings, appearance, prefersDark: () => globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true }),
    settingsPage({ settings, open: showSettings }),
    lessonsPage({ course: () => room.course, load: () => room.load(), progress, open: (id) => goLessons(id) }),
  ];
  pages.push(helpPage({ pages: () => pages, go: (id) => palette.open(id), hint: (id) => commands.hint(`palette.${id}`) }));
  const palette = createPalette({ pages, back: 'commands' });

  /* ── commands: what menus, buttons, keys and the palette run ──
   * What there is to run, and the keys it comes with, is in src/app/command-list.js. Here each
   * command of the application gets what it does; the editor's own are the editor's to do. */
  const setMode = (mode) => () => settings.set('layout.mode', mode);
  /* The source, where only the note is shown. */
  const showSource = () => {
    if (settings.get('layout.mode') === 'preview') settings.set('layout.mode', 'split');
  };
  /* A command of the source's, run from a menu or the palette: it needs the source to be there
     (its key does not: that is a key only where the text is). In a lesson the source is the
     lesson's. */
  const inSource = (id) => () => {
    if (room.isOpen) {
      room.run('write');
      room.editor?.run(id);
      return;
    }
    showSource();
    editor.run(id);
  };
  /* The note `step` places on in the list, as the sidebar orders it; round the ends. */
  const openBeside = (step) => {
    const list = library.list({ sort: settings.get('notes.sort') });
    const at = list.findIndex((note) => note.id === current);
    if (list.length > 1) openNote(list[(at + step + list.length) % list.length].id);
  };
  const actions = {
    'palette.commands': () => palette.toggle('commands'),
    'palette.notes': () => palette.toggle('notes'),
    'palette.outline': () => palette.toggle('outline'),
    'palette.themes': () => palette.toggle('themes'),
    'palette.settings': () => palette.toggle('settings'),
    'palette.lessons': () => palette.toggle('lessons'),
    'notes.search': () => {
      if (room.isOpen) openNote(current, { focus: false });     // out of the lessons, with the address of the note
      sidebar.show('notes');
      notes.focusSearch();
    },
    'outline.show': () => sidebar.show('outline', { focus: true }),
    'focus.source': () => {
      if (room.isOpen) {
        room.run('write');
        return;
      }
      showSource();
      editor.focus();
    },
    'note.next': () => openBeside(1),
    'note.previous': () => openBeside(-1),
    'note.new': newNote,
    'note.duplicate': () => openNote(library.duplicate(current).id),
    'note.download': () => transfer.downloadNote(current),
    'note.print': printNote,
    'note.trash': () => trashNote(current),
    'compile.now': () => (room.isOpen ? room.run('check') : compileNow()),
    // In, to where one was; and out again, to the note that is open.
    'lessons.open': () => (room.isOpen ? openNote(current) : goLessons(lessonHere)),
    'lessons.continue': async () => {
      const course = await room.load().catch(() => null);        // not there: the room says so
      goLessons(course?.nextUp((id) => progress.isDone(id), progress.last) ?? null);
    },
    'lessons.map': () => goLessons(null),
    'lesson.hint': () => room.run('hint'),
    'lesson.answer': () => room.run('answer'),
    'lesson.reset': () => room.run('reset'),
    'lesson.next': () => room.run('next'),
    'lesson.previous': () => room.run('previous'),
    'notes.import': () => transfer.importFiles(),
    'notes.export': transfer.exportAll,
    'notes.welcome': () => openShipped(SHIPPED.welcome),
    'notes.hebrew': () => openShipped(SHIPPED.hebrew),
    'notes.emptyTrash': emptyTrash,
    'sidebar.toggle': () => sidebar.setOpen(!sidebar.isOpen(), { focus: true }),
    'view.editor': setMode('editor'),
    'view.split': setMode('split'),
    'view.preview': setMode('preview'),
    'settings.open': () => showSettings(),
    'settings.keys': () => showSettings('keys.bindings'),
    'engine.restart': () => startEngine(),
  };
  /* The commands that cannot always run: not offered, and their keys do nothing, while they cannot. */
  const inNotes = () => !room.isOpen;
  const inText = () => !room.isOpen || room.can('write');      // there is a source to run it in
  const possible = {
    'notes.emptyTrash': () => library.trashed().length > 0,
    'note.next': () => inNotes() && library.list().length > 1,
    'note.previous': () => inNotes() && library.list().length > 1,
    'compile.now': () => !room.isOpen || room.can('check'),
    'focus.source': inText,
    'lessons.map': () => !room.isOpen || room.can('map'),
    'lesson.hint': () => room.can('hint'),
    'lesson.answer': () => room.can('answer'),
    'lesson.reset': () => room.can('reset'),
    'lesson.next': () => room.can('next'),
    'lesson.previous': () => room.can('previous'),
  };
  // What is about the note that is open, or about the panes it is shown in, is nothing to do in a lesson.
  for (const id of ['note.duplicate', 'note.download', 'note.print', 'note.trash', 'outline.show', 'palette.outline', 'sidebar.toggle', 'view.editor', 'view.split', 'view.preview']) {
    possible[id] = inNotes;
  }
  for (const command of COMMANDS) {
    const run = command.scope === 'editor' ? inSource(command.id) : actions[command.id];
    if (!run) throw new Error(`the command ${command.id} does nothing`);
    commands.register({ ...command, run, enabled: command.scope === 'editor' ? inText : possible[command.id] });
  }
  for (const id of Object.keys(actions)) if (!commands.get(id)) throw new Error(`${id} is not in the list of commands`);

  /* The keys: what the commands came with, and what the settings say instead. */
  const hinted = [];        // [element, what it does, the id of the command]: buttons that name their key
  commands.onBindings(() => {
    for (const [element, label, id] of hinted) element.title = commands.hint(id) ? `${label} (${commands.hint(id)})` : label;
    room.hintKeys();
  });
  settings.watch('keys.bindings', (table) => commands.bind(table), { immediate: true });
  /* A button that says which key does the same, whatever that key is just now. */
  const withHint = (element, label, id) => {
    hinted.push([element, label, id]);
    element.title = commands.hint(id) ? `${label} (${commands.hint(id)})` : label;
    return element;
  };

  const entry = (id, name, extra = {}) => ({ label: commands.get(id).title, icon: name, hint: commands.hint(id), run: () => commands.run(id), ...extra });
  const noteMenu = h('button', { class: 'btn icon ghost', id: 'note-menu', type: 'button', title: 'This note', 'aria-label': 'This note' }, icon('more'));
  noteMenu.addEventListener('click', () => openMenu(noteMenu, [
    entry('note.new', 'plus'),
    entry('note.duplicate', 'duplicate'),
    entry('note.download', 'download'),
    entry('note.print', 'print'),
    null,
    entry('notes.import', 'upload'),
    entry('notes.export', 'download'),
    null,
    entry('note.trash', 'trash', { danger: true }),
  ], { align: 'end' }));
  const themeMenu = h('button', { class: 'btn icon ghost', id: 'theme-menu', type: 'button', title: 'Theme', 'aria-label': 'Theme' }, icon('theme'));
  themeMenu.addEventListener('click', () => {
    const chosen = settings.get('appearance.theme');
    const choose = (id) => () => settings.set('appearance.theme', id);
    openMenu(themeMenu, [
      ...THEMES.map((theme) => ({ label: theme.name, checked: chosen === theme.id, run: choose(theme.id) })),
      null,
      { label: 'Match the system', checked: chosen === AUTO, run: choose(AUTO) },
      null,
      { label: 'Colours, fonts, paper\u2026', icon: 'settings', run: () => showSettings('appearance.theme') },
    ], { align: 'end' });
  });
  const settingsButton = withHint(
    h('button', { class: 'btn icon ghost', id: 'open-settings', type: 'button', 'aria-label': 'Settings' }, icon('settings')),
    'Settings',
    'settings.open',
  );
  settingsButton.addEventListener('click', () => showSettings());
  const paletteButton = withHint(
    h('button', { class: 'btn icon ghost', id: 'open-palette', type: 'button', 'aria-label': 'Every command' }, icon('command')),
    'Every command',
    'palette.commands',
  );
  paletteButton.addEventListener('click', () => palette.open('commands'));
  withHint(lessonsButton, 'Lessons: learn LaTeX by writing it', 'lessons.open');
  lessonsButton.addEventListener('click', () => commands.run('lessons.open'));
  shell.topbarActions.append(lessonsButton, layoutSwitch(settings), paletteButton, themeMenu, settingsButton, noteMenu);

  appKey = (event) => {
    if (event.defaultPrevented || event.isComposing) return false;      // not half of a composed character
    // No command runs behind a question or a menu that waits for its answer. Its key is not the
    // browser's there either (Ctrl+P would print the page behind the question), but the question
    // hears it: the settings listen for a key to give to a command. The palette is the exception,
    // for the keys that lead to its pages: the one that opened it closes it, another shows its own.
    const over = document.querySelector('dialog[open], .menu');
    const inPalette = over === palette.element;
    const may = !over ? undefined : inPalette ? (command) => command.id.startsWith('palette.') : () => false;
    if (!commands.handle(event, may) || (over && !inPalette)) return false;
    event.stopPropagation();
    return true;
  };
  // First of all, one press does one thing (core/press.js): what a held key repeats once it was
  // taken, or once the focus has gone elsewhere, is nobody's.
  keepPresses();
  // Before the editor sees the key: a command's key means the same wherever the focus is, and
  // the editor reads a key by the character it makes, which Caps Lock changes. In the source,
  // someone who edits with the keys of Vim or Emacs has those first: there the editor asks for
  // the application's keys itself (onKey), once Vim or Emacs have had no use for the key.
  addEventListener('keydown', (event) => {
    const inSourceText = editor.view.contentDOM.contains(event.target) || Boolean(room.editor?.view.contentDOM.contains(event.target));
    if (settings.get('editor.keymap') !== 'default' && inSourceText) return;
    appKey(event);
  }, true);

  /* ── files dropped on the window ────────────────────────── */
  const dropTarget = h('div', { class: 'drop-target', hidden: true }, h('div', { class: 'drop-card' }, icon('upload'), h('b', 'Drop to import'), 'LaTeX files become notes; a zip of notes is unpacked.'));
  document.body.append(dropTarget);
  const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
  let dragDepth = 0;
  const endDrag = () => {
    dragDepth = 0;
    dropTarget.hidden = true;
  };
  // A question that waits for its answer is not the place to drop notes: the page behind it cannot be reached.
  const asking = () => document.querySelector('dialog[open]') !== null;
  addEventListener('dragenter', (event) => {
    if (!carriesFiles(event) || asking()) return;
    dragDepth += 1;
    dropTarget.hidden = false;
  });
  addEventListener('dragleave', (event) => {
    if (!carriesFiles(event)) return;
    dragDepth -= 1;
    if (dragDepth <= 0) endDrag();
  });
  addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();                     // or the browser opens the file instead
    event.dataTransfer.dropEffect = asking() ? 'none' : 'copy';
  }, true);
  addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();                    // not text for the editor to insert: files to import
    endDrag();
    if (!asking()) transfer.importFiles([...event.dataTransfer.files]);
  }, true);

  /* ── the engine's state ─────────────────────────────────── */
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
      transfer.nameNotes();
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

  /* ── the page's own comings and goings ──────────────────── */
  addEventListener('pagehide', () => {
    library.park();
    room.flush();
  });
  // The window is left for another one, which may stand beside it with the same lesson open:
  // what was written here is kept now, so that it is there before a word is typed there.
  addEventListener('blur', () => room.flush());
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    // Back from where the browser keeps pages it may show again: other tabs have gone on meanwhile.
    settings.reload();
    library.refresh();
    progress.reload();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      library.flush();
      room.flush();
      return;
    }
    // Other tabs may have written while this one was away: their notes, their settings, their lessons.
    settings.reload();
    library.refresh();
    progress.reload();
  });
  addEventListener('hashchange', () => {
    const lessons = lessonRoute(location.hash);
    if (lessons) {
      goLessons(lessons.lesson, { history: 'none' });
      return;
    }
    const id = ROUTE.exec(location.hash)?.[1];
    // An address that names no note there is: the note that is open, and its address.
    if (!openNote(id, { history: 'none' })) openNote(current, { history: 'replace' });
  });
  addEventListener('beforeprint', () => preview.typesetAll());

  showSaveState();
  syncCursor();
  startEngine();
  // An address that leads to the lessons is kept: the note is opened behind them.
  const toLessons = lessonRoute(location.hash);
  openNote(current, { history: toLessons ? 'none' : 'replace', focus: !toLessons });
  if (toLessons) goLessons(toLessons.lesson, { history: 'none' });
  else showPlace();

  const app = { settings, appearance, engine, editor, preview, compiler, shell, library, commands, palette, sidebar, toasts, openNote, room, progress, goLessons };
  globalThis.lemma = app;   // for the console, and for the browser tests
  return app;
}
