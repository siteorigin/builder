# Native WAAPI against Anime.js v4 for seekable sequences

Part of #5047, measured for #5053. Exported sites stay on the browser's own Web Animations API (`Element.animate()`)
for sequences. Anime.js v4 does not ship in exported sites, as a dependency or as an optional submodule, until a
workload clears the threshold at the end of this page. The sequence measured here does not clear it.

## The fixture

`scripts/perf/sequence/` holds one Svelte 5 code component, `Sequence.svelte`, with three cards, Play, Pause and a seek
slider. The cards come in through one sequence with relative offsets: the first at 0 ms, the second 300 ms before the
first ends (`-=300`), and the third 150 ms after the second starts (`<<+=150`). That puts them at 0, 300 and 450 ms,
950 ms in all. Every step moves transform and opacity only, linearly (`timing.js`). The component's `$effect` creates
the sequence only while `prefers-reduced-motion: no-preference` matches. A change of preference mid-play ends it and
shows the cards as written, and unmounting ends it and removes the listener.

The same controller (play, pause, seek, retarget, cancel) is written twice:

- `waapi-sequence.js`: one `Element.animate()` per card, each as long as the whole sequence, with its step placed by
  keyframe offsets. `positions.js` reads Anime's relative positions so both engines start from the same step table.
- `anime-sequence.js`: Anime.js **4.5.0**, the latest v4 release, through `animejs/timeline` alone, on one paused
  timeline that reads the relative positions itself.

`none-sequence.js` does nothing and is the size baseline.

Run it with `npx tsx --tsconfig tsconfig.node.json scripts/perf/sequence.ts`. The runner fetches the pinned tarball from
npm into `.tmp/perf/sequence/`, checks its SHA-512, and unpacks it afresh on every run. Anime.js is never installed in
the app or the starters. Each engine's bundle is the component mounted as a site mounts it, compiled by `svelte/compiler`
and minified by esbuild together with Svelte's runtime. Headless Chromium then runs the checks and timings below. A
check whose precondition never held (the sequence never reached the time it waits for, the page threw) fails the run
instead of reporting a number.

## Results

Recorded on 2026-12-08: Chromium 159 headless, Apple M4 Max, macOS 15, 10 paired runs per condition, with the engines
alternating which runs first.

**Size.** These are each bundle's bytes less the no-motion baseline (22.88 KiB Brotli, mostly Svelte's runtime).

| Engine                      | Marginal gzip (level 9) | Marginal Brotli (quality 11) |
| --------------------------- | ----------------------: | ---------------------------: |
| WAAPI                       |                0.88 KiB |                     0.77 KiB |
| Anime.js `animejs/timeline` |               13.72 KiB |                    12.69 KiB |

The timeline submodule brings in Anime's engine, timer, animation and style code, so a site pays about 11.9 KiB of
Brotli over native for this one sequence.

**Correctness.** Both engines pass every check.

| Check                                                                                                                           | WAAPI                                                                                                                              | Anime.js                                       |
| ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Paused seeks across every step boundary, forward and back, max error                                                            | < 0.001 px                                                                                                                         | 0.003 (Anime rounds inline values to 4 places) |
| Steps after playing to 500 ms, against the sequence's values at the reported time                                               | in step                                                                                                                            | in step                                        |
| Retarget card b's x to 120 px over 300 ms, from a hold before b starts (100 ms), mid-flight (500 ms) and after it ends (925 ms) | no jump, the other cards and b's opacity unchanged across the sequence, halfway and end reached, seek back shows the original path | the same, after a rebuild (below)              |
| A second, shorter retarget after one that grew the sequence                                                                     | the sequence keeps its grown length, and the second move lands                                                                     | the same                                       |
| Cancel mid-play                                                                                                                 | no inline styles, no animations, no frames requested                                                                               | the same, after `revert()`                     |
| 20 mounts and unmounts while moving                                                                                             | 20 listeners added and all removed, cards clean, no frames requested                                                               | the same                                       |
| Reduced motion asked for mid-play                                                                                               | at rest 2 frames after the change and staying there, every card at its start when motion is welcome again                          | the same                                       |

**Frames.** These are medians of 10 runs, each sampling 1,150 ms from the Play button (the 950 ms sequence and a short
tail).

| Condition                         | Engine   | rAF p50 | rAF p95 | Worst run's longest interval | Intervals over 1.5× idle | rAF callback time | rAF requests |
| --------------------------------- | -------- | ------: | ------: | ---------------------------: | -----------------------: | ----------------: | -----------: |
| Idle                              | WAAPI    | 16.7 ms | 16.8 ms |                      16.8 ms |                       0% |              0 ms |            0 |
| Idle                              | Anime.js | 16.7 ms | 16.8 ms |                      16.8 ms |                       0% |            3.4 ms |           59 |
| 100 ms main-thread task at 475 ms | WAAPI    | 16.7 ms | 16.8 ms |                      83.4 ms |                     1.5% |              0 ms |            0 |
| 100 ms main-thread task at 475 ms | Anime.js | 16.7 ms | 16.8 ms |                      83.4 ms |                     1.5% |            2.5 ms |           55 |

requestAnimationFrame shows only the main thread's cadence, and the blocking task stalls it the same for both engines.
The callback time is the synchronous JavaScript inside requestAnimationFrame callbacks the page asked for: Anime's engine
tick, about 0.04 ms a frame on this machine, measured with the browser's coarse clock and without the style and paint
work those writes cause. The native engine asks for no callbacks at all.

A separate traced contention run per engine counts the frames the page's compositor drew while its main thread was
blocked. With WAAPI, the page's compositor drew **5
frames** during the 100 ms stall (Chromium traced 3 native animations and composited all of them), and the cards kept
moving. With Anime.js it drew **0**: Anime writes inline styles from its main-thread tick, so the cards froze until the
task ended. The count is of `DrawFrame` events from the page's renderer, and the raw traces are written beside the
result, named after it (`<result>-trace-waapi.json` and `<result>-trace-anime.json`), so they can be checked.

**Complexity.** These are lines of code, with blank lines and comments left out.

| Engine   | Controller | Position reader | Total |
| -------- | ---------: | --------------: | ----: |
| WAAPI    |         71 |              27 |    98 |
| Anime.js |         79 |        built in |    79 |

The component itself is the same for both. Anime saves the position reader, but a seekable retarget costs it nearly
as much code as it costs native. Each engine has traps the benchmark found:

- **WAAPI:** the obvious encoding gives each step a `delay`, and an `endDelay` so all three share one clock. Chromium
  then runs the steps with an end delay on the main thread: during development with that encoding, its trace reported
  them as not composited (`compositeFailed` 8, unsupported timing). Placing each step by keyframe offsets in an
  animation as long as the sequence keeps all three on the compositor. Retargeting is then a `setKeyframes()` call on
  the step, and `updateTiming()` on every animation when the sequence grows.
- **Anime.js:** a paused timeline renders a step's from values only once its playhead has crossed that step. Until
  then, the second and third cards show as written, fully visible, before their steps start. The fixture passes the
  playhead to the end and back, with callbacks muted, to render every step's start.
- **Anime.js:** retargeting by adding a move to the timeline and leaving the rest to Anime's composition works only
  while the step is mid-flight. A step that has not started yet takes its property back when it starts. A step that has
  ended starts the move from a stale cached value, so the card jumps. The fixture instead keeps each step's transform as
  points in time, as the native controller does, and rebuilds the timeline from them, every segment with an explicit
  start.

## Recommendation

Keep native WAAPI for sequences in exported sites, and keep CSS first for everything a stylesheet can express (#5047).
Anime.js v4 costs about 16 times the native bytes here. It buys no smoothness, and it loses the compositor, so motion
freezes whenever the page's main thread is busy. Its timeline reads relative positions, but a seekable, retargetable
sequence needed nearly as much code on Anime as on native, and Builder can write the native helper once for every site.

**Threshold.** An optional Anime.js v4 submodule may ship in exported sites only when a workload measured with this
harness (or one extended for it) meets all four of these:

1. **Parity.** Seek, retarget (before, during and after the step), cancel, repeated mount and unmount, and mid-play
   reduced motion all pass, as here.
2. **No visual regression.** The compositor draws at least as many frames during the main-thread stall as the native
   version, or the effect is one the browser cannot composite natively either (layout, SVG geometry, text).
3. **A real authoring gap.** The native version needs at least twice the engine code and at least 100 more lines, or
   cannot express the effect at all. Examples are morphing between unlike SVG paths, or physics that hands velocity
   over when a motion is interrupted. Springs as easings are not a gap: CSS `linear()` easing carries them (#5049).
4. **A bounded cost.** At most 15 KiB of Brotli marginal bytes on the routes that use it, imported per submodule, and
   nothing on the routes that don't.

This sequence passes 1 and meets the size cap in 4 (12.69 KiB). This benchmark builds one route, so the per-route part
of 4 is a condition on how a submodule would be imported, not something measured here. It fails 2 (0 frames against 5)
and 3 (98 lines against 79). Springs and SVG choreography would each need their own fixture before they could be judged
against this threshold.
