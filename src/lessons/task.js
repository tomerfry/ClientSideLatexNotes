/* What a lesson asks, and how far a person is with it: the part of the lesson
 * room that needs no page.
 *
 * The engine reads a lesson (`read_lessons`) and says of a text which of the
 * lesson's goals it meets (`compile_lesson`). Here that becomes what the room
 * shows: each goal with its tick, the hints given so far, how many are left,
 * and whether the lesson is solved. All of it is a function of three things:
 * the lesson, the engine's last answer, and how many hints were asked for.
 */

const OPTION_PREFIX = 'document.';

/**
 * The engine's options for a lesson: every `document.*` setting as it comes
 * with Lemma, whatever a person has set for their own notes. A goal then
 * means the same for everybody: nobody's shared preamble defines the command
 * a lesson asks to define, and "write this in Hebrew" is not met by a setting.
 */
export function lessonOptions(schema) {
  const options = {};
  for (const entry of schema) {
    if (entry.key.startsWith(OPTION_PREFIX)) options[entry.key.slice(OPTION_PREFIX.length)] = entry.default;
  }
  return options;
}

const goalsOf = (lesson) => (Array.isArray(lesson?.goals) ? lesson.goals : []);
const hintsOf = (goal) => (Array.isArray(goal?.hints) ? goal.hints : []);

/**
 * The goals of a lesson as the room shows them. `check` is what the engine
 * said of the text (null before it has said anything), `shown[i]` how many
 * hints of goal i were asked for. Returns
 *
 *   goals    one `{ index, say, bonus, met, times, hints, more }` per goal:
 *            `times` is "2 of 3" where a thing is wanted more than once and
 *            not all are there yet (else ''), `hints` the ones shown, `more`
 *            how many are left
 *   asked    how many goals the lesson asks for, and `met` how many of them hold
 *   extra    how many it offers beyond that, and `extraMet` how many of those hold
 *   done     every goal that is asked for holds
 *   starred  and so does everything beyond, where there is something beyond
 *   checked  the engine has said something
 *   failed   the engine could not check this text at all
 */
export function taskView(lesson, check = null, shown = []) {
  const results = Array.isArray(check?.goals) ? check.goals : [];
  const goals = goalsOf(lesson).map((goal, index) => {
    const result = results[index];
    const met = result?.met === true;
    const hints = hintsOf(goal);
    const given = Math.max(0, Math.min(hints.length, Math.trunc(shown[index] ?? 0) || 0));
    const wanted = Number.isInteger(goal.count) && goal.count > 1 && !goal.absent ? goal.count : 0;
    const found = Number.isInteger(result?.found) ? result.found : 0;
    return {
      index,
      say: typeof goal.say === 'string' ? goal.say : '',
      bonus: goal.bonus === true,
      met,
      times: wanted && !met && found > 0 ? `${Math.min(found, wanted)} of ${wanted}` : '',
      hints: hints.slice(0, given),
      more: hints.length - given,
    };
  });
  const asked = goals.filter((goal) => !goal.bonus);
  const extra = goals.filter((goal) => goal.bonus);
  const met = asked.filter((goal) => goal.met).length;
  const extraMet = extra.filter((goal) => goal.met).length;
  const done = asked.length > 0 && met === asked.length;
  return {
    goals,
    asked: asked.length,
    met,
    extra: extra.length,
    extraMet,
    done,
    starred: done && extra.length > 0 && extraMet === extra.length,
    checked: check !== null && check !== undefined,
    failed: typeof check?.failed === 'string',
  };
}

/**
 * The hint to give next: of the first goal that does not hold and has a hint
 * left, what is asked for before what is offered beyond. `{ goal, hint }`
 * (both are places: in the goals, and in that goal's hints), or null where
 * there is nothing left to say.
 */
export function nextHint(lesson, check = null, shown = []) {
  const { goals } = taskView(lesson, check, shown);
  const open = (bonus) => goals.find((goal) => goal.bonus === bonus && !goal.met && goal.more > 0);
  const goal = open(false) ?? (goals.some((entry) => !entry.bonus && !entry.met) ? null : open(true));
  return goal ? { goal: goal.index, hint: goal.hints.length } : null;
}

/**
 * How far a person is in the course: `{ done, total, next, chapters }`, where
 * `next` is the lesson to go on with (null when every one is solved) and
 * `chapters[i]` is how many lessons of chapter i are solved.
 */
export function courseView(course, progress) {
  return {
    done: progress.count(course.order),
    total: course.order.length,
    next: course.nextUp((id) => progress.isDone(id), progress.last),
    chapters: course.chapters.map((chapter) => progress.count(chapter.lessons.map((lesson) => lesson.id))),
  };
}

/**
 * Where the lessons are in the address of the page: `#/lessons` is the map
 * and `#/lesson/<id>` a lesson. `{ lesson: id | null }` for such an address,
 * null for any other. An address is typed and passed on by people and by
 * programs: a slash at its end, or capitals in it, lead to the same place.
 */
export function lessonRoute(hash) {
  const found = /^#\/(?:lessons|lesson\/([a-z][a-z0-9-]{0,63}))\/?$/i.exec(String(hash));
  return found ? { lesson: found[1]?.toLowerCase() ?? null } : null;
}

/** The address of a lesson, or of the map. */
export const routeOf = (id = null) => (id ? `#/lesson/${id}` : '#/lessons');
