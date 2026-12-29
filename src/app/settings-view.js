/* What the settings dialog shows, worked out from the schema. Nothing here
 * needs a page, so it is tested as it is (tests/js/settings-view.test.js);
 * the dialog itself is src/ui/settings-dialog.js.
 */

/** The schema as the dialog lays it out: categories, their sections, the settings of each. */
export function groupSettings(schema) {
  const categories = [];
  for (const def of schema) {
    let category = categories.find((entry) => entry.name === def.category);
    if (!category) categories.push(category = { name: def.category, sections: [] });
    let section = category.sections.find((entry) => entry.name === def.section);
    if (!section) category.sections.push(section = { name: def.section, settings: [] });
    section.settings.push(def);
  }
  return categories;
}

/** What was typed into the search field, as the words to look for. */
export const searchWords = (query) => String(query).toLowerCase().split(/\s+/).filter(Boolean);

function haystack(def) {
  const options = (def.options ?? []).map((option) => option.label).join(' ');
  return `${def.label} ${def.description} ${def.key} ${def.category} ${def.section} ${options}`.toLowerCase();
}

/** Whether a setting has every one of the words in its own text: its name, its explanation, its key or its choices. */
export function namesSetting(def, words) {
  const text = haystack(def);
  return words.every((word) => text.includes(word));
}

/** Whether a setting is called by these words: every one is in its name, its key, or where it is filed. */
export function titlesSetting(def, words) {
  const text = `${def.label} ${def.key} ${def.category} ${def.section}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * The words of a search that do not say what the setting is called. They are what is asked of
 * its parts: "keys new" is, of the keys of the commands, those of the command called "new".
 */
export function wordsApart(def, words) {
  return words.filter((word) => !titlesSetting(def, [word]));
}

/**
 * Whether a search for these words finds a setting: by its own text, or in a way of its own
 * (`found` in the schema: the keys of the commands are found by the name of a command), or by
 * what it is called together with that ("keys fold").
 */
export function matchesSetting(def, words) {
  if (words.length === 0 || namesSetting(def, words)) return true;
  if (!def.found) return false;
  const apart = wordsApart(def, words);
  return apart.length > 0 && Boolean(def.found(apart));
}

/** A value as a person reads it: "14 px", "on", "Right of the editor". */
export function describeValue(def, value) {
  if (def.describe) return def.describe(value);
  switch (def.type) {
    case 'boolean':
      return value ? 'on' : 'off';
    case 'number':
      return def.unit ? `${value} ${def.unit}` : String(value);
    case 'select':
      return def.options.find((option) => option.value === value)?.label ?? String(value);
    case 'color':
      return value || 'the theme\u2019s own';
    case 'object': {
      const count = Object.keys(value).length;
      return count === 0 ? 'nothing' : `${count} ${count === 1 ? 'entry' : 'entries'}`;
    }
    default:
      return value === '' ? 'empty' : String(value);
  }
}

/** A number is given a slider where sliding can reach each of its values. */
export function hasSlider(def) {
  if (def.type !== 'number' || def.min === undefined || def.max === undefined) return false;
  return (def.max - def.min) / (def.step ?? 1) <= 240;
}

/* ── settings as a file ───────────────────────────────────── */

const KIND = 'lemma-settings';

/** The text of a settings file: what differs from the defaults, and what wrote it. */
export function exportText(overrides, { version = '', now = new Date() } = {}) {
  return `${JSON.stringify({ kind: KIND, version, exported: now.toISOString(), settings: overrides }, null, 2)}\n`;
}

const isTable = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Whether `text` is a file that exportText() wrote: settings, not a note. */
export function isSettingsFile(text) {
  if (typeof text !== 'string' || !text.includes(KIND)) return false;
  try {
    const parsed = JSON.parse(text);
    return isTable(parsed) && parsed.kind === KIND;
  } catch {
    return false;
  }
}

/**
 * The settings in the text of a file: one written by exportText(), or a bare
 * object of "key": value pairs. Throws an Error that says what is wrong.
 */
export function importObject(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`This is not a settings file: it is not JSON (${error.message}).`);
  }
  if (isTable(parsed) && parsed.kind === KIND && isTable(parsed.settings)) return parsed.settings;
  if (isTable(parsed) && !('kind' in parsed) && Object.keys(parsed).every((key) => /^[a-z]+\.[A-Za-z0-9.]+$/.test(key))) return parsed;
  throw new Error('This file holds no Lemma settings.');
}
