/* Templates with tab stops.
 *
 * The engine and the settings write a template as LaTeX with fields:
 * `\frac{${1:numerator}}{${2:denominator}}`. Inserting one puts the cursor in
 * its first field. Tab goes on to the next and Shift-Tab back; fields with
 * the same number are filled in together. After the last field Tab leaves the
 * template: one more stop is put at its end, unless the last field is there
 * already or the template says where to end up with `${0}`.
 *
 * A template can be put into a field of another: \sqrt into the numerator of
 * \frac. Its stops then come first and the ones that were still to come
 * follow, so Tab reaches the denominator all the same. (CodeMirror's own
 * snippets keep one template at a time and forget the one around it, which is
 * why this is not built on them.)
 *
 * A line of a template that starts with tabs is indented that many steps
 * further than the line the template is put on.
 *
 * Everything but the pointer handler is a function of the editor state, so
 * it is tested without a browser.
 */

import {
  Decoration, EditorSelection, EditorView, MapMode, Prec, StateEffect, StateField, Text, Transaction, WidgetType,
  indentUnit, keymap, pickedCompletion,
} from '../../vendor/codemirror/codemirror.js';

const FIELD = /\$\{\d*(?::[^{}]*)?\}/;
const FIELDS = /\$\{(\d*)(?::([^{}]*))?\}/g;

/** Does the text have fields at all? */
export const hasFields = (text) => FIELD.test(text);

/** The text a template inserts: its fields replaced by their defaults. */
export const plainText = (text) => text.replace(FIELDS, (_, _number, value) => value ?? '');

/**
 * A template taken apart: { lines, stops }. `lines` is its text without the
 * marks of the fields. `stops` are the places Tab visits, in that order:
 * each a list of { line, from, to }, several where a number is used more than
 * once. The numbered fields come first, then those without a number, and
 * `${0}` or the end of the template last.
 */
export function parseTemplate(text) {
  const lines = [];
  const numbered = new Map();
  const unnumbered = [];
  for (const raw of text.split(/\r\n?|\n/)) {
    let line = '';
    let last = 0;
    FIELDS.lastIndex = 0;
    for (let m = FIELDS.exec(raw); m; m = FIELDS.exec(raw)) {
      line += raw.slice(last, m.index);
      const value = m[2] ?? '';
      const place = { line: lines.length, from: line.length, to: line.length + value.length };
      line += value;
      last = m.index + m[0].length;
      const number = m[1] === '' ? null : Number(m[1]);
      if (number === null) unnumbered.push([place]);
      else if (numbered.has(number)) numbered.get(number).push(place);
      else numbered.set(number, [place]);
    }
    lines.push(line + raw.slice(last));
  }
  const stops = [...numbered.keys()].filter((number) => number > 0).sort((a, b) => a - b).map((number) => numbered.get(number));
  stops.push(...unnumbered);
  const line = lines.length - 1;
  const end = lines[line].length;
  if (numbered.has(0)) {
    stops.push(numbered.get(0));
  } else if (stops.length > 0 && !stops[stops.length - 1].some((place) => place.line === line && place.to === end)) {
    stops.push([{ line, from: end, to: end }]);
  }
  return { lines, stops };
}

/* The template as it goes into `state` at `pos`: its lines, indented, and its stops as ranges of the new text. */
function instantiate(template, state, pos) {
  const base = /^\s*/.exec(state.doc.lineAt(pos).text)[0];
  const unit = state.facet(indentUnit);
  const starts = [];
  const lines = [];
  let at = pos;
  template.lines.forEach((line, index) => {
    let text = line;
    let start = at;
    if (index > 0) {
      const tabs = /^\t*/.exec(line)[0].length;
      const indent = base + unit.repeat(tabs);
      text = indent + line.slice(tabs);
      start = at + indent.length - tabs;
    }
    starts.push(start);
    lines.push(text);
    at += text.length + 1;
  });
  const stops = template.stops.map((places) => (
    places.map((place) => ({ from: starts[place.line] + place.from, to: starts[place.line] + place.to }))
  ));
  return { lines, stops, end: at - 1 };
}

const fieldMark = Decoration.mark({ class: 'cm-snippetField' });
const fieldPoint = Decoration.widget({
  widget: new (class extends WidgetType {
    toDOM() {
      const span = document.createElement('span');
      span.className = 'cm-snippetFieldPosition';
      return span;
    }

    ignoreEvent() {
      return false;
    }
  })(),
});

let lastId = 0;

/* A stop: where it is, and which stop it was put into (`parent`, an id, or 0). */
const stopOf = (ranges, parent) => ({ id: ++lastId, parent, ranges });

/* The template that is being filled in: its stops, and the one the cursor is
 * in. There is always a stop after that one: arriving at the last stop is
 * the end of the template. */
class Template {
  constructor(stops, active) {
    this.stops = stops;
    this.active = active;
    // The field the cursor is in and those still to come are shown.
    this.decorations = Decoration.set(
      stops.slice(active).flatMap((stop) => stop.ranges.map(
        (range) => (range.from === range.to ? fieldPoint.range(range.from) : fieldMark.range(range.from, range.to)),
      )),
      true,
    );
  }

  /**
   * The template after `changes`, or null if it is over. A stop whose text
   * was deleted is no stop any more, and neither are those of a template
   * that was put into it. What is typed over the whole of the field the
   * cursor is in replaces the template that was put there, too.
   */
  map(changes) {
    const stops = [];
    const gone = new Set();
    const current = this.stops[this.active];
    changes.iterChangedRanges((from, to) => {
      if (current.ranges.some((range) => range.to > range.from && from <= range.from && range.to <= to)) gone.add(current.id);
    });
    let active = -1;
    this.stops.forEach((stop, index) => {
      const ranges = [];
      for (const range of stop.ranges) {
        const from = changes.mapPos(range.from, -1, MapMode.TrackDel);
        const to = changes.mapPos(range.to, 1, MapMode.TrackDel);
        if (from === null || to === null || gone.has(stop.parent)) {
          gone.add(stop.id);
          return;
        }
        ranges.push({ from, to });
      }
      if (index === this.active) active = stops.length;
      stops.push({ ...stop, ranges });
    });
    return active < 0 || active >= stops.length - 1 ? null : new Template(stops, active);
  }

  /** Is the whole selection inside the stop the cursor is in? */
  holds(selection) {
    const { ranges } = this.stops[this.active];
    return selection.ranges.every((range) => ranges.some((field) => field.from <= range.from && range.to <= field.to));
  }
}

const setTemplate = StateEffect.define({ map: (value, changes) => value && value.map(changes) });

const templateField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setTemplate)) return effect.value;
    let next = value;
    if (next && tr.docChanged) next = next.map(tr.changes);
    // A cursor that leaves the field leaves the template.
    if (next && tr.selection && !next.holds(tr.selection)) next = null;
    return next;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => (value ? value.decorations : Decoration.none)),
});

const selectionOf = (stop) => EditorSelection.create(stop.ranges.map((range) => EditorSelection.range(range.from, range.to)));

function goTo(target, template, index) {
  target.dispatch(target.state.update({
    selection: selectionOf(template.stops[index]),
    effects: setTemplate.of(index < template.stops.length - 1 ? new Template(template.stops, index) : null),
    scrollIntoView: true,
    userEvent: 'select',
  }));
  return true;
}

/** Is a template being filled in, with a stop still to come? */
export const inTemplate = (state) => Boolean(state.field(templateField, false));

/** On to the next stop of the template. False where there is none. */
export function nextField(target) {
  const template = target.state.field(templateField, false);
  return template ? goTo(target, template, template.active + 1) : false;
}

/** Back to the stop before. */
export function prevField(target) {
  const template = target.state.field(templateField, false);
  return template && template.active > 0 ? goTo(target, template, template.active - 1) : false;
}

/** Forget the stops: what is there stays as it is. */
export function leaveTemplate(target) {
  if (!target.state.field(templateField, false)) return false;
  target.dispatch(target.state.update({ effects: setTemplate.of(null) }));
  return true;
}

const parsed = new Map();

/**
 * Insert `text` over [from, to) and put the cursor in its first field.
 * `target` is the view, or anything with `state` and `dispatch`. With
 * `completion`, the change is marked as the choice of that suggestion.
 */
export function insertTemplate(target, text, from, to, completion = null) {
  let template = parsed.get(text);
  if (!template) {
    template = parseTemplate(text);
    if (parsed.size > 4000) parsed.clear();
    parsed.set(text, template);
  }
  const { state } = target;
  const { lines, stops, end } = instantiate(template, state, from);
  const { main } = state.selection;
  const until = to === main.from ? main.to : to;
  const changes = state.changes({ from, to: until, insert: Text.of(lines) });
  const spec = { changes, scrollIntoView: true, selection: EditorSelection.cursor(end) };
  if (completion) spec.annotations = [pickedCompletion.of(completion), Transaction.userEvent.of('input.complete')];
  if (stops.length > 0) {
    // Put into a field of another template, this one is filled in first and that one goes on afterwards.
    const around = state.field(templateField, false);
    const inside = around && around.stops[around.active].ranges.some((range) => range.from <= from && until <= range.to);
    const outer = inside ? around.map(changes) : null;
    const own = stops.map((ranges) => stopOf(ranges, outer ? outer.stops[outer.active].id : 0));
    const all = outer ? [...outer.stops.slice(0, outer.active + 1), ...own, ...outer.stops.slice(outer.active + 1)] : own;
    const active = outer ? outer.active + 1 : 0;
    spec.selection = selectionOf(own[0]);
    spec.effects = setTemplate.of(active < all.length - 1 ? new Template(all, active) : null);
  }
  target.dispatch(state.update(spec));
}

/* A click in another field of the template goes there: the innermost one under the pointer. */
function fieldAt(template, pos) {
  let found = -1;
  let size = Infinity;
  template.stops.forEach((stop, index) => {
    for (const range of stop.ranges) {
      if (range.from <= pos && pos <= range.to && range.to - range.from < size) {
        found = index;
        size = range.to - range.from;
      }
    }
  });
  return found;
}

/** Templates as an extension: the stops, and the keys and the pointer that move between them. */
export function templates() {
  return [
    templateField,
    Prec.high(keymap.of([
      { key: 'Tab', run: nextField, shift: prevField },
      { key: 'Escape', run: leaveTemplate },
    ])),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const template = view.state.field(templateField, false);
        if (!template) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        const index = fieldAt(template, pos);
        if (index < 0 || index === template.active) return false;
        return goTo(view, template, index);
      },
    }),
  ];
}
