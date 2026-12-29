/* What the settings dialog works out from the schema (src/app/settings-view.js). */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  describeValue, exportText, groupSettings, hasSlider, importObject, isSettingsFile, matchesSetting, searchWords,
} from '../../src/app/settings-view.js';
import { SCHEMA } from '../../src/core/settings-schema.js';
import { Settings } from '../../src/core/settings.js';

const def = (key) => SCHEMA.find((entry) => entry.key === key);

test('settings are laid out by category and section, in the order of the schema', () => {
  const groups = groupSettings(SCHEMA);
  assert.deepEqual(groups.map((group) => group.name), ['Appearance', 'Editor', 'Autocomplete', 'Preview', 'Document', 'Layout', 'Notes', 'Engine']);
  assert.deepEqual(groups[0].sections.map((section) => section.name), ['Theme', 'Colours', 'Interface']);
  assert.equal(groups[0].sections[0].settings[0].key, 'appearance.theme');
  const all = groups.flatMap((group) => group.sections.flatMap((section) => section.settings));
  assert.equal(all.length, SCHEMA.length);
  assert.equal(new Set(all).size, SCHEMA.length, 'each setting once');
  // A section that comes up again later in the schema does not make a second heading.
  const mixed = groupSettings([
    { key: 'a', category: 'A', section: 'One' }, { key: 'b', category: 'B', section: 'One' }, { key: 'c', category: 'A', section: 'One' },
  ]);
  assert.deepEqual(mixed.map((group) => [group.name, group.sections.map((section) => section.settings.length)]), [['A', [2]], ['B', [1]]]);
});

test('a search finds a setting by its name, its explanation, its key or a choice', () => {
  assert.deepEqual(searchWords('  Font   SIZE '), ['font', 'size']);
  assert.deepEqual(searchWords(''), []);
  const fontSize = def('editor.fontSize');
  assert.ok(matchesSetting(fontSize, []));
  assert.ok(matchesSetting(fontSize, searchWords('font size')));
  assert.ok(matchesSetting(fontSize, searchWords('size font')), 'in any order');
  assert.ok(matchesSetting(fontSize, searchWords('editor.fontsize')), 'by its key');
  assert.ok(matchesSetting(fontSize, searchWords('source')), 'by its explanation');
  assert.ok(!matchesSetting(fontSize, searchWords('font preview')));
  assert.ok(matchesSetting(def('editor.keymap'), searchWords('vim')), 'by one of its choices');
  assert.ok(matchesSetting(def('appearance.theme'), searchWords('monokai')));
  const found = (query) => SCHEMA.filter((entry) => matchesSetting(entry, searchWords(query))).map((entry) => entry.key);
  assert.deepEqual(found('trash'), ['notes.trashDays']);
  assert.deepEqual(found('zzz'), []);
});

test('a value is described as a person reads it', () => {
  assert.equal(describeValue(def('editor.fontSize'), 14), '14 px');
  assert.equal(describeValue(def('editor.lineHeight'), 1.6), '1.6');
  assert.equal(describeValue(def('editor.wordWrap'), true), 'on');
  assert.equal(describeValue(def('editor.wordWrap'), false), 'off');
  assert.equal(describeValue(def('layout.previewSide'), 'below'), 'Below the editor');
  assert.equal(describeValue(def('layout.previewSide'), 'nowhere'), 'nowhere');
  assert.equal(describeValue(def('editor.fontFamily'), ''), 'empty');
  assert.equal(describeValue(def('appearance.accent'), ''), 'the theme\u2019s own');
  assert.equal(describeValue(def('appearance.accent'), '#abc'), '#abc');
  assert.equal(describeValue(def('appearance.colors'), {}), 'nothing');
  assert.equal(describeValue(def('appearance.colors'), { bg: '#000' }), '1 entry');
  assert.match(describeValue(def('editor.mathShortcutTable'), def('editor.mathShortcutTable').default), /^\d+ entries$/);
});

test('a number has a slider where a slider can reach its values', () => {
  assert.equal(hasSlider(def('editor.fontSize')), true);
  assert.equal(hasSlider(def('layout.split')), true);
  assert.equal(hasSlider(def('notes.trashDays')), false, '3650 steps are too many for a slider');
  assert.equal(hasSlider({ type: 'number', min: 0 }), false);
  assert.equal(hasSlider(def('editor.wordWrap')), false);
});

test('settings go into a file and come back out of it', () => {
  const settings = new Settings({ schema: SCHEMA });
  settings.set('appearance.theme', 'monokai');
  settings.set('editor.fontSize', 16);
  settings.set('appearance.colors', { bg: '#101010' });
  const text = exportText(settings.overrides(), { version: '0.1.0', now: new Date('2026-12-29T12:00:00Z') });
  assert.ok(text.endsWith('}\n'));
  const file = JSON.parse(text);
  assert.deepEqual([file.kind, file.version, file.exported], ['lemma-settings', '0.1.0', '2026-12-29T12:00:00.000Z']);
  const other = new Settings({ schema: SCHEMA });
  assert.deepEqual(other.replaceOverrides(importObject(text)), []);
  assert.deepEqual(other.overrides(), settings.overrides());
  // The bare overrides, as the dialog shows them as JSON, are a settings file too.
  assert.deepEqual(importObject(JSON.stringify(settings.overrides())), settings.overrides());
  assert.deepEqual(importObject('{}'), {});
});

test('a file of settings is told from a note, by what it says it is', () => {
  const settings = new Settings({ schema: SCHEMA });
  settings.set('appearance.theme', 'monokai');
  assert.equal(isSettingsFile(exportText(settings.overrides(), { version: '0.1.0' })), true);
  assert.equal(isSettingsFile(exportText({}, {})), true);
  // The bare overrides are settings to the dialog, which was asked for settings; among notes they are JSON like any other.
  assert.equal(isSettingsFile(JSON.stringify(settings.overrides())), false);
  for (const text of ['', '{}', 'null', '[]', '\\section{lemma-settings}', '{"kind":"lemma-settings"', '{"kind":"lemma-notes","notes":[]}', '% "kind": "lemma-settings"\n\\section{A note about them}']) {
    assert.equal(isSettingsFile(text), false, text);
  }
  assert.equal(isSettingsFile(undefined), false);
  assert.equal(isSettingsFile(5), false);
});

test('a file that holds no settings is refused, and it is said why', () => {
  assert.throws(() => importObject('{not json'), /not JSON/);
  for (const text of ['null', '[]', '"x"', '5', '{"kind":"lemma-settings"}', '{"kind":"lemma-settings","settings":[]}', '{"kind":"other","settings":{}}',
    '{"name":"package","version":"1.0.0"}', '{"notes":[{"text":"x"}]}']) {
    assert.throws(() => importObject(text), /holds no Lemma settings/, text);
  }
});
