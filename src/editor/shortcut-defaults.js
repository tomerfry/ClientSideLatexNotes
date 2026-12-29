/* The math shortcuts Lemma starts with (see shortcuts.js for what they do).
 *
 * In a file of its own, free of imports, because the settings schema shows
 * it as the default of `editor.mathShortcutTable`.
 *
 * The triggers are sequences that mean nothing else in a formula, which is
 * why these are not among them:
 *
 *   !=   n!=n(n-1)!          <-   x<-1          **   a**b in code-minded notes
 *   +-   a+-b is a typo      ~~   two ties      |->  |x|->0 is |x| \to 0
 */

export const MAX_TRIGGER = 8;

/** What keeps a row of the table from being a shortcut ('' if nothing does). */
export function shortcutProblem(trigger, expansion) {
  if (trigger.length < 2 || trigger.length > MAX_TRIGGER) return `What is typed has to be 2 to ${MAX_TRIGGER} characters long.`;
  if (/[\s\\{}$%]/.test(trigger)) return 'What is typed cannot have a space, a brace, a backslash, $ or % in it.';
  if (typeof expansion !== 'string' || expansion === '') return 'Say what it becomes.';
  return '';
}

export const DEFAULT_SHORTCUTS = Object.freeze({
  '->': '\\to ',
  '-->': '\\longrightarrow ',
  '<->': '\\leftrightarrow ',
  '=>': '\\implies ',
  '<=': '\\le ',
  '>=': '\\ge ',
  '==': '\\equiv ',
  '<<': '\\ll ',
  '>>': '\\gg ',
  '...': '\\dots ',
  '//': '\\frac{${1}}{${2}}',
});
