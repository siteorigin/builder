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
  timeline.

`none-sequence.js` does nothing and is the size baseline.

Run it with `npx tsx --tsconfig tsconfig.node.json scripts/perf/sequence.ts`. The runner fetches the pinned tarball from
npm into `.tmp/perf/sequence/` and checks its SHA-512 before unpacking it. Anime.js is never installed in the app or the
starters. Each engine's bundle is the component mounted as a site mounts it, compiled by `svelte/compiler` and minified
by esbuild together with Svelte's runtime. Headless Chromium then runs the checks and timings below.

## Results

Recorded on 2026-12-08: Chromium 159 headless, Apple M4 Max, macOS 15, 10 paired runs per condition, with the engines
alternating which runs first.

**Size.** These are each bundle's bytes less the no-motion baseline (22.87 KiB Brotli, mostly Svelte's runtime).

| Engine                      | Marginal gzip (level 9) | Marginal Brotli (quality 11) |
| --------------------------- | ----------------------: | ---------------------------: |
| WAAPI                       |                0.83 KiB |                     0.78 KiB |
| Anime.js `animejs/timeline` |               13.35 KiB |                    12.34 KiB |

The timeline submodule brings in Anime's engine, timer, animation and style code, so a site pays about 11.6 KiB of
Brotli over native for this one sequence.

**Correctness.** Both engines pass every check.

| Check                                                                | WAAPI                                                                                  | Anime.js                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Paused seeks across every step boundary, forward and back, max error | < 0.001 px                                                                             | 0.003 (Anime rounds inline values to 4 places) |
| Clocks of the three steps after playing to 500 ms                    | in step                                                                                | in step                                        |
| Retarget step b from a held point at about 500 ms                    | no jump, others unmoved, new end reached, seek back shows the original path            | the same                                       |
| Cancel mid-play                                                      | no inline styles, no animations, no frames requested                                   | the same, after `revert()`                     |
| 20 mounts and unmounts while playing                                 | 20 listeners added and all removed, cards clean, no frames requested                   | the same                                       |
| Reduced motion asked for mid-play                                    | at rest within 2 frames and staying there, a new sequence when motion is welcome again | the same                                       |

**Frames.** These are medians of 10 runs of the whole sequence from the Play button.

| Condition                         | Engine   | rAF p50 | rAF p95 | rAF max | Late frames | Main-thread engine work |
| --------------------------------- | -------- | ------: | ------: | ------: | ----------: | ----------------------: |
| Idle                              | WAAPI    | 16.7 ms | 16.7 ms | 16.8 ms |          0% |   none (0 rAF requests) |
| Idle                              | Anime.js | 16.7 ms | 16.7 ms | 16.8 ms |          0% |   2.7 ms over 59 frames |
| 100 ms main-thread task at 475 ms | WAAPI    | 16.7 ms | 16.8 ms | 83.3 ms |        1.6% |                    none |
| 100 ms main-thread task at 475 ms | Anime.js | 16.7 ms | 16.8 ms | 83.4 ms |        1.6% |   2.6 ms over 55 frames |

requestAnimationFrame shows only the main thread's cadence, and the blocking task stalls it the same for both engines.
The Chromium trace of the same contention run shows what the visitor sees. With WAAPI, the compositor drew **5
frames** during the 100 ms stall and the cards kept moving. With Anime.js it drew **0**: Anime writes inline styles from
its main-thread tick, so the cards froze until the task ended. Anime's per-frame cost on this sequence is small (about
0.04 ms a frame on this machine). It is a cost native does not have, and it grows with targets and with slower devices.

**Complexity.** These are lines of code, with blank lines and comments left out.

| Engine   | Controller | Position reader | Total |
| -------- | ---------: | --------------: | ----: |
| WAAPI    |         70 |              25 |    95 |
| Anime.js |         44 |        built in |    44 |

The component itself is 44 lines for both. Anime saves about 50 lines: its timeline reads relative positions, and its
composition takes a retargeted property over from wherever it is. Each engine also has a trap the benchmark found:

- **WAAPI:** the obvious encoding (each step's `delay`, and an `endDelay` so all three share one clock) runs the steps
  with an end delay on the main thread. Chromium reports them as not composited (`compositeFailed: 8`, unsupported
  timing). Placing each step by keyframe offsets in an animation as long as the sequence keeps all three on the
  compositor, and makes retargeting a `setKeyframes()` call.
- **Anime.js:** a paused timeline renders a step's from values only once its playhead has crossed that step. Until
  then, the second and third cards show as written, fully visible, before their steps start. The fixture passes the
  playhead to the end and back, with callbacks muted, to render every step's start.

## Recommendation

Keep native WAAPI for sequences in exported sites, and keep CSS first for everything a stylesheet can express (#5047).
Anime.js v4 costs about 15 times the native bytes here. It buys no smoothness, and it loses the compositor, so motion
freezes whenever the page's main thread is busy. The only gain is about 50 fewer lines for a pattern Builder can write
once in its own generated helper.

**Threshold.** An optional Anime.js v4 submodule may ship in exported sites only when a workload measured with this
harness (or one extended for it) meets all four of these:

1. **Parity.** Seek, retarget, cancel, repeated mount and unmount, and mid-play reduced motion all pass, as here.
2. **No visual regression.** The compositor draws at least as many frames during the main-thread stall as the native
   version, or the effect is one the browser cannot composite natively either (layout, SVG geometry, text).
3. **A real authoring gap.** The native version needs at least twice the engine code and at least 100 more lines, or
   cannot express the effect at all. Examples are morphing between unlike SVG paths, or physics that hands velocity
   over when a motion is interrupted. Springs as easings are not a gap: CSS `linear()` easing carries them (#5049).
4. **A bounded cost.** At most 15 KiB of Brotli marginal bytes on the routes that use it, imported per submodule, and
   zero bytes on the routes that don't.

This sequence passes 1 and 4, and fails 2 (0 frames against 5) and 3 (95 lines against 44: twice the code, but only 51
lines more). Springs and SVG choreography would each need their own fixture before they could be judged against this
threshold.
