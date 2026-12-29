/* The lessons that come with Lemma: where they are, and the way through them.
 *
 * lessons/index.json names the chapters and the lessons of each. A lesson is
 * one file of LaTeX with lines that begin "%!" (python/texnotes/lessons.py
 * says what they mean: it is the engine that reads a lesson and knows when
 * it is solved). This module fetches the files and knows the order. Nothing
 * here needs the engine or a page, so the map of the lessons is there before
 * Python is, and all of it is tested as it is.
 */

const ID = /^[a-z][a-z0-9-]{0,63}$/;

/** Whether this can be the name of a lesson or a chapter. */
export const isLessonId = (id) => typeof id === 'string' && ID.test(id);

/**
 * What a lesson is called and what it is about, from the first lines of its
 * file: for the map, before the engine has read the lesson.
 */
export function headline(text) {
  const said = (word) => new RegExp(`^%![ \\t]*${word}[ \\t]+(.*?)[ \\t]*$`, 'm').exec(String(text))?.[1] ?? '';
  return { title: said('title'), about: said('about') };
}

const words = (value) => (typeof value === 'string' ? value : '');

/**
 * The course: `index` is what lessons/index.json holds, `files` the text of
 * each lesson by its id. Throws an Error that says what is wrong with an index
 * that cannot be a course.
 */
export function createCourse(index, files) {
  if (index === null || typeof index !== 'object' || !Array.isArray(index.chapters)) throw new Error('the list of lessons names no chapters');
  const texts = new Map();
  const order = [];
  const chapters = index.chapters.map((chapter) => {
    if (chapter === null || typeof chapter !== 'object' || !isLessonId(chapter.id) || !Array.isArray(chapter.lessons)) {
      throw new Error('the list of lessons has a chapter that cannot be read');
    }
    const lessons = chapter.lessons.map((id) => {
      if (!isLessonId(id)) throw new Error(`the chapter \u201c${chapter.id}\u201d names a lesson that cannot be one`);
      if (texts.has(id)) throw new Error(`the lesson \u201c${id}\u201d is listed twice`);
      const text = files instanceof Map ? files.get(id) : (files && Object.hasOwn(files, id) ? files[id] : undefined);
      if (typeof text !== 'string') throw new Error(`the lesson \u201c${id}\u201d has no file`);
      texts.set(id, text);
      order.push(id);
      const { title, about } = headline(text);
      return { id, title: title || id, about, number: order.length };
    });
    return { id: chapter.id, title: words(chapter.title) || chapter.id, about: words(chapter.about), lessons };
  });
  if (order.length === 0) throw new Error('the list of lessons is empty');
  const byId = new Map(chapters.flatMap((chapter) => chapter.lessons.map((lesson) => [lesson.id, { lesson, chapter }])));

  return {
    title: words(index.title) || 'Lessons',
    about: words(index.about),
    chapters,
    /** The ids of the lessons, in the order they come. */
    order,

    has: (id) => texts.has(id),

    /** What the map shows of a lesson: `{ id, title, about, number }`. */
    get: (id) => byId.get(id)?.lesson ?? null,

    /** `[id, text]` of every lesson: what the engine is given to read. */
    files: () => [...texts],

    /** Where a lesson is: its chapter, its place in it, and the lessons before and after it (null at the ends). */
    place(id) {
      const found = byId.get(id);
      if (!found) return null;
      const at = order.indexOf(id);
      return {
        chapter: found.chapter,
        index: found.chapter.lessons.indexOf(found.lesson),
        count: found.chapter.lessons.length,
        number: at + 1,
        total: order.length,
        previous: at > 0 ? order[at - 1] : null,
        next: at + 1 < order.length ? order[at + 1] : null,
      };
    },

    /**
     * The lesson to go on with: the first one after `last` that is not done,
     * then the first that is not done at all; null when every one is.
     */
    nextUp(isDone, last = null) {
      const from = Math.max(0, order.indexOf(last));
      return [...order.slice(from), ...order.slice(0, from)].find((id) => !isDone(id)) ?? null;
    },
  };
}

/**
 * Fetch the course from `base` (the address of the lessons folder). `cacheKey`
 * names the version of Lemma: a new version does not read the lessons of the
 * one before from the browser's cache.
 */
export async function loadCourse({ base, cacheKey = '', fetch: get = globalThis.fetch.bind(globalThis) }) {
  const read = async (name) => {
    const url = new URL(name, base);
    if (cacheKey) url.searchParams.set('v', cacheKey);
    let response;
    try {
      response = await get(url);
    } catch (error) {
      throw new Error(`The lessons could not be loaded (${error?.message || 'no answer'}). Are you online?`);
    }
    if (!response.ok) throw new Error(`The lessons could not be loaded: ${name} was not there (HTTP ${response.status}).`);
    return response.text();
  };
  let index;
  try {
    index = JSON.parse(await read('index.json'));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('The list of lessons cannot be read.');
    throw error;
  }
  const ids = (Array.isArray(index?.chapters) ? index.chapters : []).flatMap((chapter) => (Array.isArray(chapter?.lessons) ? chapter.lessons : []));
  const files = new Map(await Promise.all(ids.filter(isLessonId).map(async (id) => [id, await read(`${id}.tex`)])));
  try {
    return createCourse(index, files);
  } catch (error) {
    throw new Error(`The lessons cannot be read: ${error.message}.`);
  }
}
