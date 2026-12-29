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
