/* The map of the lessons: every chapter, every lesson in it, and how far a
 * person has come.
 *
 * Nothing is locked. A lesson says what it builds on, and the map suggests
 * the one to go on with, but any lesson opens: somebody who knows how to
 * write a fraction need not write one to get to matrices.
 *
 * A chapter is a path of stones. A solved lesson's stone is filled and the
 * path up to it is drawn; the lesson to go on with is marked. A stone that
 * was solved since the map was last looked at fills as the map comes back:
 * what has changed is what moves.
 */

import { h } from '../core/dom.js';
import { rich, richText } from '../lessons/rich.js';
import { courseView } from '../lessons/task.js';
import { icon } from './icons.js';

/**
 * `open(id)` opens a lesson and `forget()` is asked for when everything that
 * was done is to be forgotten. Returns `{ element, render(), solved(id),
 * focus() }`: `solved` says which lesson has just been solved, for the next
 * time the map is drawn.
 */
export function createLessonMap({ course, progress, open, forget, renderMath = () => null }) {
  const element = h('div', { class: 'lesson-map', tabIndex: -1 });
  let fresh = new Set();          // solved since the map was last drawn

  const stateOf = (lesson, next) => {
    const done = progress.get(lesson.id);
    if (done) return { state: 'done', says: done.starred ? 'Solved, and what it offers beyond that too' : done.helped ? 'Solved, after a look at the answer' : 'Solved' };
    return lesson.id === next ? { state: 'next', says: 'The one to go on with' } : { state: 'open', says: 'Not solved yet' };
  };

  const render = () => {
    const view = courseView(course, progress);
    const drawn = fresh;
    fresh = new Set();

    const upNext = view.next ? course.get(view.next) : null;
    const go = upNext
      ? h('button', { class: 'btn primary map-go', type: 'button', onClick: () => open(upNext.id) }, icon('play'), `${view.done === 0 ? 'Begin' : 'Go on'}: ${richText(upNext.title)}`)
      : h('p', { class: 'map-all' }, icon('check'), 'Every lesson is solved. Any of them opens again.');
    const head = h(
      'header',
      { class: 'map-head' },
      h('h1', { class: 'map-title' }, course.title),
      course.about ? h('p', { class: 'map-about' }, course.about) : null,
      h(
        'div',
        { class: 'map-progress' },
        h('div', { class: 'map-meter', role: 'img', 'aria-label': `${view.done} of ${view.total} lessons solved` }, h('span', { style: { '--part': view.total ? view.done / view.total : 0 } })),
        h('span', { class: 'map-count', 'aria-hidden': 'true' }, `${view.done} of ${view.total}`),
      ),
      h(
        'div',
        { class: 'map-actions' },
        go,
        view.done > 0 ? h('button', { class: 'btn ghost map-forget', type: 'button', onClick: forget }, icon('reset'), 'Forget what I did') : null,
      ),
    );

    const chapters = course.chapters.map((chapter, at) => {
      const id = `map-chapter-${chapter.id}`;
      const steps = chapter.lessons.map((lesson) => {
        const { state, says } = stateOf(lesson, view.next);
        const done = progress.get(lesson.id);
        const stone = h('span', { class: 'map-stone', 'aria-hidden': 'true' }, state === 'done' ? icon('check') : String(lesson.number));
        const button = h(
          'button',
          { class: 'map-lesson', type: 'button', dataset: { lesson: lesson.id }, onClick: () => open(lesson.id) },
          stone,
          h(
            'span',
            { class: 'map-words' },
            h('span', { class: 'map-name' }, rich(lesson.title, renderMath)),
            lesson.about ? h('span', { class: 'map-what' }, rich(lesson.about, renderMath)) : null,
          ),
          done?.starred ? h('span', { class: 'map-star', title: says, 'aria-hidden': 'true' }, icon('star')) : null,
          h('span', { class: 'spoken' }, `. ${says}.`),
        );
        return h('li', { class: 'map-step', dataset: { state, ...(drawn.has(lesson.id) ? { fresh: '' } : {}) } }, button);
      });
      const solved = view.chapters[at];
      return h(
        'section',
        { class: 'map-chapter', 'aria-labelledby': id, dataset: solved === chapter.lessons.length ? { done: '' } : {} },
        h(
          'header',
          { class: 'map-chapter-head' },
          h('span', { class: 'map-chapter-number', 'aria-hidden': 'true' }, String(at + 1)),
          h('h2', { class: 'map-chapter-title', id }, chapter.title),
          h('span', { class: 'map-chapter-count' }, `${solved} of ${chapter.lessons.length}`),
          chapter.about ? h('p', { class: 'map-chapter-about' }, chapter.about) : null,
        ),
        h('ol', { class: 'map-path' }, steps),
      );
    });

    // Drawn again while somebody was in it (another tab solved a lesson): the focus stays where
    // it was, on the lesson or on the button it was on. A button that is no longer there (nothing
    // is left to forget) leaves it on the one to go on with.
    const held = element.contains(document.activeElement) ? document.activeElement : null;
    const again = held && (held.dataset.lesson
      ? `.map-lesson[data-lesson="${held.dataset.lesson}"]`
      : ['.map-go', '.map-forget'].find((button) => held.matches(button)));
    element.replaceChildren(head, h('div', { class: 'map-chapters' }, chapters));
    if (held) ((again && element.querySelector(again)) ?? element.querySelector('.map-go') ?? element).focus({ preventScroll: true });
  };

  // The arrows go from lesson to lesson, through the chapters, as Tab does a step at a time.
  element.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step && event.key !== 'Home' && event.key !== 'End') return;
    const all = [...element.querySelectorAll('.map-lesson')];
    const at = all.indexOf(document.activeElement);
    if (at < 0 && !step) return;
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1 : at < 0 ? 0 : at + step;
    if (to < 0 || to >= all.length) return;
    event.preventDefault();
    all[to].focus();
  });

  return {
    element,
    render,

    /** This lesson has just been solved: its stone fills the next time the map is drawn. */
    solved(id) {
      fresh.add(id);
    },

    /** Put the focus on the lesson to go on with (or on `id`), and bring it into sight. */
    focus(id = null) {
      const target = (id && element.querySelector(`.map-lesson[data-lesson="${id}"]`))
        ?? element.querySelector('.map-step[data-state="next"] .map-lesson')
        ?? element.querySelector('.map-go')
        ?? element;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    },
  };
}
