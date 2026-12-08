/**
 * The benchmark's sequence on the browser's own Web Animations API (#5053). Each target gets one Element.animate() as
 * long as the whole sequence, its step placed inside it by keyframe offsets (held at its from values until the step
 * starts, at its to values after it ends), so one time puts every target in place and all three finish together.
 * Delays and end delays would place the steps too, but Chromium will not run an animation with an end delay on the
 * compositor, so the steps that end early would move on the main thread. Nothing here is imported: this is what a
 * site's code component would carry.
 */
import { resolveStarts, sequenceDuration } from './positions.js';

const TRANSFORM = { x: (v) => `translateX(${v}px)`, scale: (v) => `scale(${v})` };

/** A property's keyframes for a sequence `total` ms long, from its points in time (`[ms, value]`, in order). */
const track = (property, points, total, format = (v) => v) => [
  { [property]: format(points[0][1]), offset: 0 },
  ...points.map(([t, v]) => ({ [property]: format(v), offset: t / total })),
  { [property]: format(points[points.length - 1][1]), offset: 1 }
];

/**
 * A paused sequence of `steps` (timing.js), step i on `targets[i]`: play, pause, seek to a time, retarget a step's x
 * from where it is now, and cancel, which leaves every target as written.
 */
export function createSequence(targets, steps) {
  const starts = resolveStarts(steps);
  let total = sequenceDuration(steps);
  // Each step's transform and opacity as points in time on the sequence, which retargeting changes.
  const plans = steps.map((step, i) => {
    const kind = step.values.x ? 'x' : 'scale';
    const at = (pair) => [
      [starts[i], pair[0]],
      [starts[i] + step.duration, pair[1]]
    ];
    return { kind, transform: at(step.values[kind]), opacity: at(step.values.opacity) };
  });
  // One list in offset order (the API's rule), each keyframe naming only its own property.
  const keyframes = (plan) =>
    [...track('transform', plan.transform, total, TRANSFORM[plan.kind]), ...track('opacity', plan.opacity, total)].sort(
      (a, b) => a.offset - b.offset
    );
  const animations = plans.map((plan, i) => {
    const animation = targets[i].animate(keyframes(plan), { duration: total, fill: 'both', easing: 'linear' });
    animation.pause();
    return animation;
  });
  const time = () => Number(animations[0].currentTime ?? 0);
  return {
    get duration() {
      return total;
    },
    get currentTime() {
      return time();
    },
    get playing() {
      return animations.some((a) => a.playState === 'running');
    },
    play() {
      if (time() >= total) this.seek(0);
      for (const a of animations) a.play();
    },
    pause() {
      for (const a of animations) a.pause();
    },
    seek(ms) {
      const t = Math.min(total, Math.max(0, ms));
      for (const a of animations) a.currentTime = t;
    },
    /**
     * Moves step i's target from where it is now to `x` over `duration` ms: its transform keeps its points up to now,
     * then goes from where it is to `x`. A seek back before now shows the step as it was written. The sequence grows
     * if the move ends after it, and everything holds while the keyframes change.
     */
    retarget(i, x, duration = 300) {
      const plan = plans[i];
      if (plan.kind !== 'x') throw new Error(`Step ${i} does not move along x`);
      if (!(duration > 0)) throw new Error('A retarget takes some time');
      const running = this.playing;
      this.pause();
      const now = time();
      const from = new DOMMatrixReadOnly(getComputedStyle(targets[i]).transform).m41;
      plan.transform = [...plan.transform.filter(([t]) => t < now), [now, from], [now + duration, x]];
      total = Math.max(total, now + duration);
      animations.forEach((a, j) => {
        a.effect.setKeyframes(keyframes(plans[j]));
        a.effect.updateTiming({ duration: total });
      });
      this.seek(now);
      if (running) this.play();
    },
    cancel() {
      for (const a of animations) a.cancel();
    }
  };
}
