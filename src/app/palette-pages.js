/* What the palette shows: pages of things of one kind, each found by a few
 * letters. The palette itself (src/ui/palette.js) knows nothing of commands
 * or notes; a page here says what there is and what choosing it does.
 *
 *   page  { id, prefix, name, short, placeholder, empty, find(query), first(), leave(), ready() }
 *
 *     prefix   the character the field begins with on this page: '>' for
 *              commands, '@' for headings, '' for the page that needs none.
 *              null for a page that is only come to from another (themes,
 *              settings): there the field holds what is looked for, and
 *              nothing else.
 *     find     the items for what was typed, the best first
 *     first    the id of the item to begin on (the theme that is chosen)
 *     leave    called when the page is left, however, and when nothing is
 *              found on it: a theme that was only being looked at is taken
 *              off again
 *     ready    for a page that has to fetch what it lists: called when the
 *              page is shown; a promise, if it is not there yet (the page
 *              is drawn again when it settles), and until then `find` has
 *              nothing and `empty` says why
 *
 *   item  { id, label, ranges, detail, hint, icon, heading, depth, dir, run, preview }
 *
 *     ranges   where in the label the typed letters were found
 *     heading  the group it belongs to: shown above the first item of each
 *     preview  called when the item is come to, before it is chosen
 *
 * Nothing in this file needs a page of the browser: it is tested as it is.
 */

import { timeAgo } from '../core/util.js';
import { richText } from '../lessons/rich.js';
import { nameOf } from '../notes/library.js';
import { fuzzy, rank } from './fuzzy.js';
import { describeValue, matchesSetting, searchWords } from './settings-view.js';
import { AUTO, THEMES, resolveTheme } from './themes.js';

/**
 * The commands that were run from the palette last, the latest first: they
 * are what is run again. Kept in `storage` (the browser's, or none), so that
 * they are there on the next visit.
 */
export function createRecent({ storage = null, key = 'lemma.recent', limit = 5 } = {}) {
  let ids = [];
  try {
    const kept = JSON.parse(storage?.getItem(key) ?? '[]');
    if (Array.isArray(kept)) ids = kept.filter((id) => typeof id === 'string').slice(0, limit);
  } catch {
    // What is kept cannot be read: begin with none.
  }
  return {
    list: () => [...ids],
    add(id) {
      ids = [id, ...ids.filter((other) => other !== id)].slice(0, limit);
      try {
        storage?.setItem(key, JSON.stringify(ids));
      } catch {
        // Not kept: they are remembered until the page is left.
      }
    },
  };
}

const wordsOf = (text) => [...String(text ?? '').toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].map((match) => [match[0], match.index]);

/*
 * The other words a thing is found by (what it is called elsewhere, its group), taken together
 * with the words of its name: every word that was typed has to begin one of them. "toggle
 * sidebar" finds "Show or hide the sidebar", of which one word is in the name and one is not,
 * and "set" does not find what is also called "typeset". Returns null where a word begins
 * nothing, else the places in the name where typed words begin, to be marked.
 */
function alsoBy(query, words, name = '') {
  const wanted = wordsOf(query).map(([word]) => word);
  if (wanted.length === 0) return null;
  const named = wordsOf(name);
  const others = wordsOf(words).map(([word]) => word);
  const ranges = [];
  for (const word of wanted) {
    const at = named.find(([other]) => other.startsWith(word));
    if (at) ranges.push([at[1], at[1] + word.length]);
    else if (!others.some((other) => other.startsWith(word))) return null;
  }
  // In the order of the name, and none inside another ("no note" begins "note" twice).
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  return ranges.filter(([from], index) => index === 0 || from >= ranges[index - 1][1]);
}

/* Those of `items` that are found so, as surestFirst() takes them: what of the name was typed is marked. */
const foundAlso = (query, items, wordsOfItem, nameOfItem) => items.flatMap((item) => {
  const ranges = alsoBy(query, wordsOfItem(item), nameOfItem(item));
  return ranges ? [{ item, ranges: ranges.length > 0 ? ranges : undefined }] : [];
});

/*
 * What was found, the surest first. `named` is what rank() found in the names. Those in which
 * every word that was typed stands in one piece come first; then `others`, which were found by
 * something else of theirs (their text, their other words: `[{ item, ... }]`); and last the
 * names that only have the letters somewhere, in order. So "vim" is the setting that has Vim
 * among its choices before it is one with a v, an i and an m in its name, and a note that says
 * "linear" comes before the hundreds whose names happen to hold those six letters.
 */
function surestFirst(named, others, idOf) {
  const whole = named.filter((entry) => entry.whole);
  const taken = new Set(whole.map((entry) => idOf(entry.item)));
  const also = others.filter((entry) => !taken.has(idOf(entry.item)));
  for (const entry of also) taken.add(idOf(entry.item));
  return [...whole, ...also, ...named.filter((entry) => !entry.whole && !taken.has(idOf(entry.item)))];
}

/**
 * Every command, by its name. With nothing typed: those that were run last,
 * then all of them under their groups. `recent` is `{ list(), add(id) }`.
 */
export function commandsPage({ commands, recent }) {
  const item = (command, extra = {}) => ({
    id: command.id,
    label: command.title,
    hint: commands.hint(command.id),
    run() {
      recent.add(command.id);
      commands.run(command.id);
    },
    ...extra,
  });
  return {
    id: 'commands',
    prefix: '>',
    name: 'Commands',
    short: 'commands',
    placeholder: 'What to do',
    empty: 'No command is called that.',
    find(query) {
      // Not the command that opens this list, and none that cannot run just now.
      const all = commands.list().filter((command) => command.id !== 'palette.commands' && command.enabled?.() !== false);
      if (query.trim() === '') {
        const lately = recent.list().map((id) => all.find((command) => command.id === id)).filter(Boolean);
        return [
          ...lately.map((command) => item(command, { id: `lately:${command.id}`, heading: 'Used lately' })),
          ...all.map((command) => item(command, { heading: command.group })),
        ];
      }
      const named = rank(query, all, (command) => command.title);
      // By what the same thing is called elsewhere ("preview" for the note, as the layout's buttons say), or by its
      // group, alone or together with words of its name.
      const other = foundAlso(query, all, (command) => `${command.words ?? ''} ${command.group}`, (command) => command.title);
      return surestFirst(named, other, (command) => command.id).map(({ item: command, ranges }) => item(command, { ranges, detail: command.group }));
    },
  };
}

/**
 * The notes, by their names; with two letters or more, also those that have
 * the words in their text, with the line that has them.
 */
export function notesPage({ library, settings, current, open, now = () => Date.now() }) {
  const item = (note, extra = {}) => ({
    id: note.id,
    label: nameOf(note),
    dir: 'auto',
    icon: note.pinned ? 'pin' : 'note',
    detail: note.id === current() ? 'open now' : timeAgo(note.updated, now()),
    run: () => open(note.id),
    ...extra,
  });
  return {
    id: 'notes',
    prefix: '',
    name: 'Notes',
    placeholder: 'The name of a note, or words in it',
    empty: 'No note has that in its name or its text.',
    first: () => null,
    find(query) {
      const sort = settings.get('notes.sort');
      const notes = library.list({ sort });
      const typed = query.trim();
      if (typed === '') return notes.map((note) => item(note));
      const named = rank(typed, notes, nameOf);
      const written = typed.length < 2 ? [] : library.search(typed, { sort }).map(({ note, snippet }) => ({ item: note, snippet }));
      return surestFirst(named, written, (note) => note.id).map(({ item: note, ranges, snippet }) => item(note, {
        ...(ranges ? { ranges } : {}),
        ...(snippet ? { detail: `${snippet.before}${snippet.match}${snippet.after}`.trim() } : {}),
      }));
    },
  };
}

/** What an entry of the outline is called: a heading by its number and title, a theorem by its name. */
export function outlineLabel(entry) {
  if (entry.kind !== 'section') return entry.title || 'Theorem';
  return `${entry.number ? `${entry.number} ` : ''}${entry.title || 'Untitled section'}`;
}

/**
 * The headings and theorems of the open note. `outline()` is the outline of
 * the note as it was last compiled, `dir()` the direction the note is written
 * in, `lineOf(entry)` the line the entry is on now (the note may have been
 * written in since), `go(entry)` goes there.
 */
export function outlinePage({ outline, dir = () => 'ltr', lineOf = (entry) => entry.line, go }) {
  return {
    id: 'outline',
    prefix: '@',
    name: 'Headings of this note',
    short: 'headings',
    placeholder: 'A heading or a theorem of this note',
    get empty() {
      return outline().length === 0 ? 'This note has no headings yet: \\section{\u2026} makes one.' : 'No heading is called that.';
    },
    find(query) {
      const entries = outline();
      const sections = entries.filter((entry) => entry.kind === 'section');
      const top = sections.length > 0 ? Math.min(...sections.map((entry) => entry.level)) : 0;
      let depth = 0;
      const items = entries.map((entry, index) => {
        const section = entry.kind === 'section';
        if (section) depth = Math.max(0, entry.level - top);
        return {
          id: `${index}:${entry.id ?? ''}`,
          label: outlineLabel(entry),
          dir: dir(),
          icon: section ? 'outline' : 'symbols',
          detail: `line ${lineOf(entry)}`,
          depth: section ? depth : depth + 1,
          run: () => go(entry),
        };
      });
      if (query.trim() === '') return items;
      // Found by letters, a heading stands by itself: where it is in the note no longer says where it is in the list.
      return rank(query, items, (entry) => entry.label).map(({ item: entry, ranges }) => ({ ...entry, ranges, depth: 0 }));
    },
  };
}

/**
 * The themes. Coming to one shows it; choosing it sets it; leaving without
 * choosing puts back the one that was there. `prefersDark()` says whether the
 * system is dark just now, for "Match the system".
 */
export function themesPage({ settings, appearance, prefersDark = () => true }) {
  const get = (key) => settings.get(key);
  const systems = () => resolveTheme((key) => (key === 'appearance.theme' ? AUTO : get(key)), prefersDark());
  return {
    id: 'themes',
    prefix: null,
    name: 'Theme',
    placeholder: 'A theme: the arrows show each',
    empty: 'No theme is called that.',
    first: () => get('appearance.theme'),
    leave: () => appearance.tryTheme(null),
    find(query) {
      const chosen = get('appearance.theme');
      const items = [
        ...THEMES.map((theme) => ({ id: theme.id, label: theme.name, detail: theme.dark ? 'dark' : 'light', shows: theme.id })),
        { id: AUTO, label: 'Match the system', detail: `${systems().name} just now`, shows: systems().id },
      ].map(({ shows, ...entry }) => ({
        ...entry,
        icon: entry.id === chosen ? 'check' : 'blank',
        preview: () => appearance.tryTheme(shows),
        run: () => settings.set('appearance.theme', entry.id),
      }));
      if (query.trim() === '') return items;
      return rank(query, items, (entry) => entry.label).map(({ item: entry, ranges }) => ({ ...entry, ranges }));
    },
  };
}

/**
 * Every lesson, in the order of the course, under its chapter; a tick by those that are solved.
 * `course()` is the course if it has been fetched (null if not) and `load()` fetches it;
 * `progress` knows what is solved; `open(id)` shows a lesson.
 */
export function lessonsPage({ course, load, progress, open }) {
  let failed = false;
  const item = (lesson, extra = {}) => ({
    id: lesson.id,
    label: richText(lesson.title),
    detail: richText(lesson.about),
    icon: progress.isDone(lesson.id) ? 'check' : 'blank',
    run: () => open(lesson.id),
    ...extra,
  });
  return {
    id: 'lessons',
    prefix: null,
    name: 'Lesson',
    placeholder: 'A lesson, by its name or by what it teaches',
    get empty() {
      if (course()) return 'No lesson is called that.';
      return failed ? 'The lessons could not be loaded. Are you online?' : 'Fetching the lessons\u2026';
    },
    ready() {
      if (course()) return null;
      failed = false;
      return load().then(() => {}, () => {
        failed = true;
      });
    },
    // The one to go on with.
    first: () => course()?.nextUp((id) => progress.isDone(id), progress.last) ?? null,
    find(query) {
      const lessons = (course()?.chapters ?? []).flatMap((chapter) => chapter.lessons.map((lesson) => ({ ...lesson, chapter: chapter.title })));
      if (query.trim() === '') return lessons.map((lesson) => item(lesson, { heading: lesson.chapter }));
      const named = rank(query, lessons, (lesson) => richText(lesson.title));
      // By what it teaches, or by its chapter, alone or together with words of its name.
      const other = foundAlso(query, lessons, (lesson) => `${richText(lesson.about)} ${lesson.chapter}`, (lesson) => richText(lesson.title));
      return surestFirst(named, other, (lesson) => lesson.id).map(({ item: lesson, ranges }) => item(lesson, { ranges }));
    },
  };
}

/** Every setting, by its name, with what it is set to. Choosing one opens the settings there: `open(key)`. */
export function settingsPage({ settings, open }) {
  const SHOWN = new Set(['boolean', 'number', 'select']);
  const item = (def, extra = {}) => ({
    id: def.key,
    label: def.label,
    detail: SHOWN.has(def.type) ? `${def.category} \u00b7 ${describeValue(def, settings.get(def.key))}` : def.category,
    run: () => open(def.key),
    ...extra,
  });
  return {
    id: 'settings',
    prefix: null,
    name: 'Setting',
    placeholder: 'A setting, by its name or by what it does',
    empty: 'No setting is called that.',
    find(query) {
      const defs = settings.schema;
      if (query.trim() === '') return defs.map((def) => item(def, { heading: def.category }));
      const named = rank(query, defs, (def) => def.label);
      const words = searchWords(query);
      const other = defs.filter((def) => matchesSetting(def, words)).map((def) => ({ item: def }));
      return surestFirst(named, other, (def) => def.key).map(({ item: def, ranges }) => item(def, ranges ? { ranges } : {}));
    },
  };
}

/**
 * What can be typed: the pages and the characters that lead to them. `go`
 * is called with the id of the page that is chosen; `hint(id)` is the key
 * that opens a page from anywhere ('' if it has none).
 */
export function helpPage({ pages, go, hint = () => '' }) {
  return {
    id: 'help',
    prefix: '?',
    name: 'What can be typed here',
    short: 'help',
    placeholder: '',
    empty: 'Nothing else.',
    find(query) {
      const how = (page) => {
        if (page.prefix === null) return 'from the commands';
        return page.prefix === '' ? 'type a name, or words of the text' : `begin with ${page.prefix}`;
      };
      const items = pages().filter((page) => page.id !== 'help').map((page) => ({
        id: page.id,
        label: page.name,
        detail: how(page),
        hint: hint(page.id),
        stays: true,
        run: () => go(page.id),
      }));
      if (query.trim() === '') return items;
      return items.filter((entry) => fuzzy(query, entry.label));
    },
  };
}
