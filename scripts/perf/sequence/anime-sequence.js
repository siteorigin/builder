/**
 * The benchmark's sequence on Anime.js v4 (#5053), imported a submodule at a time as a site would ship it: a paused
 * timeline whose steps take the steps' relative positions as written (timing.js reads them as Anime does). Retargeting adds a move
 * to the timeline at its current time, so Anime's composition takes the property over from where it is.
 */
import { createTimeline } from 'animejs/timeline';

const params = (values, duration) => ({
  ...(values.x ? { x: { from: values.x[0], to: values.x[1] } } : {}),
  ...(values.scale ? { scale: { from: values.scale[0], to: values.scale[1] } } : {}),
  opacity: { from: values.opacity[0], to: values.opacity[1] },
  duration,
  ease: 'linear'
});

/** The same controller as waapi-sequence.js, on one Anime.js timeline. */
export function createSequence(targets, steps) {
  const timeline = createTimeline({ autoplay: false });
  for (const [i, step] of steps.entries()) timeline.add(targets[i], params(step.values, step.duration), step.at);
  // A paused timeline renders a step's from values only once its playhead has crossed the step, so the steps after the
  // first would show as written until then: one pass to the end and back, callbacks muted, puts each at its start.
  timeline.seek(timeline.duration, true).seek(0, true);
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
    retarget(i, x, duration = 300) {
      const now = timeline.currentTime;
      const running = !timeline.paused;
      timeline.add(targets[i], { x, duration, ease: 'linear' }, now);
      timeline.seek(now);
      if (running) timeline.play();
    },
    cancel() {
      timeline.revert();
    }
  };
}
