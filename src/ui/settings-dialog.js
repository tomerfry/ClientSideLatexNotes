/* The settings dialog, made from the schema: a row for every setting, with the
 * control its type asks for, in the categories and sections the schema names.
 *
 *   boolean  a switch                    select  a list of choices
 *   number   a field, and a slider       string  a field
 *   text     a few lines                 color   a colour well and its value
 *   object   a table of two columns      (and `control` in the schema for the
 *                                         theme gallery, the colour table and
 *                                         the keys of the commands)
 *
 * A change applies at once and is stored at once; there is nothing to confirm
 * and nothing to cancel. What differs from its default is marked and can be
 * put back, one setting at a time or all of them, and what was put back can
 * be taken back. The same values can be read and written as JSON, in the
 * dialog or as a file.
 *
 * The dialog is modal: nothing behind it can be seen for certain or reached.
 * So whatever it has to say (what a file changed, why it was refused, that
 * something can be undone) it says inside itself, in the line above its foot.
 *
 * What can be worked out without a page is in src/app/settings-view.js.
 */

import {
  describeValue, exportText, groupSettings, hasSlider, importObject, matchesSetting, searchWords, wordsApart,
} from '../app/settings-view.js';
import { AUTO, THEMES, contrast, toHex } from '../app/themes.js';
import { h } from '../core/dom.js';
import { TABLE_LIMITS } from '../core/settings.js';
import { debounce } from '../core/util.js';
import { dateStamp, download, pickFiles } from '../notes/files.js';
import { confirmDialog, onBackdropClick } from './dialog.js';
import { icon } from './icons.js';
import { keysControl } from './keys-control.js';

const MAX_FILE = 2_000_000;
const FAINT = 3;          // a colour closer than this to what it stands on is hard to see (WCAG 2, for what is drawn)
let current = null;       // the dialog that is open, if one is

const idOf = (key) => `setting-${key.replace(/[^A-Za-z0-9]+/g, '-')}`;
const tokenNow = (name) => toHex(getComputedStyle(document.documentElement).getPropertyValue(`--${name}`));
const six = (color) => toHex(color || '#808080').slice(0, 7);
/* The two digits that say how much of a colour is there, if it says: a colour well knows six digits. */
const alphaOf = (color) => {
  const hex = /^#[0-9a-f]{3,8}$/i.test(color) ? toHex(color) : '';
  return hex.length === 9 ? hex.slice(7) : '';
};
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/* Fill `element` with `text`, the words that were searched for marked in it. */
function mark(element, text, words) {
  const lower = text.toLowerCase();
  const spans = [];
  for (const word of words) {
    for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + word.length)) spans.push([at, at + word.length]);
  }
  if (spans.length === 0) {
    if (element.childElementCount > 0 || element.textContent !== text) element.textContent = text;
    return;
  }
  spans.sort((a, b) => a[0] - b[0]);
  const nodes = [];
  let pos = 0;
  for (const [from, to] of spans) {
    if (from < pos) continue;
    nodes.push(text.slice(pos, from), h('mark', text.slice(from, to)));
    pos = to;
  }
  nodes.push(text.slice(pos));
  element.replaceChildren(...nodes.filter((node) => node !== ''));
}

/* A field shows a value that came from elsewhere, unless it is the same: writing
 * a field's own text back into it would move the cursor of whoever is typing there. */
const show = (field, value) => {
  if (field.value !== value) field.value = value;
};

/* Mark a field as holding something that is not used, and say why to whoever points at it. */
function flagField(field, wrong) {
  if (wrong) field.setAttribute('aria-invalid', 'true');
  else field.removeAttribute('aria-invalid');
  field.title = wrong;
}

/* ── one control for each type ─────────────────────────────────
 * Each takes the setting's definition and `{ id, labelId, descId, commit,
 * complain, remark, say, settings }` and returns `{ node, refresh(value),
 * wide }`: commit(value) sets the setting, refresh(value) shows the value it
 * has now. complain(sentence) says what is wrong under the row,
 * remark(sentence) what is worth knowing, and say(sentence, { undo }) what a
 * change did elsewhere, in the dialog's own line, with a way to take it back. */

function switchControl(def, { id, descId, commit }) {
  const input = h('input', { type: 'checkbox', role: 'switch', class: 'switch', id, 'aria-describedby': descId });
  input.addEventListener('change', () => commit(input.checked));
  return {
    node: input,
    refresh(value) {
      input.checked = value;
    },
  };
}

function numberControl(def, { id, descId, commit }) {
  const limits = { min: def.min, max: def.max, step: def.step ?? (def.integer ? 1 : 'any') };
  const field = h('input', { type: 'number', class: 'input setting-number', id, inputMode: def.integer ? 'numeric' : 'decimal', 'aria-describedby': descId, ...limits });
  const range = hasSlider(def) ? h('input', { type: 'range', class: 'setting-range', 'aria-label': def.label, 'aria-describedby': descId, ...limits }) : null;
  // The field waits until the number is written out: half of it is another number.
  field.addEventListener('change', () => commit(field.value));
  range?.addEventListener('input', () => commit(Number(range.value)));
  return {
    node: [range, field, def.unit ? h('span', { class: 'setting-unit' }, def.unit) : null],
    refresh(value) {
      show(field, String(value));
      if (range) range.value = String(value);
    },
  };
}

function selectControl(def, { id, descId, commit }) {
  const select = h('select', { class: 'input', id, 'aria-describedby': descId }, def.options.map((option) => h('option', option.label)));
  select.addEventListener('change', () => commit(def.options[select.selectedIndex].value));
  return {
    node: select,
    refresh(value) {
      select.selectedIndex = def.options.findIndex((option) => option.value === value);
    },
  };
}

function stringControl(def, { id, descId, commit }) {
  const field = h('input', { type: 'text', class: 'input setting-string', id, placeholder: def.placeholder ?? '', spellcheck: false, autocomplete: 'off', 'aria-describedby': descId });
  field.addEventListener('change', () => commit(field.value));
  return { node: field, refresh: (value) => show(field, value) };
}

function textControl(def, { id, descId, commit }) {
  const field = h('textarea', { class: 'input setting-text-field', id, rows: 5, placeholder: def.placeholder ?? '', spellcheck: false, 'aria-describedby': descId });
  const later = debounce(() => commit(field.value), 600);
  field.addEventListener('input', later);
  field.addEventListener('change', () => {
    later.cancel();
    commit(field.value);
  });
  return { node: field, wide: true, refresh: (value) => show(field, value) };
}

/* What to say of a colour of one's own that will be hard to see where it is used ('' if it will not be). */
function faintness(color, grounds) {
  const worst = grounds
    .map(([token, name]) => [contrast(six(color), six(tokenNow(token))), name])
    .sort((a, b) => a[0] - b[0])[0];
  if (!worst || worst[0] >= FAINT) return '';
  return `In this theme the colour is close to ${worst[1]} (${worst[0].toFixed(1)} : 1), and will be hard to see there.`;
}

function colorControl(def, { id, descId, commit, remark }) {
  const well = h('input', { type: 'color', class: 'setting-well', 'aria-label': `${def.label}: choose` });
  const field = h('input', { type: 'text', class: 'input setting-hex', id, placeholder: 'the theme\u2019s', spellcheck: false, autocomplete: 'off', maxLength: 9, 'aria-describedby': descId });
  well.addEventListener('input', () => commit(well.value));
  field.addEventListener('change', () => commit(field.value.trim()));
  return {
    node: [well, field],
    refresh(value) {
      show(field, value);
      well.value = six(value || (def.token ? tokenNow(def.token) : ''));
      // An accent is written on the page and on the note: it has to stand out from both.
      remark(value && def.token === 'accent' ? faintness(value, [['bg', 'the background'], ['paper', 'the paper of the note']]) : '');
    },
  };
}

/* The themes, each shown in its own colours; the arrow keys go from one to the next. */
function themesControl(def, { labelId, descId, commit, settings }) {
  const sample = (id) => h(
    'span',
    { class: 'theme-sample', dataset: { theme: id }, 'aria-hidden': 'true' },
    h('span', { class: 'theme-sample-source' },
      h('span', h('i', { class: 't-command' }, '\\section'), h('i', { class: 't-brace' }, '{'), h('i', { class: 't-heading' }, 'Sets'), h('i', { class: 't-brace' }, '}')),
      h('span', h('i', { class: 't-math' }, '$a'), h('i', { class: 't-operator' }, '^'), h('i', { class: 't-number' }, '2'), h('i', { class: 't-math' }, ' + '), h('i', { class: 't-math-command' }, '\\pi'), h('i', { class: 't-math' }, '$')),
      h('span', h('i', { class: 't-comment' }, '% a note'))),
    h('span', { class: 'theme-sample-note' },
      h('span', h('b', '1'), ' Sets'),
      h('span', h('em', 'a'), h('sup', '2'), ' + \u03c0'),
      h('span', { class: 't-rule' })),
  );
  const card = (value, name, blurb, picture) => h(
    'button',
    { class: 'theme-card', type: 'button', role: 'radio', 'aria-checked': 'false', dataset: { value } },
    picture,
    h('span', { class: 'theme-name' }, name),
    h('span', { class: 'theme-blurb' }, blurb),
  );
  // "Match the system" shows half of each of the two themes it goes between.
  const day = h('span', { class: 'theme-sample-note' }, h('span', h('b', '1'), ' Day'), h('span', h('em', 'a'), h('sup', '2')));
  const night = h('span', { class: 'theme-sample-note' }, h('span', h('b', '1'), ' Night'), h('span', h('em', 'a'), h('sup', '2')));
  const halves = h('span', { class: 'theme-sample theme-sample-auto', 'aria-hidden': 'true' }, h('span', { class: 'theme-half' }, day), h('span', { class: 'theme-half' }, night));
  const cards = [
    ...THEMES.map((theme) => card(theme.id, theme.name, theme.blurb, sample(theme.id))),
    card(AUTO, 'Match the system', 'Light by day, dark by night.', halves),
  ];
  const group = h('div', { class: 'theme-gallery', role: 'radiogroup', 'aria-labelledby': labelId, 'aria-describedby': descId }, cards);
  for (const button of cards) button.addEventListener('click', () => commit(button.dataset.value));
  group.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    // From the card the keys are on; if they are on none of them, from the one that is chosen.
    const from = cards.includes(document.activeElement) ? document.activeElement : cards.find((button) => button.tabIndex === 0);
    const next = cards[(cards.indexOf(from) + step + cards.length) % cards.length];
    next.focus();
    commit(next.dataset.value);
  });
  const halvesFollow = () => {
    day.parentElement.dataset.theme = settings.get('appearance.themeLight');
    night.parentElement.dataset.theme = settings.get('appearance.themeDark');
  };
  return {
    node: group,
    wide: true,
    refresh(value) {
      for (const button of cards) {
        const chosen = button.dataset.value === value;
        button.setAttribute('aria-checked', String(chosen));
        button.tabIndex = chosen ? 0 : -1;
      }
      halvesFollow();
    },
    also: halvesFollow,
  };
}

/* A table of names and values. `makeRow(entry, changed, redraw)` makes the
 * fields of one row; the table keeps the rows, adds and removes them, and
 * sets the whole.
 *
 * What is on screen is what was typed, row by row; what is set is the rows
 * that can be: one with no name yet, one whose name another row above it has,
 * and one the setting would refuse (`refusedOf(name, value)` says why) stay
 * on screen as typed, marked, and are not in the setting until they are put
 * right. Every other row is set as it is typed, whatever is wrong with its
 * neighbours. `uselessOf(name, value)` says what is wrong with a row that is
 * set and does nothing. */
function tableOf(def, { commit, complain }, { addLabel, makeRow, blank, refusedOf = () => '', uselessOf = () => '' }) {
  const body = h('div', { class: 'setting-table' });
  const add = h('button', { class: 'btn setting-add', type: 'button' }, icon('plus'), addLabel);
  let rows = [];            // [name, value], as they are on screen
  let drawn = [];

  /* For each row: whether it is left out of the setting, and what is wrong with it. */
  const judge = () => {
    const taken = new Set();
    return rows.map(([name, value]) => {
      if (name === '') return { out: true, wrong: '' };                        // not written yet
      if (taken.has(name)) return { out: true, wrong: `\u201c${name}\u201d is in the table twice: the second one is left out.` };
      const refused = refusedOf(name, value);
      if (refused) return { out: true, wrong: `Left out: ${refused}` };
      taken.add(name);
      const useless = uselessOf(name, value);
      return { out: false, wrong: useless && `\u201c${name}\u201d does nothing: ${useless}` };
    });
  };
  const usable = (verdicts) => rows.filter((row, index) => !verdicts[index].out);

  /* Mark the rows that are not used or do nothing, and say the first of it. */
  const report = (verdicts = judge()) => {
    drawn.forEach((row, index) => row.flag?.(verdicts[index].wrong));
    complain(verdicts.find((verdict) => verdict.wrong)?.wrong ?? '');
  };
  /* Set the table to the rows that can be set. If the setting takes it, the row is refreshed, and
   * that comes back here (see refresh); if it does not, its sentence stays and so does what was typed. */
  const push = () => commit(Object.fromEntries(usable(judge())));

  function draw(focus = null) {
    drawn = rows.map((entry) => {
      const remove = h('button', { class: 'btn icon ghost', type: 'button', 'aria-label': `Remove ${entry[0] || 'this row'}`, title: 'Remove' }, icon('close'));
      remove.addEventListener('click', () => {
        rows.splice(rows.indexOf(entry), 1);
        draw();
        push();
        add.focus();
      });
      const made = makeRow(entry, push, () => draw(entry));
      return { ...made, element: h('div', { class: ['setting-table-row', def.control] }, made.fields, remove) };
    });
    body.replaceChildren(
      rows.length > 0 && def.columns ? h('div', { class: ['setting-table-row', 'setting-table-head', def.control], 'aria-hidden': 'true' }, def.columns.map((name) => h('span', name))) : null,
      ...drawn.map((row) => row.element),
    );
    add.disabled = blank() === null;
    if (focus) drawn[rows.indexOf(focus)]?.first.focus();
  }

  add.addEventListener('click', () => {
    const entry = blank();
    if (!entry) return;
    rows.push(entry);
    draw();
    if (entry[0] !== '') push();
    drawn[drawn.length - 1].first.focus();
  });

  return {
    node: h('div', { class: 'setting-table-box' }, body, add),
    wide: true,
    keeps: true,            // what is typed stays when the setting refuses it
    refresh(value) {
      const verdicts = judge();
      const mine = new Map(usable(verdicts));
      const names = Object.keys(value);
      // The same rows in another order are the same table: nothing is moved from under the hand that types.
      const same = drawn.length === rows.length && names.length === mine.size && names.every((name) => mine.get(name) === value[name]);
      if (same) drawn.forEach((row, index) => row.show?.(rows[index]));
      else {
        // Set from elsewhere: what is set now, and below it what is on screen and was never in the setting.
        rows = [...Object.entries(value), ...rows.filter((row, index) => verdicts[index].out)];
        draw();
      }
      report();
    },
    /** Before the setting is put back to its default: what was typed and never set goes with it. */
    clear() {
      rows = usable(judge());
      draw();
      report();
    },
    rows: () => rows,
  };
}

function tableControl(def, context) {
  const table = tableOf(def, context, {
    addLabel: 'Add a row',
    blank: () => ['', ''],
    uselessOf: (name, value) => def.rowProblem?.(name, value) ?? '',
    refusedOf(name, value) {
      if (name.length > TABLE_LIMITS.name) return `what a row is called can be ${TABLE_LIMITS.name} characters long at most.`;
      if (value.length > TABLE_LIMITS.value) return `what \u201c${name}\u201d stands for can be ${TABLE_LIMITS.value} characters long at most.`;
      return '';
    },
    makeRow(entry, changed) {
      const name = h('input', { type: 'text', class: 'input', value: entry[0], spellcheck: false, autocomplete: 'off', 'aria-label': def.columns?.[0] ?? 'Name' });
      const value = h('input', { type: 'text', class: 'input', value: entry[1], spellcheck: false, autocomplete: 'off', 'aria-label': def.columns?.[1] ?? 'Value' });
      name.addEventListener('change', () => {
        entry[0] = name.value;
        changed();
      });
      value.addEventListener('change', () => {
        entry[1] = value.value;
        changed();
      });
      return {
        fields: [name, value],
        first: name,
        flag(wrong) {
          for (const field of [name, value]) flagField(field, wrong);
        },
      };
    },
  });
  const count = h('span');
  const details = h('details', { class: 'setting-details' }, h('summary', count), table.node);
  return {
    ...table,
    node: details,
    refresh(value) {
      table.refresh(value);
      const size = Object.keys(value).length;
      count.textContent = size === 0 ? 'Nothing in the table' : plural(size, 'row', 'rows');
    },
  };
}

/* Colours of the theme, replaced one by one: which colour, and by what. */
function colorsControl(def, context) {
  const taken = () => new Set(table.rows().map(([name]) => name));
  const table = tableOf(def, context, {
    addLabel: 'Replace a colour',
    refusedOf: (name, value) => def.rowRefused?.(name, value) ?? '',
    blank() {
      const used = taken();
      const free = def.names.find(([name]) => !used.has(name));
      return free ? [free[0], tokenNow(free[0])] : null;      // it starts as what the theme has
    },
    makeRow(entry, changed, redraw) {
      const used = taken();
      const choices = def.names.filter(([name]) => name === entry[0] || !used.has(name));
      const which = h('select', { class: 'input', 'aria-label': 'Which colour' }, choices.map(([name, label]) => h('option', { value: name, selected: name === entry[0] }, label)));
      const well = h('input', { type: 'color', class: 'setting-well', value: six(entry[1]), 'aria-label': 'Choose the colour' });
      const field = h('input', { type: 'text', class: 'input setting-hex', value: entry[1], spellcheck: false, autocomplete: 'off', maxLength: 9, 'aria-label': 'The colour, as #1a2b3c' });
      which.addEventListener('change', () => {
        // Another colour of the theme, which starts as the theme has it: the colour that was chosen
        // for the background is not a colour for the text. Choosing which colour changes none.
        entry[0] = which.value;
        entry[1] = tokenNow(entry[0]);
        changed();
        redraw();           // the other rows may now choose what this one gave up
      });
      well.addEventListener('input', () => {
        entry[1] = well.value + alphaOf(entry[1]);        // a colour that lets others through goes on doing so
        show(field, entry[1]);
        changed();
      });
      field.addEventListener('change', () => {
        entry[1] = field.value.trim();
        changed();
      });
      return {
        fields: [which, well, field],
        first: which,
        show([, value]) {
          show(field, value);
          if (document.activeElement !== well) well.value = six(value);
        },
        flag: (wrong) => flagField(field, wrong),
      };
    },
  });
  return table;
}

const CONTROLS = { themes: themesControl, colors: colorsControl, keys: keysControl };
const BY_TYPE = {
  boolean: switchControl, number: numberControl, select: selectControl, string: stringControl, text: textControl, color: colorControl, object: tableControl,
};

/**
 * Open the settings (or come back to them, if they are open).
 * `focus` is the key of a setting to show, or the name of a category.
 */
export function openSettings({ settings, version = '', focus = null }) {
  if (current) {
    current.reveal(focus);
    return current;
  }
  const before = document.activeElement;

  /* The focus goes to the first control in `container` that can be seen, or to the list:
   * for when the button that had it has done its work and is no longer there. */
  function focusIn(container) {
    const control = [...container.querySelectorAll('.setting-control :is(input, select, textarea, button, summary)')]
      .find((candidate) => !candidate.disabled && candidate.tabIndex !== -1 && candidate.getClientRects().length > 0);
    (control ?? main).focus({ preventScroll: true });
  }

  /* ── what the dialog has to say ─────────────────────────────
   * One line above the foot: what just happened, and a way to take it back. It stays until
   * something else happens. (A toast would be drawn behind the dialog, and could not be reached.) */
  // Two places that are read aloud when what is in them changes, both there from the start (one
  // that is made when it is needed is not listened to yet): one waits its turn, one does not.
  const noticeStatus = h('span', { role: 'status' });
  const noticeAlert = h('span', { role: 'alert' });
  const noticeText = h('span', { class: 'settings-notice-text' }, noticeStatus, noticeAlert);
  const noticeUndo = h('button', { class: 'btn', type: 'button', hidden: true }, 'Undo');
  const noticeClose = h('button', { class: 'btn icon ghost', type: 'button', 'aria-label': 'Dismiss', title: 'Dismiss', hidden: true }, icon('close'));
  const notice = h('div', { class: 'settings-notice' }, noticeText, noticeUndo, noticeClose);
  let undo = null;
  /** Say `text` (a sentence, or several). `tone`: 'ok', 'warn' or 'error'. `undo()` takes back what it is about. */
  function say(text, { tone = 'ok', undo: takeBack = null } = {}) {
    undo = takeBack;
    notice.dataset.tone = tone;
    noticeStatus.textContent = tone === 'error' ? '' : text;
    noticeAlert.textContent = tone === 'error' ? text : '';
    noticeUndo.hidden = !takeBack;
    noticeClose.hidden = false;
  }
  function unsay() {
    undo = null;
    delete notice.dataset.tone;
    noticeStatus.textContent = '';
    noticeAlert.textContent = '';
    noticeUndo.hidden = true;
    noticeClose.hidden = true;
  }
  noticeUndo.addEventListener('click', () => {
    const takeBack = undo;
    const within = notice.contains(document.activeElement);
    unsay();
    takeBack?.();
    say('Taken back.');
    if (within) noticeClose.focus();
  });
  noticeClose.addEventListener('click', () => {
    const within = notice.contains(document.activeElement);
    unsay();
    if (within) (jsonView.hidden ? main : jsonText).focus({ preventScroll: true });
  });

  /* ── a row for each setting ─────────────────────────────── */
  const rows = new Map();
  function buildRow(def) {
    const id = idOf(def.key);
    const labelId = `${id}-label`;
    const descId = `${id}-desc`;
    const label = h('label', { class: 'setting-label', id: labelId, for: id });
    const desc = h('p', { class: 'setting-desc', id: descId });
    const problem = h('p', { class: 'setting-problem', role: 'alert', hidden: true });
    const note = h('p', { class: 'setting-remark', hidden: true });
    const reset = h('button', { class: 'btn icon ghost setting-reset', type: 'button', hidden: true }, icon('reset'));
    const complain = (message) => {
      problem.textContent = message;
      problem.hidden = message === '';
    };
    const remark = (message) => {
      if (note.textContent !== message) note.textContent = message;
      note.hidden = message === '';
    };
    const commit = (value) => {
      unsay();                         // what the line said was about what came before
      const taken = settings.set(def.key, value);
      complain(taken ? '' : settings.problem(def.key, value));
      // The control shows the value that stands: what was typed, held to its limits, or what was
      // there before. A table is the exception: a row that is refused stays as it was typed.
      if (taken || !control.keeps) refresh();
      return taken;
    };
    const control = (CONTROLS[def.control] ?? BY_TYPE[def.type])(def, { id, labelId, descId, commit, complain, remark, say, settings });
    const element = h(
      'div',
      { class: ['setting', control.wide && 'wide'], dataset: { key: def.key } },
      h('div', { class: 'setting-text' }, h('div', { class: 'setting-title' }, label, reset), desc),
      h('div', { class: 'setting-control' }, control.node),
      problem,
      note,
    );
    reset.title = `Back to the default: ${describeValue(def, def.default)}`;
    reset.setAttribute('aria-label', `Put \u201c${def.label}\u201d back to its default`);
    /* Put the setting back, and answer with what it was: for whoever offers to take that back. */
    function restore() {
      const was = settings.get(def.key);
      control.clear?.();
      settings.reset(def.key);
      complain('');
      return was;
    }
    reset.addEventListener('click', () => {
      const was = restore();
      focusIn(element);              // the button that was pressed is gone
      say(`\u201c${def.label}\u201d is back to its default.`, { undo: () => settings.set(def.key, was) });
    });
    function refresh() {
      const changed = !settings.isDefault(def.key);
      element.toggleAttribute('data-changed', changed);
      reset.hidden = !changed;
      control.refresh(settings.get(def.key));
    }
    refresh();
    return { def, element, label, desc, refresh, restore, control };
  }

  const groups = groupSettings(settings.schema).map((category) => {
    const count = h('span', { class: 'settings-cat-count', title: 'Changed from their defaults' });
    const button = h('button', { class: 'settings-cat', type: 'button' }, h('span', category.name), count);
    const sections = category.sections.map((section) => {
      const list = section.settings.map((def) => {
        const row = buildRow(def);
        rows.set(def.key, row);
        return row;
      });
      return { rows: list, element: h('div', { class: 'settings-section' }, h('h4', section.name), list.map((row) => row.element)) };
    });
    const heading = h('h3', { tabIndex: -1 }, category.name);
    const restore = h('button', { class: 'btn ghost settings-restore', type: 'button', hidden: true }, icon('reset'), 'Defaults');
    const element = h(
      'section',
      { class: 'settings-category', 'aria-label': category.name },
      h('header', heading, restore),
      sections.map((section) => section.element),
    );
    const all = sections.flatMap((section) => section.rows);
    /* What the button puts back: the rows that are in sight, so that a search which shows two
     * settings does not reset the twenty it hides. */
    const inSight = () => all.filter((row) => !row.element.hidden && !settings.isDefault(row.def.key));
    restore.addEventListener('click', () => {
      const were = inSight().map((row) => [row.def.key, row.restore()]);
      focusIn(element);
      say(`${category.name}: ${plural(were.length, 'setting is', 'settings are')} back to ${were.length === 1 ? 'its default' : 'their defaults'}.`, {
        undo: () => {
          for (const [key, was] of were) settings.set(key, was);
        },
      });
    });
    button.addEventListener('click', () => {
      scrollTo(element);
      // As a link to a place in a page does: the keys go on from there, not from the list of categories.
      heading.focus({ preventScroll: true });
    });
    return { name: category.name, button, count, restore, sections, element, all, inSight };
  });

  /* ── the frame around them ──────────────────────────────── */
  const search = h('input', { type: 'search', class: 'input settings-search', placeholder: 'Search settings', 'aria-label': 'Search settings', autocomplete: 'off', spellcheck: false });
  const onlyChanged = h('input', { type: 'checkbox', id: 'settings-only-changed' });
  const changedCount = h('span');
  const close = h('button', { class: 'btn icon ghost', type: 'button', title: 'Close', 'aria-label': 'Close the settings' }, icon('close'));
  const empty = h('p', { class: 'panel-empty', hidden: true });
  const main = h('div', { class: 'settings-main', tabIndex: -1 }, groups.map((group) => group.element), empty);
  const nav = h('nav', { class: 'settings-nav', 'aria-label': 'Categories' }, groups.map((group) => group.button));

  const jsonText = h('textarea', { class: 'input settings-json-text', spellcheck: false, 'aria-label': 'Everything that differs from its default, as JSON' });
  const jsonProblem = h('div', { class: 'setting-problem', role: 'alert', hidden: true });
  const jsonAgain = h('button', { class: 'btn', type: 'button' }, 'Read them again');
  const jsonStale = h('p', { class: 'setting-remark', hidden: true }, 'The settings have changed since this was written. Apply sets them to what is written here. ', jsonAgain);
  const jsonApply = h('button', { class: 'btn primary', type: 'button' }, 'Apply');
  const jsonView = h(
    'div',
    { class: 'settings-json', hidden: true },
    h('p', { class: 'setting-desc' }, 'Everything that differs from its default, by the key of each setting. Take a line out and the setting goes back to its default. Nothing changes until all of it can be applied.'),
    jsonText,
    jsonProblem,
    jsonStale,
    h('div', { class: 'dialog-actions' }, jsonApply),
  );

  const jsonToggle = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false' }, icon('code'), 'As JSON');
  const importButton = h('button', { class: 'btn', type: 'button' }, icon('upload'), 'Import\u2026');
  const exportButton = h('button', { class: 'btn', type: 'button' }, icon('download'), 'Export');
  const resetAll = h('button', { class: 'btn danger', type: 'button' }, 'Reset everything\u2026');

  const dialog = h(
    'dialog',
    { class: 'dialog settings', 'aria-labelledby': 'settings-title' },
    h(
      'header',
      { class: 'settings-head' },
      h('h2', { class: 'dialog-title', id: 'settings-title' }, 'Settings'),
      search,
      h('label', { class: 'settings-only', for: 'settings-only-changed' }, onlyChanged, changedCount),
      close,
    ),
    h('div', { class: 'settings-body' }, nav, main, jsonView),
    notice,
    h('footer', { class: 'settings-foot' }, jsonToggle, importButton, exportButton, h('span', { class: 'settings-foot-space' }), resetAll),
  );

  /* ── what is shown ──────────────────────────────────────── */
  const still = () => document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  function scrollTo(element) {
    main.scrollTo({ top: element.offsetTop, behavior: still() ? 'auto' : 'smooth' });
  }

  let frame = 0;
  function spy() {
    frame = 0;
    const shown = groups.filter((group) => !group.element.hidden);
    const atEnd = main.scrollTop + main.clientHeight >= main.scrollHeight - 2;
    let active = shown[0];
    for (const group of shown) if (group.element.offsetTop <= main.scrollTop + 48) active = group;
    if (atEnd && main.scrollTop > 0) active = shown[shown.length - 1];
    for (const group of groups) {
      if (group !== active) group.button.removeAttribute('aria-current');
      else if (group.button.getAttribute('aria-current') !== 'true') {
        group.button.setAttribute('aria-current', 'true');
        // Where the categories lie in a row that scrolls, the one in view is kept in sight.
        if (nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: group.button.offsetLeft - nav.clientWidth / 2 + group.button.offsetWidth / 2 });
      }
    }
  }
  main.addEventListener('scroll', () => {
    if (!frame) frame = requestAnimationFrame(spy);
  }, { passive: true });

  function count() {
    let total = 0;
    for (const group of groups) {
      const changed = group.all.filter((row) => !settings.isDefault(row.def.key)).length;
      const inSight = group.inSight().length;
      group.count.textContent = changed ? String(changed) : '';
      group.restore.hidden = inSight === 0;
      group.restore.title = inSight === changed
        ? `Put every setting of ${group.name} back to its default`
        : `Put the ${plural(inSight, 'setting', 'settings')} of ${group.name} shown here back to ${inSight === 1 ? 'its default' : 'their defaults'}`;
      total += changed;
    }
    changedCount.textContent = `Only what was changed (${total})`;
    resetAll.disabled = total === 0;
  }

  /* With "only what was changed", a row that is put back while it is in sight stays there until
   * the list is asked for again: it would otherwise go from under the pointer that is dragging
   * its slider, or take the focus with it. */
  const held = new Set();
  function filter() {
    const words = searchWords(search.value);
    let shown = 0;
    for (const group of groups) {
      let inGroup = 0;
      for (const section of group.sections) {
        let inSection = 0;
        for (const row of section.rows) {
          const wanted = !onlyChanged.checked || !settings.isDefault(row.def.key) || held.has(row.def.key);
          const visible = matchesSetting(row.def, words) && wanted;
          row.element.hidden = !visible;
          if (!visible) continue;
          // A long control shows the part of itself that the words are about, if they are about a
          // part of it: those of them that do not say what the setting is called. ("new" is in the
          // explanation of the keys, and is the name of one command: that row is the answer, and
          // not every row there is. So it is for "keys new".)
          row.control.search?.(wordsApart(row.def, words));
          inSection += 1;
          mark(row.label, row.def.label, words);
          mark(row.desc, row.def.description, words);
        }
        section.element.hidden = inSection === 0;
        inGroup += inSection;
      }
      group.element.hidden = inGroup === 0;
      group.button.disabled = inGroup === 0;
      shown += inGroup;
    }
    empty.hidden = shown > 0;
    if (shown === 0) {
      empty.replaceChildren(h('b', 'Nothing here'), words.length > 0 ? `No setting has \u201c${search.value.trim()}\u201d in its name or its explanation.` : 'Every setting is as it came.');
    }
    count();
    spy();
  }
  /* The list as it is asked for now, from its top. */
  function list() {
    held.clear();
    filter();
    main.scrollTop = 0;
  }

  search.addEventListener('input', list);
  // Escape takes back the search before it closes the dialog.
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || search.value === '' || event.isComposing) return;
    event.preventDefault();
    search.value = '';
    list();
  });
  onlyChanged.addEventListener('change', list);

  /* ── settings that a file or pasted text may not change unasked ──
   * Those that decide what the page downloads (`asks` in the schema). The question shows what
   * would be set, in full: an address is judged by reading it. */
  const wary = (changes) => changes
    .map(([key, value, previous]) => ({ def: settings.definition(key), value, why: settings.definition(key).asks?.(value, previous) ?? '' }))
    .filter((change) => change.why);
  /* Ask about them. Answers with the keys to leave as they are: none, if there was nothing to ask or the answer was yes. */
  async function declined(changes, source) {
    const asked = wary(changes);
    if (asked.length === 0) return [];
    const yes = await confirmDialog({
      title: 'Change what this page loads?',
      text: `${source} would change ${asked.length === 1 ? 'a setting that decides' : 'settings that decide'} what Lemma downloads. Say yes only if you know where it comes from and what it sets.`,
      body: h('dl', { class: 'dialog-list' }, asked.map(({ def, value, why }) => [
        h('dt', def.label),
        h('dd', h('code', describeValue(def, value)), h('span', why)),
      ])),
      confirm: asked.length === 1 ? 'Change it' : 'Change them',
      cancel: asked.length === 1 ? 'Leave it as it is' : 'Leave them as they are',
      danger: true,
    });
    return yes ? [] : asked.map(({ def }) => def.key);
  }
  const labelsOf = (keys) => keys.map((key) => `\u201c${settings.definition(key).label}\u201d`).join(', ');

  /* ── as JSON, as a file ─────────────────────────────────── */
  let filled = '';        // the text of the JSON view as it was last written from the settings
  const fillJson = () => {
    filled = `${JSON.stringify(settings.overrides(), null, 2)}\n`;
    jsonText.value = filled;
    jsonProblem.hidden = true;
    jsonStale.hidden = true;
  };
  const jsonComplain = (...nodes) => {
    jsonProblem.replaceChildren(...nodes);
    jsonProblem.hidden = false;
  };

  jsonToggle.addEventListener('click', () => {
    const asJson = jsonView.hidden;
    jsonView.hidden = !asJson;
    main.hidden = asJson;
    nav.hidden = asJson;
    search.disabled = asJson;
    onlyChanged.disabled = asJson;
    jsonToggle.setAttribute('aria-pressed', String(asJson));
    if (asJson) {
      fillJson();
      jsonText.focus();
    }
  });
  jsonAgain.addEventListener('click', () => {
    fillJson();
    jsonText.focus();
  });
  jsonApply.addEventListener('click', async () => {
    unsay();
    let wanted;
    let refused;
    try {
      wanted = JSON.parse(jsonText.value);
      refused = settings.problems(wanted);
    } catch (error) {
      jsonComplain(error instanceof SyntaxError ? `This is not JSON: ${error.message}` : 'Settings are written as { "key": value, \u2026 }.');
      return;
    }
    // All of it or none: a table that goes back to its default because of one wrong row in it,
    // while the text that was typed is replaced, is work lost twice.
    if (refused.length > 0) {
      jsonComplain(
        h('b', 'Nothing was applied.'),
        ` ${plural(refused.length, 'line', 'lines')} cannot be:`,
        h('ul', refused.map(([key, why]) => h('li', h('code', key), ` ${why}`))),
      );
      return;
    }
    const left = await declined(settings.changes(wanted), 'This text');
    if (left.length > 0) {
      jsonComplain(h('b', 'Nothing was applied.'), ` ${labelsOf(left)} would have changed.`);
      return;
    }
    const was = settings.overrides();
    const changed = settings.changes(wanted).length;
    settings.replaceOverrides(wanted);
    fillJson();
    if (changed === 0) say('Nothing differs from what is set already.');
    else say(`Applied: ${plural(changed, 'setting', 'settings')} changed.`, { undo: () => settings.replaceOverrides(was) });
  });

  exportButton.addEventListener('click', () => {
    download(`lemma-settings-${dateStamp()}.json`, exportText(settings.overrides(), { version }), 'application/json');
  });
  importButton.addEventListener('click', async () => {
    const [file] = await pickFiles({ accept: '.json,application/json', multiple: false });
    if (!file) return;
    let incoming;
    let refused;
    try {
      if (file.size > MAX_FILE) throw new Error('This file is too large to be a settings file.');
      incoming = importObject(await file.text());
      refused = settings.problems(incoming);
    } catch (error) {
      say(error.message, { tone: 'error' });
      return;
    }
    // A file sets what it names and nothing else: one that holds three colours changes three colours.
    const except = await declined(settings.changes(incoming, { merge: true }), `\u201c${file.name}\u201d`);
    const was = settings.overrides();
    const changed = settings.changes(incoming, { merge: true, except }).length;
    settings.mergeOverrides(incoming, { except });
    const parts = [changed === 0 ? `Nothing in ${file.name} differs from what is set already.` : `${plural(changed, 'setting', 'settings')} taken from ${file.name}.`];
    if (except.length > 0) parts.push(`Left as ${except.length === 1 ? 'it was' : 'they were'}: ${labelsOf(except)}.`);
    if (refused.length > 0) parts.push(`Not understood, and left out: ${refused.map(([key, why]) => `${key} (${why.replace(/\.$/, '')})`).join('; ')}.`);
    say(parts.join(' '), {
      tone: refused.length > 0 || except.length > 0 ? 'warn' : 'ok',
      undo: changed > 0 ? () => settings.replaceOverrides(was) : null,
    });
  });
  resetAll.addEventListener('click', async () => {
    const sure = await confirmDialog({
      title: 'Put every setting back to its default?',
      text: 'The theme, the fonts, the layout: all as they first were. The notes are not touched, and nothing leaves the trash sooner than it would have.',
      confirm: 'Reset everything',
      danger: true,
    });
    if (!sure) return;
    const was = settings.overrides();
    for (const row of rows.values()) row.control.clear?.();
    settings.resetAll();
    (jsonView.hidden ? main : jsonText).focus({ preventScroll: true });       // the button is of no use now, and says so
    say('Every setting is back to its default.', { undo: () => settings.replaceOverrides(was) });
  });

  /* ── following the settings, wherever they are changed ──── */
  const stops = [
    settings.onChange((key) => {
      rows.get(key)?.refresh();
      if (key.startsWith('appearance.')) {
        // A colour that is "the theme's own" is another colour in another theme.
        for (const row of rows.values()) if (row.def.type === 'color' || row.control.also) row.refresh();
      }
      if (onlyChanged.checked) {
        if (settings.isDefault(key) && rows.get(key) && !rows.get(key).element.hidden) held.add(key);
        filter();
      } else count();
      // The text of the JSON view follows the settings until somebody has written in it.
      if (jsonView.hidden) return;
      if (jsonText.value === filled) fillJson();
      else jsonStale.hidden = false;
    }),
    settings.onKept((kept) => {
      if (kept) say('The settings are stored again.');
      else say('The settings could not be stored: the browser\u2019s storage is full, or closed to this page. What is set holds until the page is closed.', { tone: 'error' });
    }),
  ];

  function reveal(target) {
    if (!target) return;
    const row = rows.get(target);
    const group = groups.find((entry) => entry.name === target);
    if (!row && !group) return;
    if (!jsonView.hidden) jsonToggle.click();
    search.value = '';
    onlyChanged.checked = false;
    held.clear();
    filter();
    if (group) {
      main.scrollTop = group.element.offsetTop;
      group.button.focus();
      return;
    }
    // In the middle of what can be seen; a row longer than that (the keys of the commands) from its
    // top, and with the heading of its section where it is the first under it.
    if (row.element.offsetHeight <= main.clientHeight * 0.8) row.element.scrollIntoView({ block: 'center' });
    else (row.element.previousElementSibling?.tagName === 'H4' ? row.element.previousElementSibling : row.element).scrollIntoView({ block: 'start' });
    focusIn(row.element);            // of a group of choices, the one that is chosen
  }

  const shut = () => dialog.close();
  close.addEventListener('click', shut);
  onBackdropClick(dialog, shut);
  dialog.addEventListener('close', () => {
    for (const stop of stops) stop();
    cancelAnimationFrame(frame);
    dialog.remove();
    current = null;
    if (before?.isConnected) before.focus({ preventScroll: true });
  });

  document.body.append(dialog);
  dialog.showModal();
  filter();
  if (!settings.kept) say('The settings cannot be stored: the browser\u2019s storage is full, or closed to this page. What is set holds until the page is closed.', { tone: 'error' });
  if (focus) reveal(focus);
  else if (matchMedia('(pointer: fine)').matches) search.focus();
  else main.focus();

  current = { element: dialog, close: shut, reveal };
  return current;
}
