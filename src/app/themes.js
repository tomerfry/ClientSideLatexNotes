/* The themes: what each is called, and what the application has to know about
 * it besides its colours, which are in styles/tokens.css and styles/themes.css.
 *
 * Nothing here touches the page (see appearance.js for that), so the settings
 * schema and the tests can use it as it is.
 */

export const THEMES = [
  { id: 'chalkboard', name: 'Chalkboard', dark: true, pattern: 'squares', blurb: 'Chalk on green slate.' },
  { id: 'blueprint', name: 'Blueprint', dark: true, pattern: 'squares', blurb: 'White lines on drafting blue.' },
  { id: 'paper', name: 'Graph paper', dark: false, pattern: 'squares', blurb: 'An exercise book: blue squares, blue-black ink.' },
  { id: 'manuscript', name: 'Manuscript', dark: false, pattern: 'none', blurb: 'Brown ink on parchment, rubric red.' },
  { id: 'monokai', name: 'Monokai', dark: true, pattern: 'none', blurb: 'The editor palette, pink in the lead.' },
  { id: 'midnight', name: 'Midnight', dark: true, pattern: 'dots', blurb: 'Near black, for a dark room.' },
  { id: 'daylight', name: 'Daylight', dark: false, pattern: 'none', blurb: 'Black on white, nothing else.' },
];

/* The defaults of appearance.theme, .themeLight and .themeDark; src/boot.js repeats them. */
export const DEFAULT_THEME = 'chalkboard';
export const DEFAULT_LIGHT = 'paper';
export const DEFAULT_DARK = 'chalkboard';

export const AUTO = 'auto';

/* Every colour a theme sets, by the name of its custom property without the
 * dashes, in the order the settings dialog lists them. */
export const COLOR_TOKENS = [
  ['bg', 'Background'],
  ['bg-2', 'Panels'],
  ['bg-3', 'Raised and hovered'],
  ['bg-inset', 'Fields'],
  ['line', 'Lines'],
  ['line-strong', 'Strong lines'],
  ['text', 'Text'],
  ['text-dim', 'Dim text'],
  ['text-faint', 'Faint text'],
  ['accent', 'Accent'],
  ['accent-ink', 'Text on the accent'],
  ['accent-2', 'Second accent'],
  ['ok', 'Good'],
  ['warn', 'Warning'],
  ['err', 'Error'],
  ['info', 'Note'],
  ['syn-command', 'Source: command'],
  ['syn-math', 'Source: formula'],
  ['syn-math-command', 'Source: command in a formula'],
  ['syn-env', 'Source: environment'],
  ['syn-brace', 'Source: brace'],
  ['syn-arg', 'Source: argument'],
  ['syn-number', 'Source: number'],
  ['syn-operator', 'Source: operator'],
  ['syn-heading', 'Source: heading'],
  ['syn-verbatim', 'Source: verbatim'],
  ['syn-comment', 'Source: comment'],
  ['syn-error', 'Source: error'],
  ['paper', 'Note: paper'],
  ['ink', 'Note: ink'],
  ['ink-dim', 'Note: dim ink'],
  ['rule', 'Note: rules and frames'],
  ['doc-accent', 'Note: accent'],
  ['doc-accent-2', 'Note: second accent'],
  ['doc-link', 'Note: links'],
  ['grid', 'Paper pattern'],
  ['grid-major', 'Paper pattern, every fifth line'],
  ['selection', 'Selection'],
];

const COLOR_NAMES = new Set(COLOR_TOKENS.map(([name]) => name));
const COLOR_LABELS = new Map(COLOR_TOKENS);

/* The colours that are laid over others and let them through. Every other colour is solid:
 * text on a colour that is half there has no contrast that could be worked out or promised. */
export const TRANSLUCENT = new Set(['selection', 'grid', 'grid-major']);
const SOLID = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Whether a colour of the theme may be given with an alpha (#rrggbbaa). */
export const mayBeTranslucent = (name) => TRANSLUCENT.has(name);

/** A colour as the settings keep it: #rgb, #rgba, #rrggbb or #rrggbbaa. */
export const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const themeById = (id) => THEMES.find((theme) => theme.id === id) ?? null;

/** The theme the settings ask for; `prefersDark` is what the system says, for "match the system". */
export function resolveTheme(get, prefersDark) {
  const chosen = get('appearance.theme');
  const id = chosen === AUTO ? get(prefersDark ? 'appearance.themeDark' : 'appearance.themeLight') : chosen;
  return themeById(id) ?? themeById(DEFAULT_THEME);
}

function channels(hex) {
  let digits = hex.slice(1);
  if (digits.length <= 4) digits = [...digits].map((digit) => digit + digit).join('');
  return [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16) / 255);
}

/** Relative luminance of a hex colour (WCAG 2), 0 for black to 1 for white. */
export function luminance(hex) {
  const [red, green, blue] = channels(hex).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** Contrast ratio of two hex colours (WCAG 2), from 1 to 21. */
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * A colour as CSS has it (#abc, #aabbcc, rgb(1 2 3), rgba(1, 2, 3, .5),
 * transparent) as #rrggbb or #rrggbbaa; grey for anything else.
 */
export function toHex(css) {
  const value = String(css).trim().toLowerCase();
  if (value === 'transparent') return '#00000000';
  if (HEX_COLOR.test(value)) {
    const digits = value.slice(1);
    return `#${digits.length <= 4 ? [...digits].map((digit) => digit + digit).join('') : digits}`;
  }
  const parts = /^rgba?\(([^)]+)\)$/.exec(value)?.[1].split(/[\s,/]+/).filter(Boolean);
  if (!parts || parts.length < 3 || parts.some((part) => Number.isNaN(parseFloat(part)))) return '#808080';
  const byte = (number) => Math.max(0, Math.min(255, Math.round(number))).toString(16).padStart(2, '0');
  const alpha = parts[3] === undefined ? '' : byte((parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) * 255);
  return `#${parts.slice(0, 3).map((part) => byte(parseFloat(part))).join('')}${alpha}`;
}

/** `front` laid over `back` and letting `1 - share` of it through, as the page draws a tint. */
export function mix(front, back, share) {
  const over = channels(front);
  const under = channels(back);
  return `#${over.map((value, index) => Math.round((value * share + under[index] * (1 - share)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** Black or white, whichever reads better on `hex`. */
export const inkOn = (hex) => (contrast(hex, '#111111') >= contrast(hex, '#ffffff') ? '#111111' : '#ffffff');

/** What is wrong with one colour of the table: `name` one of the theme's, `value` what replaces it ('' if nothing is). */
export function colorProblem(name, value) {
  if (!COLOR_NAMES.has(name)) return `\u201c${name}\u201d is not one of the theme\u2019s colours.`;
  if (!HEX_COLOR.test(value)) return `\u201c${value}\u201d is not a colour: write it as #1a2b3c.`;
  if (!TRANSLUCENT.has(name) && !SOLID.test(value)) return `${COLOR_LABELS.get(name)} has to be a solid colour: six digits, as in #1a2b3c.`;
  return '';
}

/** What is wrong with a table of custom colours ('' if nothing is). */
export function colorTableProblem(table) {
  for (const [name, value] of Object.entries(table)) {
    const wrong = colorProblem(name, value);
    if (wrong) return wrong;
  }
  return '';
}

/** What is wrong with an accent of one's own ('' if nothing; empty is "the theme's"). */
export const accentProblem = (value) => (value === '' || SOLID.test(value) ? '' : 'The accent has to be a solid colour: six digits, as in #1a2b3c.');

/* The Hebrew of the note in the fonts the computer has (styles/tokens.css): the list of the
 * note's Hebrew faces without the one that comes with the page, which is then never asked for. */
export const HEBREW_INSTALLED = '"Lemma Hebrew Book"';

/**
 * The custom properties the settings put on top of the theme, as
 * `{ '--name': value }`: an accent of one's own, single colours, the size and
 * the font of the interface, and the face of the note's Hebrew.
 */
export function customProperties(get) {
  const properties = {};
  const accent = get('appearance.accent');
  if (SOLID.test(accent)) {
    properties['--accent'] = accent;
    properties['--doc-accent'] = accent;
  }
  const colors = get('appearance.colors');
  for (const [name, value] of Object.entries(colors)) {
    if (colorProblem(name, value) === '') properties[`--${name}`] = value;
  }
  // What is written on an accent of one's own, from either place: black or white, whichever
  // reads on it, unless that was chosen as well. The theme's ink was chosen for the theme's accent.
  if (properties['--accent'] && !properties['--accent-ink']) properties['--accent-ink'] = inkOn(properties['--accent']);
  const size = get('appearance.uiFontSize');
  if (size !== 13) properties['--ui-size'] = `${size}px`;
  const font = get('appearance.uiFont').trim();
  if (font) properties['--font-ui'] = font;
  // On the root and not on the note alone: a heading of the note is shown in the outline as well.
  if (get('preview.hebrewFont') === 'system') properties['--font-hebrew'] = HEBREW_INSTALLED;
  return properties;
}
