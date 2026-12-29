/* The lesson room: a lesson to read, a place to write, and what was written
 * as the page it makes, with what the lesson asks ticked as it comes true.
 *
 *   the lesson            your text              what it gives
 *   (a note; its          (an editor, the        (the page, as the
 *   examples can          same one the           notes have it)
 *   be changed)           notes have)
 *                         what is asked: ✓ ✓ ○
 *
 * A lesson is solved by what the text *is*, not by how it was typed: the
 * engine reads what was written and looks for what the lesson asks, in any
 * order and by any way of writing it. Nothing is locked, nothing is timed,
 * and nothing is lost by trying: the examples of the lesson are fields, a
 * hint is given when it is asked for, the answer can be looked at, and what
 * was written in a lesson is there when the lesson is opened again.
 *
 * The room is one of two things the application shows: this, or the notes.
 * It has its own editor and its own pages, made when the first lesson opens.
 */

import { LiveCompiler, wellFormed } from '../app/compiler.js';
import { h } from '../core/dom.js';
import { debounce } from '../core/util.js';
import { createCompletion } from '../editor/completion.js';
import { createEditor } from '../editor/editor.js';
import { SUPERSEDED } from '../engine/client.js';
import { liveDemos } from '../lessons/demos.js';
import { rich, richText } from '../lessons/rich.js';
import { lessonOptions, nextHint, taskView } from '../lessons/task.js';
import { Preview } from '../preview/preview.js';
import { confirmDialog } from './dialog.js';
import { icon } from './icons.js';
import { createLessonMap } from './lesson-map.js';

const TABS = [['read', 'Lesson'], ['write', 'Write'], ['see', 'Result']];
/* As styles/lessons.css has them: under the first the lesson and its result take turns beside
 * the text, under the second one part is shown at a time. */
const TABBED = '(max-width: 1180px)';
const NARROW = '(max-width: 760px)';

/**
 * `navigate(id | null)` is asked for when another lesson, or the map, is to be
 * shown: the application owns the address of the page, and answers by calling
 * `show`. `onPlace()` is called when what the room shows has changed.
 */
export function createLessonRoom({
  parent, settings, engine, progress, loadCourse, navigate, onPlace = () => {},
  dark = () => true, onKey = () => false, commandFor = () => null, keyOf = () => '', restartEngine = () => {},
}) {
  const OPTIONS = JSON.stringify(lessonOptions(settings.schema));

  let course = null;
  let courseLoading = null;
  let lessonsLoading = null;      // the lessons as the engine read them, by id
  let map = null;
  let parts = null;               // { guide, result, editor, compiler, demos }: made for the first lesson
  let isOpen = false;
  let current = null;             // the id of the lesson that is shown; null on the map
  let lesson = null;              // that lesson as the engine read it; null until it has
  let shown = null;               // { result, snapshot } of what the page of the result shows
  let check = null;               // what the engine last said of the goals
  let hints = [];                 // how many hints of each goal were asked for
  let looked = false;             // the answer was looked at since the lesson was opened
  let helped = false;             // …or what is in the editor was written after a look at it, another time
  let answerOpen = false;
  let wasMet = null;              // which goals held at the last look; null before the first look at a text
  let rows = [];
  let unkept = false;             // the text of the lesson has changed since it was last kept
  let stored = null;              // what is kept of the lesson, as far as this tab knows
  let guideShown = false;         // the text of the lesson is on its page
  let down = false;               // the engine has stopped
  let asking = false;             // whether to start over is being asked
  let asked = 0;                  // goes up with every call to show something: an earlier one that still waits is dropped
  let visit = 0;                  // goes up with every lesson that is opened: what an earlier one began is dropped
  let isDark = Boolean(dark());

  /* ── what it is made of ─────────────────────────────────── */
  const told = h('p', { class: 'spoken', role: 'status' });
  const say = (text) => {
    told.textContent = text;
  };
  const renderMath = (tex) => parts?.result.renderMath(tex) ?? null;
  const words = (text) => rich(text, renderMath);

  const title = h('h1', { class: 'lesson-title', id: 'lesson-title', tabIndex: -1 });
  const where = h('p', { class: 'lesson-where' });
  const needs = h('p', { class: 'lesson-needs', hidden: true });
  const toMap = h('button', { class: 'btn ghost lesson-back', type: 'button', onClick: () => navigate(null) }, icon('left'), h('span', 'All lessons'));
  const step = (name, label, to) => h('button', {
    class: 'btn icon ghost', type: 'button', dataset: { step: to }, 'aria-label': label, title: label, onClick: () => run(to),
  }, icon(name));
  const previous = step('left', 'The lesson before', 'previous');
  const next = step('right', 'The next lesson', 'next');
  // Where one part is shown at a time, what is asked is out of sight on two of the three: the
  // tab that leads to it says how far it has come.
  const tabCount = h('span', { class: 'lesson-tab-count', hidden: true });
  const tabs = TABS.map(([id, label]) => h('button', {
    class: 'btn ghost lesson-tab', type: 'button', role: 'tab', id: `lesson-tab-${id}`, dataset: { tab: id }, 'aria-selected': 'false', 'aria-controls': `lesson-pane-${id}`, onClick: () => setTab(id, { focus: true }),
  }, h('span', label), id === 'write' ? tabCount : null));
  const writeTab = tabs.find((tab) => tab.dataset.tab === 'write');
  const tabList = h('div', { class: 'lesson-tabs', role: 'tablist', 'aria-label': 'Parts of the lesson' }, tabs);
  const bar = h(
    'header',
    { class: 'lesson-bar' },
    toMap,
    h('div', { class: 'lesson-head' }, where, title, needs),
    tabList,
    h('div', { class: 'lesson-steps' }, previous, next),
  );

  const guidePane = h('section', { class: 'lesson-pane lesson-guide', id: 'lesson-pane-read', 'aria-labelledby': 'lesson-title' });
  const writePane = h('section', { class: 'lesson-pane lesson-write', 'aria-label': 'Your text' });
  const resultPane = h('section', { class: 'lesson-pane lesson-result', id: 'lesson-pane-see', 'aria-label': 'What your text gives' });

  const count = h('span', { class: 'task-count' });
  const checkNow = h('button', { class: 'btn task-check', type: 'button', hidden: true, onClick: () => run('check') }, icon('play'), 'Check');
  const goals = h('ol', { class: 'task-goals' });
  const beyondHead = h('h3', { class: 'task-beyond-head', hidden: true }, icon('star'), 'Beyond the lesson');
  const beyond = h('ol', { class: 'task-goals task-beyond', hidden: true });
  const solved = h('div', { class: 'task-solved', hidden: true });
  const answer = h('div', { class: 'task-answer', id: 'task-answer', hidden: true });
  const action = (id, name, label) => h('button', { class: 'btn ghost', type: 'button', dataset: { action: id }, onClick: () => run(id) }, icon(name), h('span', label));
  const hintButton = action('hint', 'hint', 'Hint');
  const answerButton = action('answer', 'eye', 'Show the answer');
  answerButton.setAttribute('aria-controls', 'task-answer');
  const resetButton = action('reset', 'reset', 'Start over');
  const task = h(
    'section',
    { class: 'lesson-task', 'aria-labelledby': 'task-title' },
    h('header', { class: 'task-head' }, h('h2', { class: 'task-title', id: 'task-title' }, 'What to write'), count, checkNow),
    h('div', { class: 'task-body' }, goals, beyondHead, beyond, solved, answer),
    h('footer', { class: 'task-actions' }, hintButton, answerButton, resetButton),
  );

  const wait = h('div', { class: 'lesson-wait', role: 'status', hidden: true });
  const middle = h('div', { class: 'lesson-middle', id: 'lesson-pane-write' }, writePane, task);
  const columns = h('div', { class: 'lesson-columns' }, guidePane, middle, resultPane);
  // What is said aloud is said from outside the parts: a part that is not shown says nothing.
  const lessonView = h('div', { class: 'lesson', hidden: true, dataset: { tab: 'read' } }, bar, h('div', { class: 'lesson-body' }, columns, wait), told);
  const mapHost = h('div', { class: 'lesson-map-host' });
  const failure = h('div', { class: 'lessons-failed', role: 'alert', hidden: true });
  const element = h('main', { class: 'lessons', id: 'lessons', 'aria-label': 'Lessons', hidden: true }, mapHost, lessonView, failure);
  parent.append(element);

  /* ── the course, and the lessons as the engine reads them ── */
  const getCourse = () => {
    courseLoading ??= loadCourse().then((loaded) => {
      course = loaded;
      map = createLessonMap({ course, progress, open: (id) => navigate(id), forget: forgetAll, renderMath });
      mapHost.replaceChildren(map.element);
      return loaded;
    }, (error) => {
      courseLoading = null;         // asked for again the next time
      throw error;
    });
    return courseLoading;
  };
  const getLessons = () => {
    lessonsLoading ??= engine.call('read_lessons', [JSON.stringify(course.files())], { priority: 4 })
      .then((raw) => new Map(JSON.parse(raw).map((entry) => [entry.id, entry])))
      .catch((error) => {
        lessonsLoading = null;
        throw error;
      });
    return lessonsLoading;
  };

  /* ── the pages and the editor ───────────────────────────── */
  let cursorFrame = 0;
  const syncCursor = () => {
    cursorFrame = 0;
    if (parts && shown) parts.result.setCursor(parts.editor.mapBack(shown.snapshot.id, parts.editor.cursor));
  };

  /* Keep what is written in the lesson, to come back to. As it began, it is nothing to keep.
   * Only what was changed here is kept: a tab that has the lesson open and writes nothing in it
   * says nothing about what another tab wrote. */
  const keep = () => {
    if (!unkept || !current || !lesson || !parts) return;
    unkept = false;
    if (!settings.get('lessons.drafts')) return;
    const text = parts.editor.text;
    if (text === lesson.start) progress.drop(current);
    else progress.keep(current, text, { helped });      // too long to be kept: then nothing is kept of the lesson
    stored = progress.draft(current);
  };
  const keepSoon = debounce(keep, 600);

  /* Another tab wrote in the lesson that is open here, or began it again. A tab that shows what
   * was kept before, and has changed nothing since, shows what is kept now: with the next
   * letter typed in it, it would otherwise put its older text back. A tab with something of
   * its own in it keeps that. */
  const follow = () => {
    if (!current || !lesson || !parts || unkept || !settings.get('lessons.drafts')) return;
    const now = progress.draft(current);
    if (now === stored) return;
    const own = parts.editor.text !== (stored ?? lesson.start);
    stored = now;
    if (own) return;
    helped = looked || progress.sawAnswer(current);
    parts.editor.syncText(now ?? lesson.start);
    keepSoon.cancel();
    unkept = false;               // it is kept: that is where it came from
  };

  const tryOut = async (text, place) => {
    try {
      const raw = await engine.call('compile_aside', [wellFormed(text), OPTIONS], { key: `lesson-demo-${place}`, priority: 3 });
      return raw === SUPERSEDED ? null : JSON.parse(raw);
    } catch {
      return null;                  // the engine is down: the room says so, the example stays as it was
    }
  };

  const makeParts = () => {
    const guide = new Preview({ parent: guidePane, settings, aside: true, label: 'The lesson' });
    const result = new Preview({
      parent: resultPane,
      settings,
      label: 'What your text gives',
      empty: ['Nothing yet', 'What you write appears here as the page it makes.'],
      onJump: (pos) => {
        if (!shown) return;
        setTab('write');
        editor.reveal(editor.mapPos(shown.snapshot.id, pos));
      },
      onDiagnostics: (math) => {
        if (shown) editor.setDiagnostics(shown.snapshot.id, [...shown.result.diagnostics, ...math]);
      },
    });
    const editor = createEditor({
      parent: writePane,
      text: '',
      settings,
      dark: isDark,
      onKey,
      commandFor,
      // Suggestions as in a note, but for nobody's preamble: a lesson is the same for everybody.
      completion: createCompletion({ engine, settings, renderMath: (tex, display) => result.renderMath(tex, display), preamble: () => '' }),
      onChange: () => {
        compiler.changed();
        unkept = true;
        keepSoon();
        // Looked at when it is asked for, or when there is an engine to look: until then the ticks are of an earlier text.
        if (!settings.get('lessons.live') || down) task.toggleAttribute('data-stale', true);
      },
      onCursor: () => {
        if (!cursorFrame) cursorFrame = requestAnimationFrame(syncCursor);
      },
    });
    const compiler = new LiveCompiler({
      engine,
      editor,
      settings,
      key: 'lesson',
      live: () => settings.get('lessons.live'),
      options: () => OPTIONS,
      request: (text, options) => ['compile_lesson', [text, JSON.stringify(lesson?.goals ?? []), options]],
      onResult: (compiled, snapshot) => {
        shown = { result: compiled, snapshot };
        result.setNotice(null);
        result.update(compiled, snapshot.text, editor.mapBack(snapshot.id, editor.cursor));
        editor.setDiagnostics(snapshot.id, compiled.diagnostics);
        check = compiled.lesson ?? null;
        task.toggleAttribute('data-stale', false);
        if (check?.failed) console.error('The engine could not check this text:\n', check.failed);
        renderTask({ checked: true });
      },
      onError: (error) => {
        if (engine.status.state !== 'error') console.error(error);
      },
    });
    const demos = liveDemos({ root: guide.root.querySelector('.doc'), compile: tryOut, fill: (container, compiled) => guide.fill(container, compiled) });
    parts = { guide, result, editor, compiler, demos };
    if (down) sayDown();
    return parts;
  };

  /* ── what the lesson asks ───────────────────────────────── */
  const goalRow = (goal) => {
    const tick = h('span', { class: 'task-tick', 'aria-hidden': 'true' }, icon('check'));
    const times = h('span', { class: 'task-times', hidden: true });
    const state = h('span', { class: 'spoken' });
    const given = h('ul', { class: 'task-hints', hidden: true });
    const item = h(
      'li',
      { class: 'task-goal' },
      tick,
      h('div', { class: 'task-words' }, h('p', { class: 'task-say' }, words(goal.say), ' ', times, state), given),
    );
    item.addEventListener('animationend', () => item.removeAttribute('data-fresh'));
    return { item, times, state, given, hints: 0 };
  };

  /* A lesson has opened: its goals, none of them looked at yet. */
  const buildTask = () => {
    const all = lesson?.goals ?? [];
    rows = all.map(goalRow);
    wasMet = null;
    goals.replaceChildren(...rows.filter((row, index) => !all[index].bonus).map((row) => row.item));
    const extra = rows.filter((row, index) => all[index].bonus).map((row) => row.item);
    beyond.replaceChildren(...extra);
    beyond.hidden = extra.length === 0;
    beyondHead.hidden = extra.length === 0;
    renderTask();
  };

  /* What the engine said, shown. With `checked` it has just looked at the text: what has come
   * true since it last did is marked and said, and what no longer holds is said too. The first
   * look at a text (the lesson has opened, perhaps with what was written in it before, or has
   * been begun again) is where the lesson stands: nothing in it has just happened. */
  const renderTask = ({ checked = false } = {}) => {
    if (!lesson) {
      count.textContent = '';
      tabCount.hidden = true;
      writeTab.removeAttribute('aria-label');
      return;
    }
    const view = taskView(lesson, check, hints);
    const held = checked ? wasMet : null;
    const fresh = [];
    const lost = [];
    view.goals.forEach((goal, index) => {
      const row = rows[index];
      row.item.toggleAttribute('data-met', goal.met);
      if (held && goal.met && !held[index]) {
        row.item.setAttribute('data-fresh', '');
        fresh.push(goal);
      }
      if (held && !goal.met && held[index]) lost.push(goal);
      if (!goal.met) row.item.removeAttribute('data-fresh');
      row.times.textContent = goal.times;
      row.times.hidden = goal.times === '';
      row.state.textContent = goal.met ? ' (done)' : ' (not yet)';
      if (row.hints !== goal.hints.length) {
        row.hints = goal.hints.length;
        row.given.replaceChildren(...goal.hints.map((hint) => h('li', words(hint))));
        row.given.hidden = goal.hints.length === 0;
      }
    });
    if (view.checked) wasMet = view.goals.map((goal) => goal.met);
    count.textContent = `${view.met} of ${view.asked}`;
    tabCount.textContent = view.done ? '\u2713' : `${view.met}/${view.asked}`;
    tabCount.hidden = !view.checked;
    tabCount.toggleAttribute('data-done', view.done);
    if (view.checked) writeTab.setAttribute('aria-label', view.done ? 'Write: solved' : `Write: ${view.met} of ${view.asked} done`);
    else writeTab.removeAttribute('aria-label');
    task.toggleAttribute('data-done', view.done);
    checkNow.hidden = settings.get('lessons.live');

    const more = nextHint(lesson, check, hints);
    // Not `disabled`: the button that gave the last hint has the focus, and would lose it to nowhere.
    hintButton.setAttribute('aria-disabled', String(more === null));
    hintButton.lastElementChild.textContent = hints.some((given) => given > 0) && more ? 'Another hint' : 'Hint';
    answerButton.lastElementChild.textContent = answerOpen ? 'Hide the answer' : 'Show the answer';
    answerButton.setAttribute('aria-expanded', String(answerOpen));
    answer.hidden = !answerOpen;

    // Solved: kept, and said once. What is done beyond the lesson afterwards is kept as well.
    // Only a look at the text says so: drawn again for a hint or for the answer, nothing was done.
    const before = progress.get(current);
    if (checked && view.done && progress.solve(current, { helped, starred: view.starred })) map?.solved(current);
    showSolved(view);
    if (!checked) return;
    const named = (some) => some.map((goal) => richText(goal.say)).join('; ');
    if (view.done && !before) say(`Solved: ${richText(titleOf(current))}. ${richText(lesson.done)}`.trim());
    else if (fresh.length > 0 || lost.length > 0) {
      say([fresh.length > 0 && `Done: ${named(fresh)}.`, lost.length > 0 && `Not done any more: ${named(lost)}.`, `${view.met} of ${view.asked}.`].filter(Boolean).join(' '));
    }
  };

  const titleOf = (id) => course?.get(id)?.title ?? '';

  const showSolved = (view) => {
    solved.hidden = !view.done;
    if (!view.done) {
      solved.replaceChildren();
      return;
    }
    // Built once for a solved lesson: what is typed afterwards changes only the line about what lies beyond.
    const place = course.place(current);
    const stars = view.extra === 0 ? '' : view.starred
      ? 'And what lies beyond it, too: a star.'
      : `There is a star for what lies beyond the lesson: ${view.extraMet} of ${view.extra} so far.`;
    if (solved.childElementCount === 0) {
      const onward = place.next
        ? h('button', { class: 'btn primary task-next', type: 'button', onClick: () => run('next') }, h('span', `Next: ${richText(titleOf(place.next))}`), icon('right'))
        : h('button', { class: 'btn primary task-next', type: 'button', onClick: () => navigate(null) }, h('span', 'That was the last one: all lessons'), icon('right'));
      solved.append(
        h('p', { class: 'task-solved-title' }, h('span', { class: 'task-seal', 'aria-hidden': 'true' }, icon('check')), 'Solved'),
        lesson.done ? h('p', { class: 'task-solved-text' }, words(lesson.done)) : '',
        h('p', { class: 'task-solved-stars' }),
        h('div', { class: 'task-solved-actions' }, onward),
      );
    }
    const line = solved.querySelector('.task-solved-stars');
    line.textContent = stars;
    line.hidden = stars === '';
    line.toggleAttribute('data-starred', view.starred);
  };

  const showAnswer = () => {
    answer.replaceChildren(
      h('p', { class: 'task-answer-title' }, 'One way to write it'),
      h('pre', { class: 'task-answer-text', dir: 'ltr', tabIndex: 0 }, h('code', lesson.solution)),
      h('button', { class: 'btn', type: 'button', onClick: useAnswer }, icon('copy'), 'Put it in the editor'),
    );
  };
  /* The answer is in sight: what is written from now on is written after a look at it, and so
   * is what stands there already, the next time the lesson opens. */
  const sawAnswer = () => {
    looked = true;
    if (helped) return;
    helped = true;
    unkept = true;
    keepSoon();
  };
  const useAnswer = () => {
    if (!lesson || !parts) return;
    sawAnswer();
    answerOpen = false;           // it is in the editor now, where it can be changed
    parts.editor.replaceText(lesson.solution);
    renderTask();
    setTab('write');
    parts.editor.focus();
  };

  /* ── which part is in sight, where there is no room for three ── */
  const oneColumn = () => Boolean(globalThis.matchMedia?.(NARROW).matches);
  function setTab(id, { focus = false } = {}) {
    // Where the text is always in sight there is no part to turn to for writing: the lesson and
    // its result take turns beside the text, and whichever of them is shown stays.
    if (id !== 'write' || oneColumn()) {
      lessonView.dataset.tab = id;
      for (const tab of tabs) {
        const on = tab.dataset.tab === id;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
      }
    }
    if (!focus || !parts) return;
    if (id === 'write') parts.editor.focus();
    else (id === 'read' ? parts.guide : parts.result).scroller.focus({ preventScroll: true });
  }
  tabList.addEventListener('keydown', (event) => {
    const way = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!way || event.ctrlKey || event.altKey || event.metaKey) return;
    // Only the tabs that this width shows.
    const there = tabs.filter((tab) => tab.getClientRects().length > 0);
    const at = there.indexOf(document.activeElement);
    if (at < 0) return;
    event.preventDefault();
    const to = there[(at + way + there.length) % there.length];
    setTab(to.dataset.tab);
    to.focus();
  });
  /* The parts are tab panels where tabs choose among them, and parts of the page where they
   * stand side by side. A window that is made wider than one column has no part for writing
   * alone any more: the lesson is beside the text again. */
  const widths = [TABBED, NARROW].map((query) => globalThis.matchMedia?.(query) ?? null);
  const arrange = () => {
    const [tabbed, narrow] = widths.map((query) => Boolean(query?.matches));
    for (const [pane, chosen] of [[guidePane, tabbed], [resultPane, tabbed], [middle, narrow]]) {
      if (chosen) pane.setAttribute('role', 'tabpanel');
      else pane.removeAttribute('role');
    }
    if (narrow) middle.setAttribute('aria-labelledby', 'lesson-tab-write');
    else middle.removeAttribute('aria-labelledby');
    if (!narrow && lessonView.dataset.tab === 'write') setTab('read');
  };
  for (const query of widths) query?.addEventListener('change', arrange);
  arrange();

  /* ── waiting, and failing ───────────────────────────────── */
  const waiting = (status = engine.status) => {
    if (lessonView.dataset.state !== 'loading') return;
    if (status.state === 'error') {
      wait.dataset.tone = 'error';
      wait.replaceChildren(
        h('b', 'The Python engine could not start'),
        h('span', status.message.split('\n')[0]),
        h('button', { class: 'btn primary', type: 'button', onClick: retry }, 'Try again'),
      );
      return;
    }
    wait.dataset.tone = 'info';
    const first = status.state === 'ready' ? '' : ' The first visit downloads the Python runtime (about 6 MB); after that it starts from the browser\u2019s cache.';
    wait.replaceChildren(h('b', 'Opening the lesson'), h('span', `${status.state === 'loading' ? `${status.message}\u2026` : 'A moment\u2026'}${first}`));
  };
  const setState = (state) => {
    if (state) lessonView.dataset.state = state;
    else delete lessonView.dataset.state;
    columns.inert = Boolean(state);
    wait.hidden = !state;
    if (state === 'loading') waiting();
  };
  const retry = () => {
    if (engine.status.state === 'error') restartEngine();
    if (current) openLesson(current);
  };
  const lessonFailed = (why) => {
    setState('failed');
    wait.dataset.tone = 'error';
    wait.replaceChildren(
      h('b', 'This lesson could not be opened'),
      h('span', why),
      h('div', { class: 'lesson-wait-actions' }, h('button', { class: 'btn primary', type: 'button', onClick: retry }, 'Try again'), h('button', { class: 'btn', type: 'button', onClick: () => navigate(null) }, 'All lessons')),
    );
  };
  const fail = (why, again) => {
    mapHost.hidden = true;
    lessonView.hidden = true;
    failure.hidden = false;
    failure.replaceChildren(h('b', 'The lessons could not be opened'), h('span', why), h('button', { class: 'btn primary', type: 'button', onClick: again }, 'Try again'));
  };
  /* The engine has stopped while the room has a lesson: said where the result would be, with a
   * way to start it again. What is written meanwhile is looked at as soon as it runs. */
  function sayDown() {
    parts.result.setNotice({
      tone: 'error',
      title: 'The Python engine is not running',
      text: `Nothing is looked at until it runs again. (${engine.status.message.split('\n')[0]})`,
      action: { label: 'Start it again', run: restartEngine },
    });
  }
  engine.onStatus((status) => {
    if (isOpen) waiting(status);
    if (status.state === 'error') {
      down = true;
      if (parts) sayDown();
    } else if (status.state === 'ready' && down) {
      down = false;
      if (!parts) return;
      parts.result.setNotice(null);
      if (!lesson) return;
      if (!guideShown) showGuide();
      parts.compiler.run();
    }
  });

  /* ── a lesson ───────────────────────────────────────────── */
  /* On a screen that shows one part at a time the lesson is read first: the keyboard of a phone
   * stays down until the part to write in is asked for. */
  const focusLesson = () => {
    if (globalThis.matchMedia?.(NARROW).matches && lessonView.dataset.tab !== 'write') title.focus({ preventScroll: true });
    else parts.editor.focus();
  };

  /* The text of the lesson, on its page. It can be asked for again by itself: what is written
   * in the lesson meanwhile is not touched. */
  async function showGuide() {
    const mine = visit;
    const { guide } = parts;
    const { intro } = lesson;
    let raw;
    try {
      raw = await engine.call('compile_aside', [wellFormed(intro), OPTIONS], { key: 'lesson-guide', priority: 4 });
    } catch (error) {
      if (mine !== visit) return;
      guide.setNotice({
        tone: 'error',
        title: 'The lesson could not be shown',
        text: error?.message || 'The engine gave no answer.',
        action: { label: 'Try again', run: () => (engine.status.state === 'error' ? restartEngine() : showGuide()) },
      });
      return;
    }
    if (mine !== visit || raw === SUPERSEDED) return;
    guideShown = true;
    guide.setNotice(null);
    guide.update(JSON.parse(raw), intro, 0);
    guide.scroller.scrollTop = 0;
  }

  async function openLesson(id, { focus = true } = {}) {
    keepSoon.cancel();
    keep();                               // what was written in the lesson before this one
    visit += 1;
    const mine = visit;
    current = id;
    lesson = null;
    shown = null;
    check = null;
    hints = [];
    looked = false;
    helped = false;
    answerOpen = false;
    guideShown = false;
    progress.last = id;
    onPlace();                            // the lesson one is in from now on, however long it takes to open

    const place = course.place(id);
    where.textContent = `${place.chapter.title} \u00b7 lesson ${place.number} of ${place.total}`;
    title.replaceChildren(...words(titleOf(id)));
    needs.hidden = true;
    previous.disabled = !place.previous;
    next.disabled = !place.next;
    previous.title = place.previous ? `The lesson before: ${richText(titleOf(place.previous))}` : 'This is the first lesson';
    next.title = place.next ? `The next lesson: ${richText(titleOf(place.next))}` : 'This is the last lesson';
    mapHost.hidden = true;
    failure.hidden = true;
    lessonView.hidden = false;
    goals.replaceChildren();
    beyond.replaceChildren();
    solved.hidden = true;
    solved.replaceChildren();
    answer.hidden = true;
    count.textContent = '';
    tabCount.hidden = true;
    writeTab.removeAttribute('aria-label');
    say('');
    setTab('read');
    setState('loading');

    const { guide, result, editor, compiler, demos } = parts ?? makeParts();
    compiler.reset();
    demos.forget();
    guide.setStale();
    result.setStale();

    let all;
    try {
      all = await getLessons();
    } catch (error) {
      if (mine === visit) lessonFailed(engine.status.state === 'error' ? engine.status.message.split('\n')[0] : (error?.message || 'The engine gave no answer.'));
      return false;
    }
    if (mine !== visit) return false;
    const read = all.get(id);
    if (!read || read.problems?.length > 0) {
      lessonFailed(read?.problems?.[0] ? `Its file cannot be read: ${read.problems[0]}.` : 'Its file is not there.');
      return false;
    }
    lesson = read;
    setState(null);

    // What it builds on: said, and a way there, but nothing that has to be done first.
    const builds = (lesson.needs ?? []).filter((need) => course.has(need) && !progress.isDone(need));
    needs.hidden = builds.length === 0;
    needs.replaceChildren('Builds on ', ...builds.flatMap((need, index) => [
      index > 0 ? ', ' : '',
      h('button', { class: 'lesson-need', type: 'button', onClick: () => navigate(need) }, richText(titleOf(need))),
    ]));

    stored = progress.draft(id);
    const draft = settings.get('lessons.drafts') ? stored : null;
    helped = draft !== null && progress.sawAnswer(id);      // written after a look at the answer: it still is
    editor.setText(draft ?? lesson.start);
    unkept = false;
    editor.place = { selection: { ranges: [{ anchor: editor.text.length, head: editor.text.length }], main: 0 }, scroll: 0 };
    buildTask();
    showAnswer();
    compiler.reset();
    compiler.run();
    if (focus) focusLesson();
    await showGuide();
    return true;
  }

  function showMap({ focus = true } = {}) {
    keepSoon.cancel();
    keep();
    visit += 1;
    const from = current;
    current = null;
    lesson = null;
    parts?.compiler.reset();
    lessonView.hidden = true;
    failure.hidden = true;
    mapHost.hidden = false;
    map.render();
    if (focus) map.focus(from);
  }

  async function forgetAll() {
    const sure = await confirmDialog({
      title: 'Forget what you did in the lessons?',
      text: 'No lesson will be marked as solved, and what you wrote in each is dropped. Your notes are not touched.',
      confirm: 'Forget it',
      danger: true,
    });
    if (!sure) return;
    progress.reset();
    map?.render();
    map?.focus();
  }

  /* ── what can be done in it ─────────────────────────────── */
  const inLesson = () => isOpen && current !== null && lesson !== null && parts !== null;
  const can = (what) => {
    if (!isOpen) return false;
    if (what === 'map') return current !== null;
    if (what === 'next' || what === 'previous') return current !== null && Boolean(course?.place(current)?.[what]);
    if (what === 'hint') return inLesson() && nextHint(lesson, check, hints) !== null;
    return ['answer', 'reset', 'check', 'write'].includes(what) && inLesson();
  };

  async function run(what) {
    if (!can(what)) return false;
    if (what === 'map') navigate(null);
    else if (what === 'next' || what === 'previous') navigate(course.place(current)[what]);
    else if (what === 'check') parts.compiler.run();
    else if (what === 'write') {
      setTab('write');
      parts.editor.focus();
    } else if (what === 'hint') {
      setTab('write');                    // where what is asked stands, and the hint under it
      const at = nextHint(lesson, check, hints);
      hints[at.goal] = at.hint + 1;
      renderTask();
      say(`Hint: ${richText(lesson.goals[at.goal].hints[at.hint])}`);
      rows[at.goal].given.lastElementChild?.scrollIntoView({ block: 'nearest' });
    } else if (what === 'answer') {
      setTab('write');
      const byButton = document.activeElement === answerButton;
      const within = answer.contains(document.activeElement);
      answerOpen = !answerOpen;
      if (answerOpen) sawAnswer();
      renderTask();
      if (answerOpen) {
        answer.scrollIntoView({ block: 'nearest' });
        // The answer stands before its button. Whoever asked with the button is taken to it, and
        // goes on from there; whoever asked from the text stays in the text, and is told.
        if (byButton) answer.querySelector('.task-answer-text').focus({ preventScroll: true });
        else say('The answer is shown, under what is asked.');
      } else if (within) answerButton.focus({ preventScroll: true });
    } else if (what === 'reset') {
      if (asking) return false;           // it is being asked already
      const mine = visit;
      let sure = parts.editor.text === lesson.start;
      if (!sure) {
        asking = true;
        try {
          sure = await confirmDialog({
            title: 'Start this lesson over?',
            text: 'What you wrote in it is replaced by what the lesson began with.',
            confirm: 'Start over',
            danger: true,
          });
        } finally {
          asking = false;
        }
      }
      if (!sure || mine !== visit) return false;
      keepSoon.cancel();
      unkept = false;
      progress.drop(current);
      stored = null;
      hints = [];
      helped = looked;                    // what was written after a look at the answer, another time, is gone
      answerOpen = false;
      check = null;
      parts.editor.replaceText(lesson.start);
      buildTask();
      parts.compiler.run();
      parts.editor.focus();
    }
    return true;
  }

  settings.watch('lessons.live', (live) => {
    if (!inLesson()) return;
    renderTask();
    if (live && parts.compiler.stale) parts.compiler.run();
  });
  // What is solved has changed, here or in another tab: the map shows it. And what another tab
  // wrote in the lesson that is open here is taken, where this tab has nothing of its own in it.
  progress.onChange((why) => {
    if (isOpen && current === null && map) map.render();
    if (why === 'read') follow();
  });

  return {
    element,

    get isOpen() {
      return isOpen;
    },

    /** The id of the lesson that is shown; null on the map, and when the room is closed. */
    get current() {
      return isOpen ? current : null;
    },

    /** The editor of the lesson (null until a lesson has opened). */
    get editor() {
      return parts?.editor ?? null;
    },

    /** What the page is called just now. */
    title() {
      return current ? `${richText(titleOf(current))} \u2014 Lessons` : 'Lessons';
    },

    /** The course, if it has been fetched (null until then). */
    get course() {
      return course;
    },

    /** Fetch the course, if it was not: resolves to it. */
    load: getCourse,

    /**
     * Show a lesson, or all of them to choose from (null). Resolves to what came of it: 'lesson',
     * 'map', 'unknown' (there is no such lesson: all of them are shown), 'failed' (the lessons
     * could not be fetched, which the room says), or 'dropped' (something else was asked for
     * before this was there).
     */
    async show(id = null, { focus = true } = {}) {
      isOpen = true;
      element.hidden = false;
      onPlace();
      const mine = (asked += 1);          // whatever was asked for before this, and still waits, is dropped
      // The lesson that was left for the notes is as it was left: its text with what Undo knows
      // of it, the place in it, the example that was being tried, the hints that were given.
      if (id !== null && id === current && lesson !== null && parts !== null) {
        progress.last = id;
        if (parts.compiler.stale && settings.get('lessons.live')) parts.compiler.run();
        if (focus) focusLesson();
        return 'lesson';
      }
      try {
        await getCourse();
      } catch (error) {
        if (mine !== asked) return 'dropped';
        fail(error?.message || 'They could not be loaded.', () => this.show(id, { focus }));
        return 'failed';
      }
      if (mine !== asked || !isOpen) return 'dropped';
      const known = id !== null && course.has(id);
      if (known) await openLesson(id, { focus });
      else showMap({ focus });
      onPlace();
      if (known) return 'lesson';
      return id === null ? 'map' : 'unknown';
    },

    /**
     * Leave the room. What was written is kept, and the lesson stays as it is, to come back to:
     * what was being fetched or checked for it is finished behind the notes.
     */
    hide() {
      if (!isOpen) return;
      keepSoon.cancel();
      keep();
      isOpen = false;
      element.hidden = true;
      onPlace();
    },

    can,
    run,

    /** Keep what is written now: the page is about to go. */
    flush() {
      keepSoon.cancel();
      keep();
    },

    setDark(value) {
      isDark = Boolean(value);
      parts?.editor.setDark(isDark);
    },

    /** The key of a command, for a button that names it: asked again when the keys change. */
    hintKeys() {
      const label = (text, id) => (keyOf(id) ? `${text} (${keyOf(id)})` : text);
      hintButton.title = label('A hint for the next thing that is asked', 'lesson.hint');
      answerButton.title = label('One way to write what the lesson asks', 'lesson.answer');
      resetButton.title = label('Begin the lesson again, as it came', 'lesson.reset');
      checkNow.title = label('Look at what is written now', 'compile.now');
      toMap.title = label('All lessons', 'lessons.open');
    },
  };
}
