// ---------------------------------------------------------------------------
// Replaying an entrance (#3500)
// ---------------------------------------------------------------------------

import { findAll, rectOf, send } from './dom.js';

//
// The Inspector's Replay plays the selected section's or container's entrance once, where it is, in Edit or Preview,
// above the fold or not: the site's own observer plays one only for an element still below the screen when the page
// starts, and Edit shows everything as designed. The replay marks the element with attributes of the editor's own
// (data-so-replay, data-so-replay-step), animated by the editor's stylesheet with the site's keyframes and timing
// (generator/appear.ts), so nothing of it reaches the exported site. Items of a staggered list replay together, each
// list counting its steps as the site does. Anything that changes what the canvas shows (another selection, the mode,
// the page, a revision, the canvas asking for reduced motion) stops it, and the element shows as designed.

const REPLAY_PRESETS = ['fade', 'lift', 'scale-subtle', 'settle'];
/** The site's stagger (generator/appear.ts): later items that enter together start with the last of these steps. */
const REPLAY_MAX_STAGGER = 4;
/** The longest an entrance waits (data-appear-delay), in steps, and the most it waits in all, its stagger included. */
const REPLAY_MAX_DELAY = 3;
const REPLAY_MAX_STEP = 6;
/** The site's slowest speed (generator/appear.ts, APPEAR_TIMING): a replay lets go by then, whatever its speed. */
const REPLAY_MS = 800;
const REPLAY_STEP_MS = 120;
export let reducedMotion;
/** The replay playing: the elements it marked (held, so a re-render that detaches them still lets go), and its timer. */
let replay = null;

/** Takes the replay's marks off, so every element it played shows as designed. */
export function stopReplay() {
  if (!replay) return;
  const { els, timer } = replay;
  replay = null;
  clearTimeout(timer);
  for (const el of els) {
    el.removeAttribute('data-so-replay');
    el.removeAttribute('data-so-replay-step');
  }
}

/**
 * The element that carries the entrance of `host`, an element the editor names: itself, or for a code placement's
 * wrapper (laid out as its content) the element of its own markup marked with one, the one that shows at this width
 * first. Without one, only an entrance the editor names (`fallback`, the site's motion style's) plays, on the first
 * box that shows, as a section's root takes it; a code placement with neither has nothing to play.
 */
function replayTargetOf(host, fallback) {
  if (host.hasAttribute('data-appear')) return host;
  // Its own markup only: never an element of another placement inside it.
  const own = [...host.querySelectorAll('[data-appear]')].filter(
    (el) =>
      REPLAY_PRESETS.includes(el.getAttribute('data-appear')) &&
      !el.hasAttribute('data-so-node') &&
      el.parentElement.closest('[data-so-node]') === host
  );
  if (own.length) return own.find((el) => rectOf(el)) || own[0];
  if (host.hasAttribute('data-so-code') && !REPLAY_PRESETS.includes(fallback)) return null;
  let target = host;
  while (getComputedStyle(target).display === 'contents') {
    const next = [...target.children].find((c) => rectOf(c));
    if (!next) break;
    target = next;
  }
  return target;
}

/** How many steps an entrance waits before it starts (data-appear-delay), as the site counts them. */
function replayWaits(el) {
  const n = Number(el.getAttribute('data-appear-delay'));
  return Number.isInteger(n) && n > 0 ? Math.min(n, REPLAY_MAX_DELAY) : 0;
}

/** The list a staggered item's key names (the key names its list, then after a space its item), or null. */
function staggerParts(el) {
  const key = el.getAttribute('data-appear-stagger');
  if (key === null) return null;
  const at = key.indexOf(' ');
  return at < 0 ? { list: key, item: '' } : { list: key.slice(0, at), item: key.slice(at + 1) };
}

/**
 * Plays the entrance of the element `desc` names once: the preset the page gives it, or for one the page has none
 * for, `fallback`, the one the editor resolves from the site's motion style. A staggered item replays with the rest
 * of its list, in order, each element with its own preset. False when nothing played.
 */
export function startReplay(desc, fallback) {
  stopReplay();
  if (reducedMotion.matches || !desc) return false;
  const host = findAll(desc).find((el) => rectOf(el));
  const target = host && replayTargetOf(host, fallback);
  if (!target) return false;
  const shown = (el) => (REPLAY_PRESETS.includes(el.getAttribute('data-appear')) ? el.getAttribute('data-appear') : null);
  const presetOf = (el) => shown(el) || (el === target && REPLAY_PRESETS.includes(fallback) ? fallback : null);
  if (!presetOf(target)) return false;
  const own = staggerParts(target);
  // Every item of the list that shows counts towards the steps, as it does on the site, a heading whose words reveal
  // included; only the entrances a replay plays are marked.
  const members = own
    ? [...document.querySelectorAll('[data-appear-stagger]')].filter((el) => staggerParts(el).list === own.list && rectOf(el))
    : [target];
  if (!members.includes(target)) members.push(target);
  const items = [];
  const steps = new Map();
  for (const el of members) {
    const item = own ? (staggerParts(el)?.item ?? '') : '';
    if (!items.includes(item)) items.push(item);
    // An entrance that waits starts that much after its place in a list, all told no more than the longest wait.
    steps.set(el, Math.min(Math.min(items.indexOf(item), REPLAY_MAX_STAGGER) + replayWaits(el), REPLAY_MAX_STEP));
  }
  const els = members.filter((el) => presetOf(el));
  // Played afresh even when pressed again before the last one ended: the old marks go, and the page sees them gone.
  void document.documentElement.offsetWidth;
  for (const el of els) {
    el.setAttribute('data-so-replay', presetOf(el));
    const step = steps.get(el);
    if (step) el.setAttribute('data-so-replay-step', String(step));
  }
  // The site's observer (its editor variant, generator/appear.ts) lets go of anything it holds back, is bringing in or
  // waits to load, here or around it, and never arms it again: the replay shows the entrance in full, and the element
  // is never handed back to be hidden or brought in a second time. A heading's words inside wait out the replay's step.
  document.dispatchEvent(new CustomEvent('so-appear-release', { detail: els }));
  const run = {
    els,
    // One that never starts (hidden at this width meanwhile) still lets go when the last would have ended.
    timer: setTimeout(() => replay === run && stopReplay(), REPLAY_MS + REPLAY_MAX_STEP * REPLAY_STEP_MS + 400)
  };
  replay = run;
  // Once every element's fade has ended, or stopped early, the marks go: this run's own animations, so one stopped by
  // a replay started over it never ends the new one.
  const fades = els.flatMap((el) => el.getAnimations().filter((a) => a.animationName === 'so-replay-fade'));
  void Promise.all(fades.map((a) => a.finished.catch(() => undefined))).then(() => {
    if (replay === run) stopReplay();
  });
  return true;
}
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installReplay() {
  // Asked here, where the bridge always asked, after the installs before this one have run.
  reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  // The canvas asking for reduced motion stops a replay at once, and tells the editor so Replay can say why it is off.
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) stopReplay();
    send('motion', { reduce: reducedMotion.matches });
  });
  // A page left (or kept for Back) shows as designed when it comes back.
  window.addEventListener('pagehide', stopReplay);
}
