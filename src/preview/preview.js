/* The live preview: the engine's HTML blocks, typeset and kept in sync with
 * the editor.
 *
 * The note is rendered inside a shadow root. Its stylesheet and ids are then
 * private to it: `\label{app}` cannot collide with the application's own
 * markup, and no application rule restyles a `.list` or a `.caption` in a note.
 *
 * On every compilation only the blocks that changed are rebuilt (plan.js),
 * and formulas are typeset in short slices so that a long note never blocks
 * typing: the blocks nearest to the cursor go first.
 *
 * A text that is shown and not written (`aside`: the lesson beside the place
 * where its exercise is written) is the same page with no editor behind it:
 * nothing in it is the block being written, and a click leads nowhere.
 */

import { h } from '../core/dom.js';
import { noteFonts } from './fonts.js';
import { breakable, keepTogether } from './glue.js';
import { MathRenderer } from './math.js';
import { blockIndexAt, formulaRange, locateWord, planUpdate, wordAt } from './plan.js';

const FIRST_SLICE_MS = 36;   // typesetting done at once when a result arrives
const SLICE_MS = 10;         // ...and per pass afterwards
const DRAG_TOLERANCE = 4;    // px the pointer may move and still count as a click

const STYLESHEETS = [
  new URL('../../vendor/katex/katex.css', import.meta.url),
  new URL('../../styles/document.css', import.meta.url),
];

const STYLE_VARIABLES = {
  'preview.fontSize': ['--doc-font-size', (value) => `${value}px`],
  'preview.lineHeight': ['--doc-line-height', (value) => String(value)],
  'preview.width': ['--doc-width', (value) => `${value}rem`],
  'preview.fontFamily': ['--doc-font', noteFonts],   // with the note's Hebrew face in it
};
const STYLE_CLASSES = { 'preview.justify': 'justify', 'preview.indent': 'indent' };

function stylesheet(url) {
  const link = h('link', { rel: 'stylesheet', href: url.href });
  const loaded = new Promise((resolve) => {
    link.addEventListener('load', resolve, { once: true });
    link.addEventListener('error', resolve, { once: true });
  });
  return { link, loaded };
}

/** The text position under a point, inside a shadow root where the browser can tell. */
function caretAt(root, x, y) {
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y, { shadowRoots: [root] });
    if (position) return { node: position.offsetNode, offset: position.offset };
  }
  if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

function textOffsetWithin(element, node, offset) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let total = 0;
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (current === node) return total + offset;
    total += current.data.length;
  }
  return total;
}

/* The blocks that hold lines of text, as the engine writes them: a paragraph, a heading, a caption,
   the lines of the title, the contents and their lines, a footnote. And the label of an item,
   which is a line of its own beside them. */
const LABEL = '.list > li > .item-label';
const TEXT_BLOCKS = `p, .p, .sec, .caption, .doc-title, .doc-author, .doc-date, .env-title, .toc-title, .toc li, .footnotes .item-body, ${LABEL}`;

/* The blocks of text in a block of the note, itself among them: in the order of the page. */
const textBlocks = (element) => [...(element.matches(TEXT_BLOCKS) ? [element] : []), ...element.querySelectorAll(TEXT_BLOCKS)];

export class Preview {
  #settings;
  #onJump;
  #onDiagnostics;
  #aside;
  #math = new MathRenderer();
  #dir = 'ltr';

  #scroller;
  #root;
  #page;
  #doc;
  #marker;
  #empty;
  #notice;

  #entries = [];        // one per block: { key, element, block, formulas, typeset }
  #blocks = [];         // the blocks of the result on screen (same order as #entries)
  #byElement = new WeakMap();
  #source = '';
  #braces = [];         // where the engine found a '{' left open in a formula
  #epoch = 0;           // bumped to rebuild every block (a setting changed how blocks look)
  #queue = [];          // entries whose formulas are not typeset yet
  #timer = 0;
  #cursor = 0;
  #active = null;
  #resize;
  #fitting = 0;         // the frame in which the blocks are measured again
  #refit = () => this.#fitSoon();
  #scrolled = new WeakMap();   // how far a block is to be scrolled sideways once it is as wide as the one it stands for
  #pointerDown = null;
  #lastResult = null;
  #stops = [];

  /** Resolves when the note's stylesheets are in. */
  ready;

  /**
   * `label` names the pane for those who do not see it, and `empty` is what a page with nothing
   * on it says: a line in bold, and a line under it. `aside`: nobody is writing this text.
   */
  constructor({
    parent, settings, onJump = () => {}, onDiagnostics = () => {},
    aside = false, label = 'Typeset note', empty = ['An empty page', 'Type some LaTeX in the editor and it appears here.'],
  }) {
    this.#settings = settings;
    this.#onJump = onJump;
    this.#onDiagnostics = onDiagnostics;
    this.#aside = aside;

    const host = h('div', { class: 'preview-host' });
    this.#root = host.attachShadow({ mode: 'open' });
    const sheets = STYLESHEETS.map(stylesheet);
    this.#marker = h('div', { class: 'marker', 'aria-hidden': 'true' });
    this.#doc = h('article', { class: 'doc', 'aria-label': 'Rendered note' });
    this.#empty = h('div', { class: 'empty', hidden: true, dir: 'ltr', lang: 'en' }, h('b', empty[0]), empty[1]);
    this.#page = h('div', { class: aside ? 'page aside' : 'page', style: { visibility: 'hidden' } }, this.#marker, this.#doc, this.#empty);
    this.#root.append(...sheets.map((sheet) => sheet.link), this.#page);
    this.ready = Promise.all(sheets.map((sheet) => sheet.loaded)).then(() => {
      this.#page.style.visibility = '';
      this.#placeMarker();
      this.#fitSoon();
    });

    this.#notice = h('div', { class: 'preview-notice', hidden: true, role: 'status' });
    // In the tab order: without a mouse, the keyboard is the only way to scroll it.
    this.#scroller = h('div', { class: 'preview-scroll', tabIndex: 0, role: 'region', 'aria-label': label }, host);
    parent.replaceChildren(this.#scroller, this.#notice);

    this.#doc.addEventListener('pointerdown', (event) => {
      this.#pointerDown = { x: event.clientX, y: event.clientY };
    });
    this.#doc.addEventListener('click', (event) => this.#clicked(event));
    this.#doc.addEventListener('dblclick', (event) => this.#clicked(event));
    // A block that is scrolled sideways (.wide) is not moved up or down, as a selection dragged past its edge would.
    this.#doc.addEventListener('scroll', (event) => {
      const block = event.target;
      if (block instanceof Element && block.scrollTop !== 0 && block.classList.contains('wide')) block.scrollTop = 0;
    }, { capture: true, passive: true });

    // The note is as wide as its pane and as tall as its lines: whatever changes how its lines are broken comes by here.
    this.#resize = new ResizeObserver(() => {
      this.#placeMarker();
      this.#fitSoon();
    });
    this.#resize.observe(this.#doc);
    document.fonts?.addEventListener('loadingdone', this.#refit);   // a formula is as wide as its letters
    // The observer above speaks after the frame has been measured, and what is asked for then is
    // done in the next one: a block that had just become too wide was shown for one frame with its
    // end out of reach. These two speak before the frame: the window, and the panes beside this one.
    window.addEventListener('resize', this.#refit);
    this.#stops.push(settings.watch('layout.', this.#refit, { immediate: false }));

    this.#math.setOptions(this.#mathOptions());
    this.#stops.push(settings.watch('preview.', (value, key) => this.#settingChanged(key), { immediate: false }));
    this.#stops.push(settings.watch('appearance.motion', (value) => this.#page.classList.toggle('still', value === 'reduced'), { immediate: true }));
    for (const key of Object.keys(STYLE_VARIABLES)) this.#applyVariable(key);
    for (const key of Object.keys(STYLE_CLASSES)) this.#doc.classList.toggle(STYLE_CLASSES[key], settings.get(key));
  }

  /* ── settings ─────────────────────────────────────────────── */

  /* An equation's number stands at the end of the line: on the right, and on the left in a
     note written from the right. The setting moves it to where the line begins. */
  #mathOptions() {
    const atStart = this.#settings.get('preview.equationNumbers') === 'left';
    return { output: this.#settings.get('preview.mathOutput'), leqno: atStart !== (this.#dir === 'rtl') };
  }

  /* The direction the note is written in and its language, as the engine found them. */
  #face(result) {
    const dir = result.dir === 'rtl' ? 'rtl' : 'ltr';
    if (this.#page.dir !== dir) this.#page.dir = dir;
    const language = typeof result.language === 'string' && /^[a-z]{2,3}$/.test(result.language) ? result.language : 'en';
    if (this.#doc.lang !== language) this.#doc.lang = language;
    if (dir === this.#dir) return;
    this.#dir = dir;
    this.#math.setOptions(this.#mathOptions());
  }

  #applyVariable(key) {
    const [name, format] = STYLE_VARIABLES[key];
    const value = format(this.#settings.get(key));
    if (value) this.#page.style.setProperty(name, value);
    else this.#page.style.removeProperty(name);
  }

  #settingChanged(key) {
    this.#fitSoon();
    if (key in STYLE_VARIABLES) this.#applyVariable(key);
    else if (key in STYLE_CLASSES) this.#doc.classList.toggle(STYLE_CLASSES[key], this.#settings.get(key));
    else if (key === 'preview.mathOutput' || key === 'preview.equationNumbers') {
      if (this.#math.setOptions(this.#mathOptions())) this.#rerender();
    } else if (key === 'preview.remoteImages') {
      this.#epoch += 1;
      this.#rerender();
    } else if (key === 'preview.markActiveBlock') {
      this.#placeMarker();
    }
  }

  #rerender() {
    if (this.#lastResult) this.update(this.#lastResult, this.#source, this.#cursor);
  }

  /* ── rendering ────────────────────────────────────────────── */

  /**
   * Show a compilation result. `source` is the text it was compiled from and
   * `cursor` the editor's cursor as a position in that text.
   */
  update(result, source, cursor = this.#cursor) {
    this.#page.classList.remove('stale');
    this.#lastResult = result;
    this.#source = source;
    this.#face(result);
    this.#math.setDefinitions(result.mathDefs);
    const generation = this.#math.generation;
    const keys = result.blocks.map((block) => {
      const math = block.html.includes('class="tex') ? generation : '';
      return `${this.#epoch}|${math}|${block.kind}|${block.html}`;
    });

    const old = this.#entries;
    const reuse = planUpdate(old.map((entry) => entry.key), keys);
    const kept = new Set();
    const next = result.blocks.map((block, index) => {
      if (reuse[index] < 0) return this.#build(block, keys[index]);
      kept.add(reuse[index]);
      const entry = old[reuse[index]];
      entry.block = block;
      return entry;
    });
    // Where as many blocks are built again as are taken out, each stands for one of those, in order.
    const out = old.filter((entry, index) => !kept.has(index));
    const built = next.filter((entry, index) => reuse[index] < 0);
    if (out.length === built.length) out.forEach((entry, index) => this.#keepScroll(entry.element, built[index].element));
    for (const entry of out) entry.element.remove();
    let slot = this.#doc.firstElementChild;
    for (const entry of next) {
      if (entry.element === slot) slot = slot.nextElementSibling;
      else this.#doc.insertBefore(entry.element, slot);
    }
    this.#entries = next;
    this.#blocks = result.blocks;
    this.#braces = result.diagnostics.filter((d) => d.code === 'math-brace').map((d) => d.from);
    this.#empty.hidden = next.length > 0;
    if (this.#active && !this.#active.element.isConnected) {
      this.#resize.unobserve(this.#active.element);
      this.#active = null;
    }

    // Formulas are typeset nearest to the cursor first (the queue is taken from its end).
    const centre = Math.max(0, blockIndexAt(this.#blocks, cursor));
    this.#queue = next
      .map((entry, index) => ({ entry, distance: Math.abs(index - centre) }))
      .filter(({ entry }) => !entry.typeset)
      .sort((a, b) => b.distance - a.distance)
      .map(({ entry }) => entry);
    clearTimeout(this.#timer);
    this.#typeset(FIRST_SLICE_MS);
    this.setCursor(cursor);
    this.#fitSoon();
  }

  #build(block, key) {
    const template = document.createElement('template');
    template.innerHTML = block.html;
    const { content } = template;
    const element = content.childNodes.length === 1 && content.firstElementChild
      ? content.firstElementChild
      : h('div', { class: 'group' }, content);
    const formulas = [];
    const nodes = element.matches('.tex') ? [element] : element.querySelectorAll('.tex');
    for (const node of nodes) {
      formulas.push({
        node, tex: node.textContent, display: node.classList.contains('tex-display'),
        // No offset: a copy, such as a heading quoted in the table of contents.
        offset: 'o' in node.dataset ? Number(node.dataset.o) || 0 : null, error: null, unknown: [],
      });
    }
    // "$x$." is one word: no line ends between a formula and what is written against it.
    keepTogether(element);
    if (!this.#settings.get('preview.remoteImages')) {
      for (const image of element.querySelectorAll('img.graphic')) {
        image.replaceWith(h('span', { class: 'graphic-blocked', title: image.getAttribute('src') }, 'image not loaded: web images are turned off'));
      }
    }
    const entry = { key, element, block, formulas, typeset: formulas.length === 0 };
    this.#byElement.set(element, entry);
    return entry;
  }

  /* Typeset queued formulas for `budget` ms, then continue in a later task. */
  #typeset(budget) {
    const queue = this.#queue;
    const deadline = performance.now() + budget;
    while (queue.length > 0) {
      const entry = queue.pop();
      for (const formula of entry.formulas) this.#typesetFormula(formula);
      entry.typeset = true;
      if (performance.now() > deadline) break;
    }
    if (queue.length > 0) {
      this.#timer = setTimeout(() => this.#typeset(SLICE_MS), 0);
    } else {
      this.#onDiagnostics(this.#diagnostics());
    }
    this.#fitSoon();
  }

  #typesetFormula(formula, math = this.#math) {
    const { node, tex, display } = formula;
    const { html, error, unknown } = math.render(tex, display);
    formula.error = error;
    formula.unknown = unknown;
    node.classList.add('tex-done');
    if (!error) {
      node.innerHTML = html;
      if (!display) breakable(node);
      return;
    }
    node.classList.add('tex-failed');
    node.title = error.message;
    if (display) node.replaceChildren(tex, h('span', { class: 'tex-failed-message' }, error.message));
  }

  /**
   * Put a result into an element of the page, typeset at once: for a piece of the text that is
   * compiled by itself (an example of a lesson, while it is being changed). Its formulas know
   * what that piece defines, and nothing of the text around it.
   */
  fill(container, result) {
    const math = new MathRenderer();
    math.setOptions(this.#mathOptions());
    math.setDefinitions(result.mathDefs);
    container.replaceChildren(...result.blocks.map((block) => {
      const { element, formulas } = this.#build(block, '');
      for (const formula of formulas) this.#typesetFormula(formula, math);
      return element;
    }));
    this.#fitSoon();
  }

  /* Problems KaTeX found, as editor diagnostics positioned in the compiled source. */
  #diagnostics() {
    const list = [];
    for (const { definition, message } of this.#math.definitionErrors) {
      const name = /^\\def(\\[a-zA-Z@]+)/.exec(definition)?.[1] || 'a macro';
      list.push({ severity: 'warning', code: 'math-macro', message: `${name} cannot be used in formulas: ${message}`, from: 0, to: 0 });
    }
    for (const entry of this.#entries) {
      for (const formula of entry.formulas) {
        if (formula.offset === null) continue;   // the original reports what is wrong with it
        if (!formula.error && formula.unknown.length === 0) continue;
        const range = formulaRange(this.#source, entry.block.from + formula.offset, formula.tex);
        const locate = (position, length) => {
          if (range.content < 0 || position < 0) return { from: range.from, to: range.to };
          const from = Math.min(range.content + position, range.to - 1);
          return { from, to: Math.min(range.to, from + Math.max(1, length)) };
        };
        for (const { name, position, length } of formula.unknown) {
          list.push({
            severity: 'warning', code: 'math-undefined', message: `undefined command ${name}`,
            hint: 'Check the spelling, or define it with \\newcommand.', ...locate(position, length),
          });
        }
        // A brace left open is already reported by the engine, at the brace.
        if (formula.error && !this.#braces.some((at) => at >= range.from && at < range.to)) {
          list.push({ severity: 'error', code: 'math-syntax', message: formula.error.message, ...locate(formula.error.position, formula.error.length) });
        }
      }
    }
    return list;
  }

  /* ── what is too wide for its line ────────────────────────── */

  /*
   * A formula or a box that cannot be broken sticks out where its line ends, and the pane
   * scrolls to it. A line written from the right ends on the left, where the pane begins, and
   * nothing scrolls to before the beginning. So a block of such lines that holds something too
   * wide for it is scrolled by itself (.wide, in document.css), and only such a block is: one
   * that scrolls cuts off whatever hangs out of it.
   *
   * A block inside a marked one keeps its own overflow to itself, and the one around it is
   * then in order again: hence the passes.
   */
  #fit() {
    this.#fitting = 0;
    for (let pass = 0; pass < 3; pass += 1) {
      const turned = [];
      for (const block of this.#doc.querySelectorAll(TEXT_BLOCKS)) {
        // A label has the text of its item beside it, whichever way it is written: it never sticks out.
        const wide = block.scrollWidth > block.clientWidth + 1 && (getComputedStyle(block).direction === 'rtl' || block.matches(LABEL));
        if (wide !== block.classList.contains('wide')) turned.push(block);
      }
      if (turned.length === 0) return;
      for (const block of turned) {
        block.classList.toggle('wide');
        // Built again while it was scrolled to its far end: it is there again.
        const left = this.#scrolled.get(block);
        if (left !== undefined && block.classList.contains('wide')) block.scrollLeft = left;
        this.#scrolled.delete(block);
      }
    }
  }

  /*
   * A block that is typed in is built again with every result. If it was scrolled sideways (to
   * the far end of a formula, say), the one that takes its place is scrolled as far, once it
   * turns out to be too wide as well: the reader is not thrown back to its beginning at every pause.
   */
  #keepScroll(old, fresh) {
    if (!old.classList.contains('wide') && !old.querySelector('.wide')) return;
    const [were, are] = [textBlocks(old), textBlocks(fresh)];
    if (were.length !== are.length) return;   // not the same blocks any more
    were.forEach((block, index) => {
      if (block.classList.contains('wide') && block.scrollLeft !== 0) this.#scrolled.set(are[index], block.scrollLeft);
    });
  }

  /* After anything that may have changed how wide things are: once, before the next picture. */
  #fitSoon() {
    this.#fitting ||= requestAnimationFrame(() => this.#fit());
  }

  /* ── cursor and scrolling ─────────────────────────────────── */

  /** Tell the preview where the cursor is (a position in the compiled source). */
  setCursor(pos, { follow = this.#settings.get('preview.followCursor') } = {}) {
    this.#cursor = pos;
    if (this.#aside) return;
    const index = blockIndexAt(this.#blocks, pos);
    const entry = index < 0 ? null : this.#entries[index];
    if (entry !== this.#active) {
      this.#active?.element.classList.remove('editing');
      if (this.#active) this.#resize.unobserve(this.#active.element);
      this.#active = entry;
      if (entry) {
        entry.element.classList.add('editing');
        this.#resize.observe(entry.element);
      }
    }
    this.#placeMarker();
    if (follow && entry) this.#follow(entry, pos);
  }

  #placeMarker() {
    const entry = this.#active;
    const on = Boolean(entry) && this.#settings.get('preview.markActiveBlock') && entry.element.isConnected;
    this.#marker.classList.toggle('on', on);
    if (!on) return;
    const page = this.#page.getBoundingClientRect();
    const rect = entry.element.getBoundingClientRect();
    this.#marker.style.transform = `translateY(${rect.top - page.top}px)`;
    this.#marker.style.height = `${rect.height}px`;
  }

  #follow(entry, pos) {
    const view = this.#scroller.getBoundingClientRect();
    const rect = entry.element.getBoundingClientRect();
    if (view.height === 0) return;
    const span = Math.max(1, entry.block.to - entry.block.from);
    const ratio = Math.max(0, Math.min(1, (pos - entry.block.from) / span));
    const y = rect.top - view.top + rect.height * ratio;
    const margin = Math.min(110, view.height * 0.2);
    const wholeVisible = rect.top >= view.top + 8 && rect.bottom <= view.bottom - 8;
    if (wholeVisible || (y >= margin && y <= view.height - margin)) return;
    this.#scrollBy(y - view.height * 0.35);
  }

  #scrollBy(distance) {
    const reduced = this.#settings.get('appearance.motion') === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const far = Math.abs(distance) > this.#scroller.clientHeight * 2;
    this.#scroller.scrollTo({ top: this.#scroller.scrollTop + distance, behavior: reduced || far ? 'auto' : 'smooth' });
  }

  /** Scroll to a labelled element of the note and flash it. */
  scrollToId(id) {
    const target = this.#root.getElementById(id);
    if (!target) return false;
    const view = this.#scroller.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    this.#scrollBy(rect.top - view.top - Math.min(view.height * 0.3, 160));
    target.classList.remove('flash');
    void target.offsetWidth;          // restart the animation
    target.classList.add('flash');
    return true;
  }

  /** Scroll to the block that holds a source position. */
  scrollToPos(pos) {
    const index = blockIndexAt(this.#blocks, pos);
    if (index >= 0) this.#follow(this.#entries[index], pos);
  }

  /* ── clicks: links inside the note, and jumping to the source ─ */

  #clicked(event) {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    if (!target) return;
    const link = target.closest('a[href]');
    if (link) {
      const href = link.getAttribute('href');
      if (href.startsWith('#')) {
        event.preventDefault();
        if (event.type === 'click') this.scrollToId(href.slice(1));
      }
      return;
    }
    if (this.#aside) return;
    const down = this.#pointerDown;
    const dragged = down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > DRAG_TOLERANCE;
    const mode = this.#settings.get('preview.jump');
    const modifier = event.ctrlKey || event.metaKey;
    const wanted = event.type === 'dblclick'
      ? mode === 'double' && !modifier
      : !dragged && (modifier || mode === 'single');
    if (!wanted) return;
    const pos = this.#sourcePosition(target, event);
    if (pos !== null) this.#onJump(pos);
  }

  #sourcePosition(target, event) {
    let element = target;
    while (element && element.parentNode !== this.#doc) element = element.parentElement;
    const entry = element && this.#byElement.get(element);
    if (!entry) return null;
    const { from, to } = entry.block;
    const marked = target.closest('[data-o]');
    if (marked && element.contains(marked)) return from + Number(marked.dataset.o);
    const caret = caretAt(this.#root, event.clientX, event.clientY);
    if (caret && caret.node.nodeType === Node.TEXT_NODE && element.contains(caret.node)) {
      const word = wordAt(caret.node.data, caret.offset);
      const ratio = textOffsetWithin(element, caret.node, caret.offset) / Math.max(1, element.textContent.length);
      const found = locateWord(this.#source, from, to, word, ratio);
      if (found >= 0) return found;
      if (to > from) return Math.round(from + ratio * (to - from));
    }
    return from;
  }

  /* ── notices over the preview (engine starting, engine failed) ─ */

  /**
   * A formula typeset with the note's own macros, as HTML: for the editor's
   * suggestions and hover help. null where it cannot be typeset as it stands.
   */
  renderMath(tex, display = false) {
    const result = this.#math.render(tex, display);
    return result.error || result.unknown.length > 0 ? null : result.html;
  }

  /** Show a message over the preview; pass null to remove it. */
  setNotice(notice) {
    if (!notice) {
      this.#notice.hidden = true;
      this.#notice.replaceChildren();
      return;
    }
    const { title, text, busy = false, tone = 'info', action = null } = notice;
    this.#notice.dataset.tone = tone;
    const parts = [
      busy && h('div', { class: 'notice-spinner', 'aria-hidden': 'true' }, h('span', '\u222b'), h('span', '\u2211'), h('span', '\u220f')),
      h('div', { class: 'notice-title' }, title),
      text && h('div', { class: 'notice-text' }, text),
      action && h('button', { class: 'btn primary', type: 'button', onClick: action.run }, action.label),
    ];
    this.#notice.replaceChildren(...parts.filter(Boolean));
    this.#notice.hidden = false;
  }

  /* ── for the application and the tests ───────────────────── */

  get root() {
    return this.#root;
  }

  get scroller() {
    return this.#scroller;
  }

  /** True while formulas are still being typeset in the background. */
  get busy() {
    return this.#queue.length > 0;
  }

  /** Typeset every formula now, however long it takes: the note is about to be printed. */
  typesetAll() {
    clearTimeout(this.#timer);
    if (this.#queue.length > 0) this.#typeset(Infinity);
  }

  /**
   * What is shown is another note than the one being compiled: show that it
   * is on its way out. The next update() shows the new one in full.
   */
  setStale(stale = true) {
    this.#page.classList.toggle('stale', stale);
  }

  destroy() {
    clearTimeout(this.#timer);
    cancelAnimationFrame(this.#fitting);
    document.fonts?.removeEventListener('loadingdone', this.#refit);
    window.removeEventListener('resize', this.#refit);
    this.#resize.disconnect();
    this.#stops.forEach((stop) => stop());
  }
}
