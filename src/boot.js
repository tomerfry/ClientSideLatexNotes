/* Runs before the page is first drawn: index.html loads it ahead of the
 * application, which is a module and starts later. It puts the chosen theme on
 * the root element, so that a light theme does not open with a dark flash.
 *
 * It reads what src/core/settings.js stores and repeats, in small, what
 * src/app/appearance.js does. tests/js/themes.test.js holds the two to the
 * same answers.
 */
(function () {
  try {
    var stored = JSON.parse(localStorage.getItem('lemma.settings') || '{}') || {};
    var theme = stored['appearance.theme'] || 'chalkboard';
    if (theme === 'auto') {
      theme = matchMedia('(prefers-color-scheme: dark)').matches
        ? stored['appearance.themeDark'] || 'chalkboard'
        : stored['appearance.themeLight'] || 'paper';
    }
    var root = document.documentElement;
    if (/^[a-z]{1,24}$/.test(theme)) root.dataset.theme = theme;
    // The page's own colours, where they were changed one by one: the background is what shows first.
    var colors = stored['appearance.colors'];
    if (colors && typeof colors === 'object' && !Array.isArray(colors)) {
      Object.keys(colors).forEach(function (name) {
        if (/^[a-z0-9-]{1,24}$/.test(name) && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(colors[name])) root.style.setProperty('--' + name, colors[name]);
      });
    }
  } catch (error) {
    // Storage is blocked or holds something else: the default theme.
  }
})();
