/**
 * The benchmark's sequence on Anime.js v4 (#5053), imported a submodule at a time as a site would ship it: a paused
 * timeline whose steps take the steps' relative positions as written (timing.js reads them as Anime does), each step's
 * start marked with a label so the controller can read where Anime put it.
 *
 * Retargeting rebuilds the timeline. Adding a move to the running timeline and leaving the rest to Anime's composition
 * holds only while the step is mid-flight: a step that has not started yet takes its property back when it starts, and
 * one that has ended starts the move from a stale cached value. So each step's transform is kept as points in time, as
 * the native controller keeps it, and the timeline is built again from them, every segment with an explicit start.
 */
import { createTimeline } from 'animejs/timeline';

/**
 * A paused timeline from each step's segments, positioned absolutely, at least `total` ms long (so a sequence a retarget
 * grew never shrinks back), and rendered at every step's start.
 */
function build(targets, plans, total) {
  const timeline = createTimeline({ autoplay: false });
  plans.forEach((plan, i) => {
    timeline.add(
      targets[i],
      { opacity: { from: plan.opacity[0], to: plan.opacity[1] }, duration: plan.duration, ease: 'linear' },
      plan.start
    );
    for (let s = 1; s < plan.transform.length; s++) {
      const [t0, v0] = plan.transform[s - 1];
      const [t1, v1] = plan.transform[s];
      if (t1 > t0) timeline.add(targets[i], { [plan.kind]: { from: v0, to: v1 }, duration: t1 - t0, ease: 'linear' }, t0);
    }
  });
  timeline.add({ duration: total }, 0);
  return prime(timeline);
}

// A paused timeline renders a step's from values only once its playhead has crossed the step, so the steps after the
// first would show as written until then: one pass to the end and back, callbacks muted, puts each at its start.
const prime = (timeline) => timeline.seek(timeline.duration, true).seek(0, true);

/** The same controller as waapi-sequence.js, on one Anime.js timeline. */
export function createSequence(targets, steps) {
  let timeline = createTimeline({ autoplay: false });
  for (const [i, step] of steps.entries()) {
    const { x, scale, opacity } = step.values;
    const kind = x ? 'x' : 'scale';
    const params = { [kind]: { from: (x ?? scale)[0], to: (x ?? scale)[1] }, opacity: { from: opacity[0], to: opacity[1] } };
    timeline.add(targets[i], { ...params, duration: step.duration, ease: 'linear' }, step.at).label(`step${i}`, '<<');
  }
  prime(timeline);
  let total = timeline.duration;
  const plans = steps.map((step, i) => {
    const start = timeline.labels[`step${i}`];
    const kind = step.values.x ? 'x' : 'scale';
    const pair = step.values[kind];
    const transform = [
      [start, pair[0]],
      [start + step.duration, pair[1]]
    ];
    return { kind, start, duration: step.duration, opacity: step.values.opacity, transform };
  });
  return {
    get duration() {
      return timeline.duration;
    },
    get currentTime() {
      return timeline.currentTime;
    },
    get playing() {
      return !timeline.paused && !timeline.completed;
    },
    play() {
      if (timeline.completed || timeline.currentTime >= timeline.duration) timeline.seek(0);
      timeline.play();
    },
    pause() {
      timeline.pause();
    },
    seek(ms) {
      timeline.seek(Math.min(timeline.duration, Math.max(0, ms)));
    },
    /** As waapi-sequence.js: step i's x goes from where it is now to `x` over `duration` ms; a seek back shows it as it was. */
    retarget(i, x, duration = 300) {
      const plan = plans[i];
      if (plan.kind !== 'x') throw new Error(`Step ${i} does not move along x`);
      if (!(duration > 0)) throw new Error('A retarget takes some time');
      const running = this.playing;
      timeline.pause();
      const now = timeline.currentTime;
      const from = new DOMMatrixReadOnly(getComputedStyle(targets[i]).transform).m41;
      plan.transform = [...plan.transform.filter(([t]) => t < now), [now, from], [now + duration, x]];
      timeline.revert();
      total = Math.max(total, now + duration);
      timeline = build(targets, plans, total);
      timeline.seek(now, true);
      if (running) timeline.play();
    },
    cancel() {
      timeline.revert();
    }
  };
}
