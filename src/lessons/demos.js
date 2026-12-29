/* The examples of a lesson, to be tried.
 *
 * The engine shows a `demo` environment as what was typed, in a <pre>, and
 * beside it what that gives. Here the <pre> becomes a field: change the LaTeX
 * and the result beside it follows, a moment after the typing stops. An
 * example is the place to find out what happens if: nothing that is typed in
 * one is kept, or counted, or wrong.
 *
 * The page that shows the lesson rebuilds a block when something about how
 * blocks look has changed. An example that was being tried keeps what was
 * typed in it across that, by its place among the examples.
 */

import { h } from '../core/dom.js';
import { debounce } from '../core/util.js';

/**
 * Make the examples under `root` live. `compile(text, place)` answers with a
 * compiled result (null if a later text overtook it, or the engine could not
 * be asked); `fill(container, result)` puts one into the page. Returns
 * `{ attach(), forget(), destroy() }`: attach is called by itself when the
 * blocks under `root` change, and `forget` drops what was typed, for another
 * lesson.
 */
export function liveDemos({ root, compile, fill, delay = 160 }) {
  let kept = [];          // by place: { original, text }
  const fields = new Map();   // each field that is in the page, with the width it was last fitted to

  const fit = (field) => {
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  };
  // A field is as tall as its lines, and how they break goes by its width: a pane that is
  // resized, or shown for the first time, fits it again. Not in the observer's own turn: a
  // field made taller there is a size that changed while sizes were being told, which the
  // browser reports as an error of the page.
  const widths = new ResizeObserver((entries) => {
    const changed = [];
    for (const { target } of entries) {
      if (!fields.has(target) || fields.get(target) === target.clientWidth) continue;
      fields.set(target, target.clientWidth);
      changed.push(target);
    }
    if (changed.length > 0) {
      requestAnimationFrame(() => {
        for (const field of changed) if (field.isConnected) fit(field);
      });
    }
  });

  const decorate = (demo, place) => {
    const source = demo.querySelector(':scope > .demo-source');
    const result = demo.querySelector(':scope > .demo-result');
    if (!source || !result || demo.dataset.live !== undefined) return;
    demo.dataset.live = '';
    const original = source.textContent;
    if (kept[place]?.original !== original) kept[place] = { original, text: original };
    const state = kept[place];

    const field = h('textarea', {
      class: 'demo-edit', dir: 'ltr', rows: 1, spellcheck: false, autocapitalize: 'off', autocomplete: 'off',
      'aria-label': 'LaTeX to try: change it, and what it gives beside it follows',
    });
    field.value = state.text;
    const again = h('button', {
      class: 'demo-reset', type: 'button', title: 'As it was', 'aria-label': 'Put the example back as it was', hidden: state.text === original,
    }, '\u21ba');
    const problem = h('p', { class: 'demo-problem', role: 'status', hidden: true });
    const show = async () => {
      const text = field.value;
      const answer = await compile(text, place);
      // A result for what is no longer written, or for an example that is no longer there, is not shown.
      if (!answer || field.value !== text || !demo.isConnected) return;
      fill(result, answer);
      const worst = (answer.diagnostics ?? []).find((entry) => entry.severity === 'error');
      problem.textContent = worst ? worst.message : '';
      problem.hidden = !worst;
    };
    const soon = debounce(show, delay);
    const changed = () => {
      state.text = field.value;
      again.hidden = field.value === original;
      demo.toggleAttribute('data-changed', field.value !== original);
      fit(field);
    };
    field.addEventListener('input', () => {
      changed();
      soon();
    });
    again.addEventListener('click', () => {
      field.value = original;
      changed();
      soon.cancel();
      show();
      field.focus();
    });
    // The <pre> stays in the page, unseen: the field has taken its place.
    source.hidden = true;
    source.after(h('div', { class: 'demo-try' }, field, again, problem));
    changed();
    fields.set(field, -1);
    widths.observe(field);               // which fits it once it has a width
    if (state.text !== original) show();
  };

  const attach = () => {
    for (const field of fields.keys()) {
      if (field.isConnected) continue;
      widths.unobserve(field);
      fields.delete(field);
    }
    [...root.querySelectorAll('.env-demo')].forEach(decorate);
  };
  const observer = new MutationObserver(attach);
  observer.observe(root, { childList: true });
  attach();

  return {
    attach,
    forget() {
      kept = [];
    },
    destroy() {
      observer.disconnect();
      widths.disconnect();
      fields.clear();
    },
  };
}
