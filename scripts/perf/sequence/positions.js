/**
 * Timeline positions read as Anime.js v4 reads them (its `timeline/position.js`), for the native sequence (#5053),
 * which has no timeline of its own to read them: no position is the end of everything so far, a number is that time,
 * `+=n` and `-=n` are that far from the end so far, `<` is the end of the step before and `<<` its start, each of those
 * optionally followed by `+=n` or `-=n`. A position before 0, `<` or `<<` on the first step (Anime cannot read either) and
 * a step that takes no time are refused, so the two engines can never quietly disagree.
 */

/**
 * Where each step starts.
 * @param {Array<{ duration: number, at?: string | number }>} steps
 * @returns {number[]}
 */
export function resolveStarts(steps) {
  const starts = [];
  let end = 0;
  for (const [i, step] of steps.entries()) {
    if (!(step.duration > 0)) throw new Error(`Step ${i} takes no time`);
    const at = step.at;
    let start;
    if (at === undefined) start = end;
    else if (typeof at === 'number') start = at;
    else {
      const m = /^(<<|<)?(?:([+-])=(\d*\.?\d+))?$/.exec(at);
      if (!m || (!m[1] && !m[2])) throw new Error(`Unknown timeline position: ${at}`);
      if (m[1] && !i) throw new Error(`Timeline position ${at} names a step before the first`);
      const prev = i ? starts[i - 1] : 0;
      const from = m[1] === '<<' ? prev : m[1] === '<' ? (i ? prev + steps[i - 1].duration : 0) : end;
      start = m[2] ? from + (m[2] === '+' ? 1 : -1) * Number(m[3]) : from;
    }
    if (!(start >= 0)) throw new Error(`Timeline position ${at} starts before the timeline: ${start}`);
    starts.push(start);
    end = Math.max(end, start + step.duration);
  }
  return starts;
}

/** The whole sequence's length: the latest end of any step. */
export function sequenceDuration(steps) {
  const starts = resolveStarts(steps);
  return Math.max(0, ...steps.map((s, i) => starts[i] + s.duration));
}
