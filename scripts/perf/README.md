# Performance benchmarks

How long things take in the built app, how much work they do and how much memory each of its processes holds,
measured the same way every time, so a change can show a number before and a number after. Nothing here runs in pull request CI and no number fails a build: the results
are evidence for a pull request. The [optimize skill](../../.agents/skills/optimize/SKILL.md) uses these commands in Codex (`$optimize`) and Claude Code (`/optimize`).

```sh
npm run build                                   # every measured tree is built first
npm run perf:run                                # launch, open and edit on both project fixtures, 5 iterations
npm run perf:run -- --scenario launch --fixture fresh  # first run without a project, theme or warm-up
npm run perf:run -- --scenario edit --fixture large --iterations 7 --out .tmp/perf/results/edit.json
npm run perf:run -- --scenario memory           # memory of every process at named points, on both fixtures
npm run perf:compare -- before.json after.json  # before, after, change and verdict per metric
npm run perf:compare -- before.json after.json --markdown   # the tables a pull request carries
npm run perf:static                             # built output sizes and the main entry's packages, beside the baseline
npm run perf:prompt                             # what each turn of an AI run sends, and what a provider's cache serves
npm run perf:git                                # a version saved in the bundled Git's repository: time, memory, growth
npm run perf:help                               # searching Studio Help: cold and warm time, memory held and released, offline
npm run perf:bridge                             # the preview bridge's DOM walks, style reads and messages, offline
npm run perf:render                             # React commits and render time per editor panel, offline
npx tsx --tsconfig tsconfig.node.json scripts/perf/sequence.ts   # native WAAPI against Anime.js v4 on one sequence (below)
```

`perf:run` takes `--scenario` (comma-separated; default `launch,open,edit`), `--fixture` (`small`, `large` or both,
default both, or `fresh` for launch alone), `--iterations` (default 5), `--out` (default `.tmp/perf/results/<time>.json`), `--app <checkout>` (the
checkout whose `out/` is measured, default this one: build a second worktree to measure another tree with this
harness), `--settle <ms>` (default 1500, below), `--lead <ms>` (default 0: how long `open` rests the pointer on the
fixture's card before clicking it, below), `--cold`, `--second` and `--against` (below). It exits 0 when every case passed, 1 when any failed and 2 when the
run itself could not go on.

When timing a preview, use `--isolated <folder>` with an empty folder outside any checkout (for example, make one
with `mktemp -d` and use it for both arms). This puts `.tmp/perf/` there, including the website tools and profiles,
so SvelteKit cannot pick up SiteOrigin Studio’s TypeScript and generate route types the project would never generate on its
own. An explicit `--out` still goes where requested. The comparison refuses a mix of isolated and in-tree runs.

## Comparing two builds

Build both clean checkouts with `npm run build`. Keep them in place with the same Electron version. To repeat three
pairs of measurements in alternating order, use `--against` with the baseline checkout and `--out` with a new directory.
The candidate is the current checkout or `--app`. Pick one duration before measuring.

```sh
npm run perf:run -- --scenario launch --fixture small --iterations 11 --against .tmp/optimize/base --out .tmp/optimize/warm
npm run perf:compare -- --target launch.welcomeReady .tmp/optimize/warm --markdown
```

The runner writes six ordinary JSON results, in order `before-1`, `after-1`, `after-2`, `before-2`, `before-3`, `after-3`.
It stops on a failed iteration, a dirty or stale tree, a changed build within an arm, or a mismatch in inputs or machine.
The comparison reports each pair's change and shows the entire pair with the median percentage improvement on the
target, independently for each fixture. It flags whether all three clear the noise band. Check the same-build drift
and the other metrics too. A faster launch that slows the first edit needs investigation. A single pair can still be
inspected with `perf:compare` and two filenames. A change in timing never fails a build.

## Published websites

Run `node scripts/perf/website.mjs --profile desktop https://example.org/ 'https://example.org/news/?browse.q=books' https://example.org/rss.xml`
on a machine near your visitors. Give it the final public URLs to measure, including the documents embedded in frames.
Use a test site or exclude the visits from analytics. The command prints the URLs, so keep private data out of them.

Two independent curl GETs show status, content type, time to first byte (TTFB), cache status and the serving region where
the response identifies it. They can warm the CDN. Each HTML page then gets five headless Chromium visits with fresh
browser storage, each followed by a repeat visit in that same context. The table gives the median TTFB, first contentful
paint (FCP), largest contentful paint (LCP), and the main document's same-origin JavaScript file count and transfer size.
After load the probe waits up to five seconds for requests to settle, then for fonts and another 350 ms of paint time.
“Still loading” counts pairs where requests never settled in that window. Inspect those samples before relying on their
LCP or bytes. Measure late updates such as filtered results separately.

Use `--runs 3` for a shorter run, or `--json` to keep every sample. The default profile uses the current network.
`--profile desktop` adds 60 ms latency at 10 Mbps down, 4 Mbps up. `--profile phone` uses a 390 by 844 viewport at 2×,
140 ms latency, 2 Mbps down and 0.8 Mbps up. Both profiles affect the browser only. Run from each region of interest
to measure its edge cache.

### The production build and regional cache

After `npm run build` in an exported project, `.svelte-kit/site-performance.json` lists the prebuilt pages, raw HTML
bytes, module preload counts, static files and remaining server routes. An `auto` route can have both prebuilt paths
and a server fallback. Keep the report as a private build artifact. Use only a report from your own build.

To warm a **public** deployment, run the following from a runner near your visitors after deploying that exact build.
Pass the origin alone, even for a site in a subfolder. The report contains the mount path.

```sh
node scripts/perf/website.mjs --warm path/to/.svelte-kit/site-performance.json https://example.org
```

This optional command verifies `_app/version.json`, samples up to five addresses and stops if at least three were sampled
and every one hit the cache. Otherwise it fetches the rest once with four requests at a time. It follows no redirects,
sends no cookies, and skips the server route list. The files include prerendered responses, immutable chunks and fonts,
and local picture candidates from the prebuilt HTML. A large site can use substantial bandwidth. Leave this off on
password-protected sites. Use the regular probe to check a representative page and asset afterwards. A 200 response
alone cannot establish a cache hit. Running the command on one machine only exercises its own route to the host.

## What a run does

For `--scenario launch --fixture fresh` every iteration gets a new home and profile. The app skips the checkout's
test themes just as on a new install. There is no project, website tools install or warm-up. The automated app stays
offline. This mode runs alone. The steps below describe project fixtures.

1. **Fixtures.** `small` is a new project from the Business starter; `large` is that starter grown to 50 pages, 500
   published posts, 300 library images and 30 project components (`fixtures.ts`). Both are built deterministically (seeded
   IDs, constant dates, images drawn uncompressed), so a fixture's hash only changes when the fixture or the document
   format does. Each is written once per fixture hash, starter template and platform under `.tmp/perf/fixtures/`, then
   opened once in the app, which installs its website tools as for a new project (the first time needs the network).
2. **Warm-up.** For each fixture the project is copied into the run's folder and opened in a fresh profile, untimed,
   then opened again. That trusts it, lists it in Recent projects, and has run the editor's scripts twice: Chromium
   notes a script the first time it runs and keeps its compiled code the second, so every launch and open after that
   reuses it, as a person's do (the preview's server takes a new port each launch, so its scripts are not cached by
   address). What the warm-up leaves (the project, the preview tools' caches in its
   `node_modules`, and the profile) is put back before every iteration, so each iteration starts from the same files.
   The profile's shared website tools and native binaries are restored like the project. Files whose bytes and modes
   still match stay in place, including hard links. Copying a native binary gives it a new identity and makes macOS
   check it again on the next launch. Results record this as `toolsInPlace` and cannot be compared across protocols.
   A fixture whose preparation or warm-up fails has its cases reported as failed, and the other fixtures are still
   measured. Each launch ends with a sweep of every process it started, checked against the identity read at launch.
   A launch that will not start, or a process that will not end, stops the run: the result is still written, with
   what was not measured reported as failed.
3. **Iterations.** Each is a fresh launch of the built app, headless (no window shown, no focus taken), with
   `SITEORIGIN_PERF_FILE` naming the iteration's trace file. The scenarios asked for run in one launch, in order, each
   after the one it follows (`launch` → `open` → `edit`), so `--scenario edit` costs the same as all three and reports
   only `edit`. A scenario whose actions or check fail stops the chain (the ones after it say why); one whose trace only
   lacks a mark fails on its own. Scenarios that follow the same one run one after the other, so the later one starts
   from what the earlier left. Opening waits until the project's files are 3.5 s old: freshly copied files are read in
   full, a person's are not (`ProjectSession.settleMs`). After a scenario's job is done the runner waits `--settle` ms
   before ending it, so work it set off (a reload the file watcher starts 400 ms after a save) is counted. Each scenario
   has five minutes, and the warm-up fifteen.
4. **Result.** One JSON file: the build (the commit the app stamped into itself, the checkout's HEAD and whether it was
   dirty, a fingerprint of `out/`), the machine, the config, and per case (scenario × fixture) every iteration's metrics
   with its trace file, and, when every iteration passed, the median, min, max and MAD of each metric. The run prints the
   same as a table per case and warns when the build is not of the checkout's HEAD.

`launch` here is a fresh process on a profile that has opened the project twice before, so Chromium's code cache is warm: the
everyday launch. `--cold` removes Chromium's caches, including Node's main-process compile cache in `Code Cache`,
from the profile before every iteration, so both scripts compile afresh, as on the first launch after an update (the OS file cache stays warm either way). `--second` removes
them too, then launches the app once and opens the fixture, untimed, and puts the project back: the iteration is the
second launch after an update that changed the editor's scripts, the first having opened a project (one that only showed
Welcome would leave the editor's own chunk never run), and finds only what Chromium kept of the code that launch ran. Cold, second and warm
are different metrics: never compare one with another; the result records which it is.

## Scenarios and their metrics

Every scenario checks on every iteration that the feature did its job; a check that fails, or a mark the metrics need
that is missing from the trace, fails the iteration with its stage and reason, and a case with any failed iteration is
reported as **FAILED**, with no timings at all. A run cannot get faster by doing less.

**`launch`** starts the app to an interactive Welcome screen. A recent card must open the fixture's exact folder.
A missing project can have an enabled card that opens a folder picker. On `fresh`, Welcome must show the first-run
introduction with no recent cards and no installed or refused themes. New project is visible
and enabled, no project is open, no window was shown. **`launch.welcomeReady`** runs from process creation to the latest
of `readyToShow`, `firstInteractive` and `recentsShown` in each iteration. The last of these means the empty list resolved
on a fresh install. This includes the first frame Electron needs to show the window. It does not wait for unrelated
catalogue work. The predicate still waits for the catalogue. Other times from `launch.processStart` (when the OS created
the process) include `mainLoaded` (every static import of the main entry evaluated), `appReady`,
`windowCreated`, `readyToShow`, `firstRender` (the editor's first React commit), `firstInteractive` (Welcome listening
for commands), `recentsShown`. The individual stretches are `importMain` (boot's import of the main module through evaluation),
`setup` (app ready to the window constructor), `createWindow` (the constructor) and `loadPacks` (verification).
The editor's page and script: `pageStart` (its navigation), `pageParsed` (its HTML
parsed), `scriptStart` (the first line of its script running), `scriptEvaluated` (every module the script imports up
front evaluated), `catalogueReceived` (the theme catalogue registered); `scriptCompile` (`pageParsed` to `scriptStart`: the
script's load and compile) and `scriptEvaluate` (`scriptStart` to `scriptEvaluated`). From the window being created:
`windowToFirstRender` and `windowToWelcome` (to an interactive Welcome that lists its recent projects, the later of
`firstInteractive` and `recentsShown`). Run it warm, `--second` and `--cold` for an everyday, a second and a first
launch's compile. The report counts files read and hashed before the window was created, files hashed during
pack loading and React commits until recents show. It measures the longest main-process stall through `welcomeReady`.

**`themes66`**, **`themes1000`**, **`themes10000`** (after `launch`, run one at a time with `--fixture small`, no project
opens). A signed fixture with 66 designs in 14 themes, 1,000 in 100 or 10,000 in 1,000, with a distinct 640 by 400 PNG
cover per kit, replaces the catalogue in each measured launch. No bundled themes. The fixture hash includes the
listings and picture digests. These measure a gallery of that size, leaving out network time and the extra metadata
of a release with whole-page renders, multiple picture widths and archived versions. From Home, choose Browse themes,
jump to the bottom, paste `cafe waterfront` (only the last design has both the accented name and tag), then clear the
search. Each step times the event to the first animation frame with the expected count and the right card's loaded
cover inside the pane (`themes.open`, `.jump`, `.search`, `.clear`). Checks the names at both ends, the single search
match and the restored list. Counts the mounted cards at open, jump and clear, and after settling on open, the images
in the grid and requests to main since launch (including Home, which shares the cache). Also the longest main stall.

**`open`**: open the fixture from its card on Welcome, to the canvas bridge reporting the home page ready to edit.
Checks: the project opened writable, from the fixture's folder, with its pages, posts, images, project components and
home page, and the home hero's heading in the preview. Times from `open.requested` (the click): `controller` (the open
call), `session` and its phases `session.formatCheck` (the scan for a newer format), `.lock`, `.prepare` (the fence's
claim, the ownership check and the local folders made and flushed), `.recover`, `.read`, `.localState`, `.validate`;
`publish` (the open's publication, generated files checked and written, inside `session` or after it, before the canvas
is ready), `generate` (its two generator runs), `sweep` (the open's sweep of history blobs and unused assets, wherever
it runs until the scenario ends), `attach`, `assetCheck`, `startRuntime` (spans); `firstSnapshotSent`, `editorEvaluated`
(the editor's code, which the click asks for, loaded and every module of it evaluated), `editorShown`,
`keptPageShown` (the page as it last rendered, kept from the fixture's last opening, drawn in the canvas while the
preview starts: the warm-up's opens keep it, and each iteration's copy of the project leaves the files it was made from
as they were), `runtimeForked`, `runtimeReady` and `canvasReady` (the headline). The preview's start, from the marks of the preview process that served
the page the canvas reported ready: `runtimeStarted` (the worker given its start), `runtimeViteLoaded`,
`runtimeServerCreated`, `runtimeReady` (listening), `runtimeFirstRequest` and `runtimeFirstResponse` (the first page a
browser asked for that was answered, when it was asked for and when the answer had gone), with the stretches
`forkToListen`, `listenToFirstResponse`, `firstResponseToCanvasReady`, and `editorToCanvasReady` (what the author
watches as the page outlined on the canvas, from the editor showing to the page ready; the outline itself shows from
`open.requested`). Counts: what the editor's first snapshot waited for (`generationsBeforeSnapshot`,
`sweepsBeforeSnapshot`, `assetChecksBeforeSnapshot`: those that ended before it was sent); files read and hashed,
document files read, durable writes and fsyncs (everything the main process counted from the scenario's start to its
end, so work moved later is still counted), the publication's files read, hashed and written, its
synchronous filesystem calls, path stats and bytes hashed, `project:changed` sends and their bytes until the canvas is ready, `reloadFromDisk` calls, React commits; the longest
main-process stall.

With `--lead <ms>`, the pointer rests on the card that long before the click, as a person's does (#1767): pointing at a
recent project starts its preview, and the open takes that server over. Everything is still timed from the click, so
`canvasReady` is what the author waits for after clicking; the preview's phases are searched for from the pointing
(`open.pointed`), so one that came before the click is negative. `lead` is the time from the pointing to the click, and
`warmTaken` (1 or 0) says whether the server the canvas loaded its page from was forked before the click. Without a lead
the card is clicked straight away, as the Open dialog or Enter pressed at once opens a project: no preview starts before
the click. Results with different leads are never compared with each other.

**`openPage`** repeats the same click and checks as `open` through to the editor accepting picks on the live home
page, whether the saved picture was available or the editor showed an outline. Run it alone or with `launch`.
It reports the same `open.*` metrics except that in place of requiring `keptPageShown`, it counts openings without
the picture (`withoutPicture`, 0 or 1 per iteration), times the first view of the page (`firstPageShown`, the picture
when available, otherwise the live page) and requires `pageReady` after `canvasReady` for that same home page in
Edit mode. The picture must be gone. Use `open` to require the picture on every iteration.

**`edit`**: change the home hero's Heading in the Inspector, to the preview showing it. Checks: the project moved exactly
one revision, the page's document on disk holds the new heading, the preview shows it. Times from `edit.requested` (the
editor sending the edit): `apply` (the whole edit in the main process, queue included), `sessionApply`,
`validateOperations`, `applyOperations`, `validate` (the saving checks), `generate` (both variants), `generateCheck`
(the part of both generations the generation cache spent finding which files' inputs are unchanged,
`session.generateCheck`, with two counts: `generateLooked`, the things files read that it looked up in the new state,
each once a state, and `generateDerived`, the derived values among them it worked out), `changedDocs` (every document serialized and compared with its last text to find what the
edit changed, `session.changedDocs`), `persist`, `publish`, `holdWait` (the save's wait for the preview to hold its hot
updates, `runtime.hold`, which includes the page catching up with the save before) (spans); `hmrRelease`, `changed`, `snapshotSent`, `snapshotReceived`, `rendererCommit`, `previewPublished`
and `previewApplied` (the headline); the save's files on their way to the page in its stretches, `releaseToHanded`
(the watcher reporting the batch's files to the publication gate, which hands them to Vite: `runtime.release` to
`runtime.gateHanded`), `handedToSent` (Vite working out their update, to `runtime.gateSent`), `sentToPublished` (the
revision sent after it) and `publishedToApplied` (the page fetching and applying it); the change reaching the editor in its stretches, `changedToSent` (`session.changed` to
`controller.snapshotSent`: the main process putting the editor's copy together and sending it), `sentToReceived` (IPC
carrying it to the editor's handler) and `receivedToCommit` (the editor taking it in, to React's commit showing it).
Counts: `docsCopied` (the
canonical documents of the new state that are not the very objects of the one before, `apply.docsCopied`),
`docsSerialized` (`docs.serialized`), durable writes, fsyncs, file writes, synchronous filesystem calls, path
stats and bytes hashed in the edit; the publication's files read, hashed and written, its bytes hashed, durable writes,
fsyncs, synchronous filesystem calls and path stats (`publish…`); `project:changed` sends and bytes, `reloadFromDisk`
calls and React commits until the scenario ends, and the editor's walks of every collection entry for the site's addresses
(`siteEntryWalks`, shared/collections.ts `siteEntries`: work that follows the project's size) from the edit being sent to the
scenario's end; over the same stretch, what the editor did besides committing (`rendererWork`): the components React
rendered (`rendererRenders`), the store's updates and the selectors they ran (`storeUpdates`, `selectorRuns`), and its
walks over the whole project, each a count: every search of all the project's trees for one component's placements and
the nodes it read (`instancesOf`, `instancesOfNodes`, engine/tree.ts), the SEO overview (`seoOverviews`), and the walks
`perfTimed` times (lib/perf.ts), each with its time: the starter's sample contact details the website shows
(`sampleContactWalks`, `sampleContactMs`, and `sampleContactFields`, the content fields it read), the header notices shown past their end date (`headerNoticeWalks`,
`headerNoticeMs`), the image library's labels (`assetLabelWalks`, `assetLabelMs`), the site
styles' uses (`tokenUseWalks`, `tokenUseMs`) and the SEO view's list (`seoDocumentWalks`, `seoDocumentMs`), those
times added up (`walkMs`); the sweeps of history blobs and unused assets (`session.sweep`) the
edit waited on before `changed` (`sweepsAwaited`, their time `sweepAwaited`) and all of them until the scenario ends
(`sweeps`), so a sweep moved later is still seen; the longest main-process stall. What the preview's server did from the
scenario's start to its end (counted in the worker, `src/runtime/publication-gate.ts`, `worker.ts` and `dev-plugin.ts`,
and added to the main process's counters as `preview.…`): `previewWatchEvents` (the watcher's add, change and unlink
events), `previewTmpEvents` (atomic writes matching `.<hex>.tmp` or `.so-<publisher>-<hex>.tmp`), `previewSettleTimeouts` (a released batch
waiting out a file the watcher never reported), `previewCollectTimeouts` (a batch whose updates were not gathered in
time, shown by reloading the page), `previewUpdates` and `previewFullReloads` (what the page was sent),
`previewOutsideHashes` (project files hashed to see whether they were edited outside the app), `previewCatchUp` and
`previewCatchUpCapped` (the holds' wait for the page to show the save before, and the holds that waited it out). A build
that never counted the watcher's events fails rather than reporting none. What the edit spends checking and
deriving from the whole project: the batch's checks once it is applied (`batchChecks`, a span, and its parts
`batchSyncedEntries`, `batchItemStates`, `batchCollectionSources`, `batchDependencies`), and, each as a time and how many
times it was worked out (`…Runs`), the sweep of departed item styles after every operation (`itemStyles`), the save
gate's check of the new state (`saveCheck`), the snapshot's problems for Project Health (`diagnostics`), asset usage
(`assetUsages`), theme updates (`themeUpdates`) and saved versions' sizes (`versionsInfo`), from the edit to the
scenario's end (a check no longer worked out is 0 of both); `checks`, all of these added up; and the snapshots built
(`snapshotBuilds`, their time `snapshotBuild`).

**`editFullHistory`**: as `edit`, once History holds its limit of 100 steps, so the edit lets the oldest go. Before the
scenario starts (untimed), 100 edits of the hero's Heading are made through the editor's API, each a step of its own.
Checks: History held 100 applied steps before the edit, and after it still holds 100, the edit's step is the last
applied one and the oldest is gone; then the same as `edit`. The same metrics as `edit`, named `editFullHistory.*`.

**`editBranded`** (after `open`, and after every other scenario that edits the fixture's own copy): as `edit`, on a site
with a favicon of its own, in the save right after one that copied a theme font into the project. Before the scenario
starts (untimed), a 256-pixel PNG is written into `static/assets/`, added to the library and chosen as the favicon in one
change, until the home-screen icon drawn from it is on disk; then, once the picture's file is 3.5 s old (as a person's
favicon is, `ProjectSession.settleMs`), the heading font (`font.display`) is set to the theme's Lora, which the Business
starter does not use, so that save copies Lora's files in. Checks: all four icons (the three PNGs and `favicon.ico`)
were drawn from the favicon, the canvas showed the font change, and every Lora face the website's styles name was copied
in as the theme pack's own file; after the edit the site still has its favicon and none of those faces or icons
changed; then the same as `edit`. The same metrics as `edit`, named `editBranded.*`, and the favicon's reads and the
bytes of it hashed by the edit's publication (`publishFaviconReads`, `publishFaviconBytesHashed`), only from a build
that counted the favicon's reads before the edit (one that never counts them fails rather than reporting none).

**`history`** (after `open`, and after every other scenario that follows it but `editBranded` and `switch`, which inherit
the two saved versions and the History steps it leaves): take a step back and forward, and put a saved version back,
each to the preview showing it. Before the timed part: a version saved of the project as it is, the home hero's Heading changed through the editor's
API (one step of History), and the hero selected in Layers with the Inspector showing it. Then three windows, each from
its own phase mark to the next: `undo` (the toolbar's Undo), `redo` (its Redo), and `restore` (Restore in History's
Saved versions, opened and the version reviewed untimed). Checks: each moved the project exactly one revision, and the
project, the home page's document on disk and the preview hold the heading it should (the original after Undo and the
restore, the changed one after Redo), and so does the Inspector's Heading, which shows the editor's own copy; the restore kept
the work it replaced as a version of its own. Per window, named
`history.<window>.*`, by the revision it made: `changed`, `rendererCommit` and `previewApplied` from the window's start;
`changedToSent`, `sentToReceived` and `receivedToCommit` as in `edit`; `project:changed` sends and bytes over the window
(`snapshotsSent`, `snapshotBytes`, the version list's own updates included), React commits, `siteEntryWalks` and the
longest main-process stall.

**`keptEdits`** (after `open`): change the home hero's Heading in the Inspector 8 times, each once the canvas shows the
one before and the author has paused 3 s on it, then wait (up to 30 s) for the page as the edits left it to be pictured
for the project's next opening (#1766). The picture the opening itself asked for is done first (or 10 s pass), untimed.
Checks: each edit reached the canvas, the project and the home page's document on disk hold the last heading, and the
picture kept for the project (in the profile's `kept-pages`) is of the home page, of its document as it is on disk now,
with the bytes its record names. Counts: the pictures the editor asked for (`wants`, `kept.wants`), begun (`takes`, the
`kept.take` spans), photographed (`shots`, `kept.shots`), kept (`kept`, `kept.kept` marks) and found already current
(`found`, `kept.current`), and the hidden windows made (`windows`, `hiddenPage.windows`, every hidden page's window);
the files the takes looked at, read (the project's and the export inventory's reads), read in bytes and hashed
(`takeStats`, `takeReads`, `takeBytesRead`, `takeHashed`, from the takes' own `dc`), and the whole window's stats and
reads (`fileStats`, `filesRead`). Times: a take, its picture and one pass over the files (`take`, `shoot`, `inputs`,
medians) and all takes together (`takeTotal`); `lastKept`, from the last edit showing on the canvas to its picture kept;
`previewApplied`, the median edit from being sent to the canvas showing it; the main process's stalls (`mainStalls`,
`mainStallTotal`, `mainStallMax`).

**`keptEditsMemory`** (a memory scenario, after `launch`): opens the fixture as `memory` does, then makes `keptEdits`'s
edits with their pauses and waits for the last picture, with the same checks. Readings: `canvas` at rest before the
edits, the `keptEdits` peak over them (a picture's hidden window is a `thumbnails` process: it cannot take focus), and
`keptEdited` at rest after them.

**`editingResources`** (a memory scenario, after `open`): with the hero selected in the Inspector, leave the opening
4 s to settle, then measure CPU over 8 s without input and again over the eight edits and pauses of `keptEdits`,
including the final settle. The same checks apply, with a picture required for every revision. Each window
(`idle`, `editing`) reports CPU milliseconds for `main`, `editor` and `total` across Electron's processes. These are
differences of `app.getAppMetrics()` cumulative CPU seconds by process and creation time. A process new at the end
counts from zero. A missing counter, a process lost between readings or an editor that changes processes fails the run.
Helpers Electron does not list or that start and exit entirely between readings are outside this total. Elapsed times,
median edit to preview and picture capture times, longest main-process stall, pictures and windows are guards.
Only after both CPU windows, read the memory of _all_ processes at rest (`edited`, as in `memory`).

**`batch`** (after `open`): in the AI panel, in Edit mode limited to the home page (This page), ask for a change that the
scripted model (no live provider) makes as one `apply_operations` call of 30 operations, the most one call may carry:
`instance.setProp` on the home page's text properties in turn (each placement's string properties; one set twice keeps
its later text); then the model answers. Until the preview shows the hero's new heading and the request has ended.
Checks: the request was limited to the home page, the project moved exactly one revision and holds every text the batch
wrote, so does the home page's document on disk, the answer is in the log, and the canvas reported the revision
applied. Times from the request being sent: `beginRun` (the run's start, `session.beginRun`), `checks` (what the run
checks before handing the batch to the project: Developer mode's copies and the request's reach,
`agent.devModeCheck` and `agent.authorityCheck`), and in the batch's own `session.apply` (`sessionApply`):
`applyOperations`, `validate`, `generate`, `generateCheck` (with `generateLooked` and `generateDerived`, as in `edit`),
`changedDocs`, `persist`, `publish`; `runMarker` (the run's
recovery marker built at its start and with the batch, `session.runMarker`, its write left out) and `previewApplied`.
Counts: `runMarkers`, `runDocsHashed` (documents the markers hashed, `run.docsHashed`), `docsCopied`,
`docsSerialized`, durable writes and fsyncs in the apply; `project:changed` sends and their bytes over the whole run
(`snapshotsSent`, `snapshotBytes`: the run going busy and idle, and its change); the longest main-process stall until the preview shows it
(the run's compile before its first model call is in it).

**`edits`** (after `open`): change the home hero's Heading in the Inspector 20 times, each edit sent once the one
before it is saved and the file watch has gone off for that save (`controller.watchFired`, when the reload a save sets
off starts), or 5 s after the save when the system never tells of it (on a busy Mac it tells of a save a moment to
seconds late, or not at all, so a fixed delay would miss it); then change the home page's file outside the app as an
editor saves it (written beside it and renamed over it), saving it again every 15 s, up to 6 times, until the app takes
it. Checks: the edits moved the project exactly
20 revisions, the project and the page's document on disk hold the last heading, the preview shows it; then the outside
change moved it one more, the project holds the outside heading, the preview shows it, and it is the step Undo takes
back (`External change`). Over the edits, up to the outside change, which comes `--settle` ms after the last edit is
shown: `queueWait` (the median of the 19 edits sent after another, each its `controller.apply` less its
`session.apply`, matched by the revision it made: its wait for its turn), `queueWaitTotal` (all 20), `apply` and
`sessionApply` (medians), `sendGap` (the median time between two edits being sent), `watchFired` (times the watch went
off), `reloadFromDisk` (the calls) and `reloadUnchanged` (the reloads that read the project and found nothing changed,
`session.reloadUnchanged`), files read, documents read, files hashed, durable writes and fsyncs, `project:changed`
sends and bytes, React commits, the editor's work as in `edit` (`rendererRenders` … `walkMs`) and the longest
main-process stall; `holdWait` (the median of the 20 saves' `runtime.hold`), `holdWaitTotal` and `holdTimeouts` (holds
the preview did not answer within `HOLD_ACK_MS`); the preview's counts as in `edit` (`previewWatchEvents` and the rest);
`lastApplied` (the last edit, from being sent to the canvas showing it) and `revisionsShown` (how many of the 20
revisions the canvas showed). Then, from the watch going off for the outside
change (when the system tells of it is not the app's doing): `outsideSent` (its snapshot sent to the editor) and
`outsideApplied` (the canvas showing it), and `outsideReloads` (reloads until the scenario ends).

**`studioEdit`** (after `open`): a project component edited in Component Studio, to the studio's preview showing the
edit. Before the timed part (untimed): a managed component, `Benchmark card` (a heading showing a `heading` property, a
paragraph, and a placement of the theme's CTA banner, so its preview carries a code component as a real design does), is
made through the API and opened from the command menu's "Open Benchmark card in Component Studio", and its heading is
picked in the preview. Then two edits, each a step: `content` changes the Heading property's starting content in the
Inspector, `style` sets the heading's Typography alignment to Center. Checks, per step: the project moved exactly one
revision, the project and the component's document on disk hold the change, the preview's frame shows it (the heading's
text, its computed alignment), and the editor said the studio shows a preview prepared from that revision or a later
one (`studio.shown`, marked once the new frame's bridge reports the component on the page). Per step, named
`studioEdit.<step>.<metric>`, from `edit.requested`: `apply`, `changed`, `asked` (the studio asking for a preview of the
new revision, `studio.asked`), `prepareStart` (its request sent to the main process), `prepared` (the answer taken) and
`shown` (the headline); the stretches `askedToPrepareStart` (the wait before preparing), `prepareStartToPrepared` and
`preparedToShown` (the frame loading it). Until the step ends (`--settle` ms after it shows): `prepares`
(`componentPreview.prepare` spans) and their time `prepareMain`, `generate`, `write` (`componentPreview.write`),
`previewFiles` and `previewBytes` (the files the previews were made of, `componentPreview.files` and `.bytes`), `frames`
(frames loaded for a preview, `studio.frames`), the preview server's `modulesLoaded` (preview files it read for Vite to
compile, `runtime.previewModuleLoaded`), `pagesServed` and `pageAnswer` (a preview's page asked for to answered,
`runtime.previewPageAsked`/`Answered`); what the frame fetched from the edit on, read from it once the edit shows:
`requests`, `previewRequests` (the preview's own files and entry) and `cachedRequests` (answered from the browser's
cache); and the longest main-process stall until it shows.

**`switch`** (after `open`, and after every other scenario that follows it): with the fixture open, choose File > Open
Project… and answer its folder chooser (through the app's chooser fixtures) with a second copy of the fixture, trusted and
in Recent projects behind the first; to the canvas bridge reporting the second copy's home page ready to edit. The
runner prepares that copy only when `switch` is asked for: the warm-up opens it before the fixture's own copy, and both
are put back for every iteration. Checks: the first copy was locked before, the second copy opened writable with its
pages, posts, images, project components and home page, the home hero's heading is in the preview, the first copy's
preview process exited and its lock went (within 15 s), and the second copy is locked. Times from `open.requested`
(the editor asking to open): `controller`, `session` (the second copy's), `close` (the first copy's), `attach`,
`startRuntime` (spans); the preview's start as in `open` (`runtimeForked` … `runtimeFirstResponse` and the three
stretches), by the second copy's own preview process; `canvasReady` (the headline); `oldServerExited` (the first copy's
preview process gone, which the second's start need not wait for but which must always happen); the longest
main-process stall.

**`firstShow`** runs first after `open`, with Pages visible and the right side closed. Open Posts, Layers, Insert,
Components, Assets, Site settings, AI, Inspector, Site styles and finally SEO using their rail buttons. For each
click, the editor checks every animation frame until that panel's content has a layout in the visible view. The
time includes any layout this forces. Leave another 300 ms to count work started by the click and wait for Insert's
thumbnails to finish. Verify the project's own content, including the posts, home hero, library images and every
page in SEO. Reopen the panels outside the timed windows and check that their content, Insert's search and the Posts
list's scroll position survive. Scroll the list part of the way down on a fixture with posts.

`firstShow.<panel>.ms`, `.renders` (all React components) and `.rendererCommits` report the cost of making each panel
usable for the first time. `firstShow.totalMs` sums the ten waits. These costs matter when trading against memory at
open (#1042). Run `thumbs` in a separate launch from `firstShow`, `panels` and `panelsInUse` because all three load
Insert's thumbnails. The runner enforces this.

**`panels`** (after `open`): every panel of the sidebar and the dock shown once (untimed, Insert's thumbnails left to
finish), so each is built; then with the sidebar closed and the dock on Site styles, so every other panel is hidden,
click the home hero on the canvas; then show the Inspector and change the hero's Heading there. Checks: every sidebar
view and dock panel is in the page before, and the same elements after (hidden, not unmounted or replaced), the canvas's selection toolbar names
the hero after the click, the Inspector names it the moment it is shown again, the edit moved exactly one revision with
the new heading in the project, on disk and in the preview, and Layers, shown again afterwards, has the hero selected at
once. Times: `click.commit` (the canvas reporting the click to the commit that shows the selection) and `edit.commit`
(the editor receiving the edited project to the commit that shows it), with `edit.rendererCommit` from the edit being
sent. Per panel, in the click's window and in the edit's: `renders.<panel>` (its components React rendered) and
`renderMs.<panel>` (React's time rendering it, in the updates its probes render in: every store update and every
render of what holds it; a render of the panel's own state alone is counted but not timed), with `hiddenRenders` and `hiddenRenderMs`, their sums over the panels not
shown in that window (all but Site styles for the click, all but the Inspector for the edit), `renders` (every component
rendered) and React commits. There are eight sidebar views, the post writer, SEO and Site settings over the canvas, the AI column
and the two dock panels. Showing the Inspector between the two windows is in neither.

**`panelsInUse`** (after `open`): as `panels`, with the panels it leaves out of use each holding work. Before the timed
part: the scripted model connected as a local provider (no live provider; nothing is sent to it) and the window reloaded
to take it, every panel shown once as in `panels`, the AI panel in Edit mode offering its starters, a post (the fixture's first, or one made for it when the
fixture has none) opened in the writer from Posts and chosen in the SEO view, then every sidebar view hidden (the SEO
view's rail button pressed again), so the writer and the SEO view are put away holding the post, and the dock on
Site styles, so the AI panel is hidden too. Then the same click and edit as `panels`. Checks: as `panels` (Layers
aside), and the writer's title field and the SEO view's document stay the same elements; afterwards the AI panel, shown
again, offers starters about the hero the click selected, and with the post renamed while both are hidden, the SEO view
and then the writer, each shown again, have the new title at once. The same metrics as `panels`, named
`panelsInUse.*`, and per window the work over the whole site that panels did as they rendered: `seoOverviews` (the
SEO overview worked out, `seo.overviews`), `seoRoutes` (the website read for an entry's address, `seo.routes`) and
`chatStarters` (the AI panel's starters worked out, `chat.starters`).

**`layers`** (after `open`): two pages made for it in one change each before the timed part, of 300 and 1,000 layers:
sections of 25 (a container holding a container with a heading, a paragraph and a row of four cards, each card a heading,
a paragraph and a button in a stack of its own, six deep), the second section's inner container hidden at every size and
the fourth's first card on phones. Each page is opened from Pages, with Layers shown and every branch in it opened; then
7 rows across the page, at every depth, are clicked in turn (each scrolled into view and pointed at first, untimed),
the arrow keys step 7 rows down from the last, and the eye of a section's row hides it at every size and then shows
it again. Each of those is a sample with a window of its own, which stays open 300 ms after the change is shown; a window
a reload from disk or another snapshot lands in is done again from where it started (up to five times), and the last
attempt is measured. Checks, after every sample: Layers lists every layer of the page in order with no branch closed,
the row clicked or stepped to is the one selection, exactly its containers are marked as holding it, exactly the hidden
section's rows (and the section the eye hid) are dimmed as hidden in the desktop preview, those a layer above hides
saying so, keyboard focus is on the selected row before each step, and the project hides the section after the first
edit and not after the second. Per page (`layers.at300.*`, `layers.at1000.*`) and kind (`click`, `key`, `edit`), medians of
the samples: `commitMs` (for a click or key, from the event, as the page timed it, to the commit that shows the
selection; for an edit, from the editor receiving the edited project to the commit that shows it), `paintMs` (clicks and
keys: from the event to the end of the first frame painted after it), `layersMs` (React's time in Layers), and the
counts `rowRenders` (Layers rows rendered), `layersRenders` (every component rendered in Layers), `renders`, `commits`,
`findParent` and `subtreeIds` (the editor's calls of each tree scan), over the window; and `rows`, the rows Layers listed
(the shared header's and footer's too). A listener the scenario puts in the editor's page, ahead of the editor's own,
marks each click and arrow key in Layers when it happened (`layers.input`, from the event's time) and the end of the
first frame after it (`layers.painted`). The fixture's own pages are not what is measured, so `--fixture small` is
enough: Layers lists one page.

**`chat`**: in the AI panel, in a conversation of 6 messages and then in one of 100, type a 66-character question one
key at a time and stream a long Markdown answer to it (about 2,200 characters, 4 at a time every 8 ms, from the scripted
model server in native tool mode: no live provider). The conversations' earlier turns are seeded into the project's
chat folder before the timed part, which the app does not watch, and opened from the conversation switcher. Checks: the
composer holds what was typed, the answer's first sentence, one from its middle and one near its end are each on screen
while the run is still going and before its last sentence, its last is there once it ends, the log shows both new
messages, the composer is empty, and the conversation saved to disk holds its earlier messages, the request as typed and
the answer whole, the same two messages the log shows. Every key typed has its span, and the editor handled every event
main sent, or the iteration fails. Per conversation (`chat.at6.*`, `chat.at100.*`): `keyMs` (median `chat.keystroke` span:
one keystroke's update with the React render and commit it sets off), `keystrokes`, and the React commits, message
renders and text parses while typing (`keyCommits`, `keyMessageRenders`, `keyTextParses`); for the reply, the
`ai:event` sends and their bytes (`events`, `eventBytes`), `eventsHandled`, `eventMs` (median `chat.aiEvent` span, the
same for one event) and `eventMsTotal`, `replyMs` (until the editor handled the reply's last event), the commits,
message renders and text parses while it streamed (`streamCommits`, `streamMessageRenders`, `streamTextParses`), the
characters of it read into blocks and the blocks drawn (`streamTextParsedChars`, `streamTextBlockRenders`), and
the longest main-process stall. For both windows, typing (`key…`) and the reply's (`stream…`, to the scenario's settle
after it), every component React rendered (`keyRenders`, `streamRenders`) and the editor page's own work as Chromium
counts it (CDP `Performance.getMetrics`, in thread time): `…Layouts` and `…LayoutMs`, `…Styles` and `…StyleMs` (style
recalculations), `…ScriptMs` and `…TaskMs` (every task on its main thread), so work moved out of the spans, a layout
left to the next frame, is still counted. They include the scenario's own checks of the page while it streams.

**`aiEdit`**: in the AI panel, with the home hero selected in Layers and the composer in Edit mode, ask twice for its
Heading to change (`first`, after the project opened, and `second`, with nothing changed since the first ended), the
scripted model (constrained JSON, no live provider) changing it with one tool call and finishing each time. Checks: each
request took the scripted model's two turns and named the hero to it, ended completed with the build's check passed and
none failed, and left the new heading in the project, on disk and in the preview; every build check in the request
looked at every Svelte file the website has (`compile.files`), whether it compiled it again or not, and the checks after
the change compiled every Svelte file it changed both ways at least (`compile.svelte`), so none passed on an outcome
from before it. Per request
(`aiEdit.first.*`, `aiEdit.second.*`), from main receiving it (`ai.send`): `toModel` (to the first model turn,
`ai.modelRequest`), in its phases `toAdapter` (the model's adapter prepared), `toCompile` (the run set up: the project
taken), `startCompile` (the starting build, an `ai.compile` span) and `compileToModel` (the request put together); the
starting build's Svelte files and compiles (`startFiles`, `startCompiled`), the build checks after the first model turn
(`checkCompile`, `checkCompiled`), the build checks in all (`compiles`), the model turns, `runMs` (to the run ending,
`ai.runEnd`) and the longest main-process stall in the run.

**`ai`** (after `open`): in the AI panel, in Edit mode with Whole site chosen, ask the scripted model server (native tool
mode: no live provider) for a site-wide change. Its first response asks for `read_page` and `inspect_layout` (desktop)
of each page it edits at once; its second is one `apply_operations` batch: the brand colour (`token.set`, which every
page shows) and, on each of the first three pages with a Heading, its first section repeated and that Heading changed;
its third is the answer. The request names up to four more pages, which the preview check samples for the colour: on
`small` the three starter pages are all edited and none named, on `large` three are edited and four named. Checks: the
run completed, its result names no check that could not run, the model was asked exactly three times, the project
moved one revision, holds the colour and each new heading, and so does each document on disk, the canvas preview shows
the home page's new heading, every measurement the run made answered, each phase made the measurements it should (the
reads' turn each edited page at desktop width, the baselines each edited page at phone width and each named page at
both, the finish every page edited or named), and none made after the change answered before the preview published it
(`runtime.published`). A page loaded before the change is missing the repeated section, which the editor's own check
of a measured page catches. Times from the run's span (`ai.run`): `runMs`, `replyMs` (from the request). Per measurement (main's
`ai.inspect` span, matched to its loads in main's hidden windows by request): `measurements`, split by where they were made
(`toolMeasurements`, `baselineMeasurements` before the batch landed, `finalMeasurements` in the finish), `retries`
(a second load of a page that looked behind); `settleMs` (to the first load: any wait for the preview and for a window to load the
page in), `loadMs` (the frame set going to the page saying it is ready), `measureMs` (ready to answered), and in
that the page's waits for its images, fonts and a frame (`waitImagesMs`, `waitFontsMs`, `waitFrameMs`), each a median,
and their totals; `measureMsSum` (the measurements added up), `measureWallMs` (the time at least one was under way) and
`measureShare` (that, as a share of `runMs`); `baselinesMs` and `finalCheckMs` (spans); and the turn of reads:
`readTurnMs` (its span), `readTurnCalls` and `readTurnCallMsSum` (its calls added up); the longest main-process stall.

**`export`**: export the website as a folder from the Export dialog: open it, choose Website files, pick a folder (the
chooser answered through the driver), until the dialog says what it exported. **`exportAgain`** follows it and does the
same once more with nothing changed, into a second folder. Checks: the dialog says it exported the fixture's pages and
entries, the export is listed as a new website folder in the chosen place, made from the revision it started on, and
the folder holds a page for every page and entry, the home hero's heading, and nothing of the editor's (no editor
markup in its HTML or scripts, no `node_modules`, `.siteorigin` or `.svelte-kit`). Times: `total` (the main process's
whole export, `controller.exportStatic`), `stage` (the site's icons and the snapshot), `lockHeld` (the snapshot taken
under the writer lock, while no edit can land), `assets` (the checks and asset passes on the staged copy, from the
snapshot to setting up the tools), `linkTools` (external installation) or `copyTools` (local installation),
`build` (the production build), `verify` (the built site's pages, scripts
and images checked again), `publish` (the folder put in place), `finish` (the export recorded and its preview started)
and `cleanup` (the staging folder removed). Counts: files and bytes the export read in the main process (`filesRead`,
`bytesRead`; copies are not reads), the same under the lock (`lockFilesRead`, `lockBytesRead`), file writes, the
files and links it copied (`filesCopied`) and of those the website tools' (`toolsCopied`, zero for a link), the
library's files and bytes beside them, and the files and bytes of the exported folder; the longest main-process stall.
The fixture has no drafts, and only the folder format is measured. Within `verify`, `browser` times opening the
built pages. An incomplete check fails the run. The completed check count (`pagesChecked`) must match the number
of pages in the project, including entries and archive pages.

**`publish`** (after `open`): publish the website to a fake Netlify from the toolbar's one-click Publish (#2650), to the
popover saying it is live. Before the timed part the fake host is put in the provider's place through the hosting test
hook (`src/main/hosting/test-hook.ts`; never a live provider), connected, chosen as the project's static site and its
address set as the Public URL. The fake asks for, and reads through `DeployFile.read` as an upload does, only the
contents it does not have yet, by SHA-1 as Netlify does; it answers which deployment it serves and the visitor check
of a static Netlify site. **`publishAgain`** follows it and publishes again from the Publish dialog (Publish to web,
Publish again) with nothing changed: the website builds the same as what the host serves, so nothing is sent (#2651).
Checks: the publish ends live (`publish`) or up to date (`publishAgain`), the host was given a page for every page and
entry, `publish` made one deployment, read files of the website and got the home hero's heading, and the toolbar says
the site is live; `publishAgain` made no deployment, read nothing and asked the host what it serves. Times: `total`
(`controller.hostingPublish`), `stage`, `build` (as `export`'s), `verify` (from the build to the listing), `list`
(every file of the built website read, hashed and searched for the user's secrets, `hosting.list`), `unchanged` (the
comparison with the last publish and the host, `hosting.unchanged`) and, for `publish`, `upload` (`hosting.upload`).
Counts: files listed, what the listing read (`filesRead`, `bytesRead`), hashed (`bytesHashed`) and searched for
secrets (`bytesSearched`, unpacked precompressed files included), what the upload read again (`uploadReads`,
`uploadBytes`), the pages opened in a browser before it goes out (`pagesChecked`, with `browserCheck` its time, when it ran), the files and bytes the host was given; the longest main-process stall during the publish and during
the listing (`listStallMax`).

**`publishStatus`** (after `publishAgain`): whether the published project's live site is up to date (#2649), as it is
read while the author works: the editor window brought to the front 10 times (Electron's focus event, emitted on the
window: a headless window never takes focus), each once the last read has ended. Checks: each focus read the
publishing state once, the toolbar says the site is live throughout, and a public file then added outside the app
shows as a change to publish. Times: `read` and `authored` (medians of `publishing.read` and of its look at the
hand-written files, `publishing.authored`). Counts per read: files listed (`filesListedPerRead`), stats
(`statsPerRead`), files and bytes hashed; and the stats and files read of the whole scenario, the generated files'
own check on focus (#2237) among them; the longest main-process stall.

**`import`** (after `open`): in Assets, Add images, with the chooser answered (through the driver) by 20 photographs of
12 megapixels drawn by `photos.ts` (4032 × 3024 JPEGs of about 3.2 MB with a Display P3 profile, every fourth turned by
its EXIF orientation, every fifth carrying an author and copyright; made once per machine under `.tmp/perf/photos/`), and
the import review confirmed as it opens, which adds each as a web-sized copy; until every photo is in the library with
all its copies. Checks: the review offers all 20 a web-sized copy, 20 images arrive, each a 2560-pixel JPEG turned
upright, with JPEG copies at each smaller width, WebP at those and its full width and AVIF the same or none, every file
on disk the size and format its record says, the credited photos' WebP and AVIF copies carrying their credits, each
original and its smallest copy loading from the preview, and Assets saying it added 20 images (watched for from the
confirmation on, as it says so for a few seconds, which can be before the copies are made). Times from
`import.requested` (the editor sending the confirmed import): `total` (to the commit showing every photo with all its
copies), `firstShown` (to the first commit showing any), `main` (`controller.importAssets`), `apply` (the import's first
change, the one that adds them) and `applies` (every change in `controller.importAssets`), `review`
(`controller.reviewImport`, before the request); per photo (medians): `image.ms` (its time in the main process),
`image.webMs`, `image.webDecodeMs`, `image.webCopyMs` (its web-sized copy in the media worker: the whole request, its
decodes, its resize and encode) and `image.copiesMs`, `image.copiesDecodeMs`, `image.jpegMs`, `image.webpMs`,
`image.avifMs` (its responsive copies: the whole request, its decodes, and each format's pipelines added up). The worker
reports each request it answers (`media.request`, with `stats` asked for only when marks are on): `workerRequests`,
`decodes` (pixel decodes of an encoded picture), `encodes`, `workerCpuMs` (CPU each worker used, every thread, from the first
request it was given to the last it answered, added up over the workers: divided by
`total`, the cores the import kept busy), `workers` and `workerPeakRss` (each worker's peak resident memory, added up).
Counts: file writes, durable writes and fsyncs in the import, the snapshots sent to the editor and their bytes
(`snapshotsSent`, `snapshotBytes`), `images` and `variants` added; the longest main-process stall.

**`importOriginals`** and **`importHeic`** (after `open`) add the same 20 photos another way, each with the same
checks and metrics named after it (`importOriginals.total`, …). `importOriginals` unticks every web-sized copy in the
review, one by one, before confirming it, so each 12-megapixel original is kept as it is and its copies are made from
it: each image is the very file chosen, 4032 × 3024 (3024 × 4032 turned upright), with JPEG copies at each smaller
width and WebP and AVIF at those and its full width; the worker makes no web-sized copies, so there are no `image.web…`
metrics. `importHeic` imports the photos as HEIC files, converted from the JPEGs once per machine by macOS's own
encoder (`sips`, which turns their pixels upright and keeps their credits; `photos.ts` `scenarioHeicPhotos`): the review
lists all 20 to be converted, and each arrives as a 2560-pixel JPEG web-sized copy, as `import`'s do, by way of the
system's decoder (`sips`, into a TIFF the worker reads). It runs only on macOS.

**`cmdk`** runs after `open` with all overlays closed. Open the command menu with the shortcut and type "contact"
one key every 100 ms. The focused search must hold the full query, with a page, Contact details, Page introduction,
FAQ and five text matches in the results. In a fresh menu, enter the whole query at once and check the same rows in
the same order. Also search for "home" to exercise a full six sections alongside five text matches and a page.
Only the first search is timed. The opening times start at `cmdk.requested` when the shortcut is taken.
`openMs` (to the menu's first commit, `cmdk.shown`) and `openPaintMs` (to the frame after it, `cmdk.painted`); per key,
`keyMs` (median `cmdk.keystroke` span: the key's update with the React render and commit it sets off) and `keyMsTotal`,
`resultsMs` (median, from a key to the commit listing its search's results, `cmdk.results`, which may come after the
key's own, since the project worker searches the site's content) and `lastResultsMs` (the same for the last key). Counts:
`keystrokes`, `supersededKeys` (keys whose search was given up for the next key's before it was listed), the rows and content rows the whole
search lists (`rows`, `contentRows`), the React commits and component renders while typing (`typeCommits`,
`typeRenders`), and from the frame watch over the typing `type.frames`, `type.droppedFrames`, `type.longestFrameMs`,
`type.longTasks` and `type.longTaskMs`.

**`pageSwitch`** (after `open`): in the Pages panel, click a page's row, the pointer resting on it 300 ms first, to the
canvas reporting that page ready to edit; the first two pages after home in the site's page order, each opened for the
first time in this launch (`cold`: its route not yet compiled by the preview), then each again (`warm`), 1 s apart.
Checks, per switch: the canvas reported the page ready to edit, the row is the one chosen in the list, the preview is at
the page's address with its first heading shown and in Edit. Times from `pages.rowClicked`, the mean of the two switches
of each kind (`pageSwitch.cold.*`, `pageSwitch.warm.*`): `total` (to `canvas.pageReady`, the canvas's frame ready for
the page however it arrived, loaded in full or in place), `hold` (the click to the page chosen: the Pages list waits to
tell a click from a double click), `fromSelect` (the page chosen to ready: what choosing it any other way, from the command menu or the
toolbar, costs), `select` (the `page.select` span: choosing it with the React work it sets off),
`ask` (from choosing to the canvas asking for the page, `canvas.pageAsked`), `routeReady` (from asking to sending the
frame there, `canvas.pageNavigate`: main's `previewRouteReady`, made of `routePublished`, the wait for the revision's
publication, and `routeServed`, the page fetched from the preview until it serves), and `load` (from sending the frame
to the page ready); `mainStallMax` is the longest main-process stall of either. Counts, totals over the two switches of
each kind: `documentLoads` (pages the frame loaded in full, `canvas.ready`), `readyRequests` (requests
`previewRouteReady` made of the preview), `rendererCommits`, `renders` (components rendered) and `selectorRuns`.

**`posts`** runs after `open` on `large`. Start with all 500 entries ordered newest first in the main content list.
Edit the home page while that list is mounted. Type "number 12" into search with 100 ms between keys and verify the
11 matching entries. Check title order and restore newest first. Open entry 499 in the writer and append " and a
little more" to its text. Verify the focused writer holds the whole change before autosave, that the change is saved
only once and that the final text agrees on disk. The five windows are `edit`, `find`, `sort`, `type` and `save`.

**`assets`** (after `open`, on `large` alone): in Assets, with the library at the fixture's 300 images (`at300`) and
then at 1,000 (`at1000`: 700 more drawn as the fixture's are, written into the project and added as one change through
the editor's API, untimed, then left until nothing reloads for 3 s): show the grid by its rail button from Pages; make
an edit elsewhere (the home hero's Heading, through the editor's API) with it shown; scroll it with the wheel from its
top to its end, 400 px a notch, one every 16 ms. Checks: the library holds that many images with no files missing, the
grid starts with the first image in its order and its end shows the last, the edit is in the project, and the keyboard
walks the whole grid as before (End focuses the last image, Home the first, ArrowRight the next, ArrowDown the one a row
down, Enter opens that image and Back returns the focus to it); walked from its top to its end half a view at a time
(untimed), the tiles in the page at every stop are in the library's order, none twice, those in view one unbroken run
of it (and some), and between them every image in view, so a grid that puts only the rows in view in the page passes and
one that skips, reorders or shows no image fails. Then,
with Assets still shown, the Inspector's two pickers of library images, each opened from a section of the home page
chosen on the canvas: the image picker (`imagePicker`, the hero's Image, Choose image…) and the gallery picker (`galleryPicker`, the gallery's Choose images…). Each opens at its top with the library's
first image first in view and, scrolled (untimed) to its end, shows the last there; it is closed and the selection and the right
panel's view put back. Per library (`assets.<at>.*`): `showMs` (the rail
button's click to the first frame with the grid's tiles in view) and `picturesMs` (to the first with every tile in view
showing its picture), from a watch the scenario runs in the editor's page that reads only the tiles down to the view's
bottom; `tiles` (tiles in the page once shown) and `tilesInView`; per window (`show`, `edit`, `scroll`) `renders` (every
component React rendered), `assetsRenders` and `assetsRenderMs` (the Assets panel's, `panel.assets.*`) and
`rendererCommits`; for the edit `commitMs` (the snapshot received to the commit showing it); for the show and the scroll
the frame watch's `frames`, `droppedFrames`, `longestFrameMs`, `longTasks` and `longTaskMs`; for the scroll `ms` and
`notches` (the grid's height in notches); and at the grid's end `picturesHeld` (pictures in the grid's page loaded) and
`pictureBytes` (their decoded size, width × height × 4 bytes each); and per picker (`<picker>.*`), from the press to it open
with every option in its view showing its picture, `renders`, `rendererCommits` and `tiles` (its options in the page),
and at its end `picturesHeld` and `pictureBytes`.

**`memory`** (after `launch`, and only on its own: see Memory below): the memory of every process of the app at rest on
a fresh Welcome (`welcome`); the fixture opened from its card as `open` opens it, untimed, sampled throughout for its
peak (`open.peak`); at rest on the canvas (`canvas`); after one change of the home hero's Heading in the Inspector
(`edit1`) and after 49 more (`edit50`), each applied and left 600 ms before the next, past the file watcher's look at
its save; and back on Welcome, starting 20 s after the project closed (`closed`). Checks: everything
`open` checks, the canvas reporting the home page ready before the peak ends, each edit shown in the preview and
reported applied by the canvas, the project 50 revisions on with the last heading in the project and on disk, the
project closed and Welcome shown. For each reading: `memory.<reading>.total` (the memory all the app's processes hold), `.processes` (how many), `.mem.<role>` and `.processes.<role>` (each role's), and, at rest,
`.heap.main` and `.heap.editor` (the JavaScript heap in use) and the editor's DOM: `.dom.editor.elements` (the elements in
its document), `.dom.editor.nodes` and `.dom.editor.listeners` (every node and event listener its renderer keeps after
the reading's collection, detached ones included); the peak's are `memory.open.peak.*`. Growth, the
difference of two readings in the same launch: `memory.edits.growth.*` (`edit50` − `edit1`: what 49 edits left behind)
and `memory.close.growth.*` (`closed` − `welcome`: what a project left behind once closed).

**`exportMemory`** (after `open`, a memory scenario, on its own): the memory of every process of the app while the
website is exported (#1044). The hero chosen in Layers and its Heading changed once in the Inspector, untimed, so the first
reading holds what a first edit loads; at rest on the canvas (`canvas`); the website exported as `export` exports it
(the Export dialog, Website files, a folder chosen through the driver), sampled from the card's click to the dialog
saying it is done for its peak (`export.peak`): the production build's own process (`projectBuild`) is in it, beside the
dev server and everything else; the dialog closed and the Heading changed again straight after; at rest, starting 20 s
after the export finished (`exported`). Checks: everything `export` checks of the export (the dialog's words, the new
folder listed from the revision it started on, a page for every page and entry, the hero's heading as it was changed
before the export, nothing of the editor's), and each change shown in the preview and reported applied by the canvas
(in place, or by a full reload ready at its revision), the project one revision on after the second with its heading.
Metrics: each reading's, as `memory`'s, with the peak's as `memory.export.peak.*`; `memory.export.growth.*` (`exported`
− `canvas`: what the export left behind, beside one more edit); `exportMemory.total` and `exportMemory.build` (the
export's and its build's spans, taken while the peak samples, so compare them only with each other's); and
`exportMemory.editAfter`, from the editor sending the edit after the export to the canvas reporting it applied (the
preview usable at once). The fixture has no drafts, and only the folder format is measured. Within `verify`, `browser` times opening the
built pages. An incomplete check fails the run. The completed check count (`pagesChecked`) must match the number
of pages in the project, including entries and archive pages.

**`noWindow`** (after `launch`, a memory scenario, macOS only: elsewhere the last window closing quits): the app with a
project open and no window, as it is after its window is closed and the app is left in the Dock. Readings at rest: a
fresh Welcome (`welcome`); the fixture opened from its card, untimed, then a page other than home chosen in Pages (the
first by address: the Business starter's About), its first section chosen in Layers and the Inspector showing it
(`canvas`); 20 s after the editor's window was closed as Close Window closes it, through the editor's leave check
(`noWindow`); and in the window the app brings up when it is activated, as a click on its Dock icon does, once it is back
where it was left (`reopened`). Then the window is closed again, that page's file changed outside the app (its first
heading, renamed over it as in `edits`), and the window brought back. Checks: everything `open` checks; the project's
lock in place and this app's while it has no window; the window brought up again on the same opening of the project at
the same revision, its canvas reporting the page it was left on ready at that revision, with the same selection on it
(the canvas's own record of it) and the Inspector naming it. At Fit on a laptop the right panel waits for the first
pick (#3765), so the rail opens it after the selection is verified, outside the timed return to the canvas.
The change made outside the app must be taken once the window is
back, one revision on, as the step Undo takes back. A busy machine's file watch can lose the system's word of a save:
the change is then saved again with the window still closed, as a person would, but never when the app's watch went
off for the save and the change was still not taken, which fails the iteration; no save is made once the window is
back. With no window the reading has no editor and no editor heap.
Growth: `memory.project.growth.*` (`canvas` − `welcome`), `memory.windowClosed.growth.*` (`noWindow` − `canvas`: what
closing the window let go of), `memory.restWithoutWindow.growth.*` (`noWindow` − `welcome`: what the open project holds
with no window, over Welcome) and `memory.windowBack.growth.*` (`reopened` − `canvas`). Times from `noWindow.reopen`
(the activation): `noWindow.reopen.windowCreated`, `.editorShown` (the new editor's first commit of the project),
`.canvasReady` (the headline: the canvas reporting the page it was left on ready at the project's revision) and, when
the preview had to start, `.runtimeReady` (its server listening); `noWindow.reopen.previewStarts` counts the preview
servers forked meanwhile; `noWindow.outside.saves` the saves the change made outside the app took (1 unless the system
lost word of one) and `noWindow.outside.takenWithoutWindow` whether it was taken before the window came back (1) or
only on its return (0). The runner's marks and readings follow the window the scenario brings up
(`ctx.win`); while there is none, marks go to the main process alone. Memory scenarios run one per `perf:run`: each
starts from a fresh Welcome on the fixture as it was put back.

**`memoryBrowse`** (after `launch`, a memory scenario like `memory`, on the large fixture only): what a session of looking
around leaves the processes holding, the preview's dev server above all. The fixture opened from its card as `open`
opens it, untimed, and read at rest on the canvas (`canvas`); then its first 20 pages of its own (`/fixture-001/` on),
each chosen in the Pages panel until the canvas shows it, ready to edit, with the card the fixture placed on it,
and read again (`pages20`); then Insert opened with all of Your components shown until the tiles in view are photographed and
quiet, and the pointer rested on 6 of the tiles in turn until the live preview beside the panel has the component
mounted and showing its heading (the editor's sizing of it afterwards is not waited for), the pointer moved away until
the last preview closes, Insert closed once its thumbnails are quiet, and read again (`previews`). Checks: everything
`open` checks, each page and each preview shown, the project unchanged. Each
reading's metrics as `memory`'s, and growth: `memory.visits.growth.*` (`pages20` − `canvas`), `memory.peeks.growth.*`
(`previews` − `pages20`) and `memory.browse.growth.*` (`previews` − `canvas`).

**`welcome`** (after `launch`, a memory scenario, on its own; `--fixture small` is enough: no project opens): the memory
of the app at rest on a fresh Welcome, beside an empty Electron window's, so the part that is the app's own is known
(#1043). Readings: the app at rest on Welcome (`welcome`); then, with the app still there, an empty Electron app launched
the way the runner launches the app (Playwright's Electron, this checkout's, with the environment the app's launches
get, from a folder of its own under `.tmp/perf`) and read the same way (`empty`): one hidden window of the editor's size
with Electron's own defaults on an empty page, its profile its own, kept out of the Dock, with the switches the app sets
in every automated launch that bear on what Chromium runs (`use-mock-keychain` and the headless ones,
`emptyAppSwitches`), nothing of the app's own choices. Its launch, its reading and its quitting are each bounded, so it
is quit and every process of it ended before the scenario's deadline. Checks: before and after the app's reading, the
theme catalogue has reached the editor, Welcome is the screen, lists the fixture among its recent projects, has New
project, Open project… and Settings there and enabled, no project is open and no window is shown; before and after the
empty app's, it has exactly one window, on its empty page, not shown, whose page Playwright has looked into as it looks
into Welcome (so its injected scripts are in both pages). Metrics: each reading's (`memory.welcome…`,
`memory.empty…`, as `memory`'s, the empty window's renderer as `editor`), and the app's own part,
`memory.overEmpty.growth.*` (`welcome` − `empty`, role by role). The empty app's figures are a control: on one machine
they should not move between two builds of the app, and a run where they do was disturbed.

**`photoReads`** (after `open`, a memory scenario, on its own): whole photos read for small answers (#1046). Before the
readings (untimed): the import's 20 photos of 12 megapixels (`photos.ts` `libraryPhotos`: the same JPEGs with an XMP
packet added, the odd ones naming the city they were taken in) written into `static/assets/` and added to the library
as originals kept as they were, and a 12-megapixel photo of its own chosen as the favicon, in one change; left until the
site's icons are drawn from it, then, once its file is 3.5 s old, a first save that reads it, as any save after the
favicon is written does. Then a reading at rest (`start`) and four windows, each sampled for its peak and followed by a
reading at rest: `select` (each photo found by its name in Assets and chosen, until its details offer the web-sized
copy its size says and the main process has answered what metadata it carries, then Back; the odd ones must say they
record where they were taken and the even ones must not) and `selected`; `save` (the home hero's Heading changed in the
Inspector until the preview shows it; the site keeps its favicon and none of its icons changes) and `saved`; `heic`
(one of `importHeic`'s HEIC photos added in Assets, the review converting it, until it is a 2560-pixel JPEG with its
copies, each file on disk as wide as its record says) and `imported`; `version` (a version saved, as History's Save
version saves one; it must hold every library photo, the favicon and the imported photo as each is on disk, with an
object of the same bytes) and `versioned`. Each reading's metrics as `memory`'s (`memory.<reading>…`, the peaks'
`memory.<window>.peak…`); per window (`photoReads.<window>.*`, from its marks in the main process): `mediaReads` and
`mediaReadBytes` (pictures and media files the main process read, `media.reads`), `faviconReads` and
`faviconReadBytes`, `filesRead`, `hashedBytes`, `workerRequests`, `workerDecodes` and `workerReadBytes` (the media
worker's requests answered, its pixel decodes, and the bytes of the files it was given by path, read or handed to its
decoder: `media.request`'s `readBytes`), `ms` and `mainStallMax`; and for `select`, the questions answered (`metadataAnswers`,
`planAnswers`, `controller.photoMetadata` and `controller.webCopyPlan` spans), those that found a place (`located`) and
their median times (`metadataMs`, `planMs`). A build that never counts its media reads fails (the saves before the
windows read the new favicon).

**`previewImages`** (after `open`, a memory scenario, on its own; `--fixture small` is enough: the page it measures is
its own): the memory of the app's processes while frames other than the canvas show a page of photographs (#1037).
Before the readings (untimed): 20 photographs written into `static/assets/` as an import stores them, each a web-sized
copy of a 12-megapixel photo (2560 × 1920) with the copies the media worker makes of it (JPEG at 160, 480, 800, 960 and 1440,
WebP and AVIF at those and 2560; `photos.ts` `galleryPhotos`, made once per machine under `.tmp/perf/photos/`), added to
the library, each shown by a project component of its own (a heading, a line and the photo), placed one to a section
on a new Gallery page; the scripted model connected in native tool mode (no live provider) and the window reloaded; the
gallery on the canvas and the AI panel in Edit mode with Whole site chosen. Readings: at rest (`gallery`); the peak of
a turn of the scripted model that only answers in words (`chat`, the checks' control); at rest (`chatted`); the peak
while the assistant checks the gallery's layout at desktop width (`layout`: `inspect_layout`, then an answer); at rest
(`laidOut`); the peak while it checks the first photo's component (`component`: `inspect_component`, then an answer); at
rest (`inspected`); at rest with Insert open on Your components, all shown and every thumbnail drawn (each tile scrolled
into view in turn, the pointer kept off the panel) (`insertShown`); the peak while the pointer rests on the theme's first 10 section tiles in
turn, 600 ms each, each opening its larger preview, a sketch with no live frame (`hover`, the walk's control); at rest
(`hovered`); the peak while the pointer goes down Your components, each tile until the larger preview beside the panel
shows its component rendered live (`insert`: each tile scrolled into view and the pointer brought onto it once the scroll
holds still; a preview a late scroll of the panel closes, or one whose page has not said it is ready after 25 s, is
shown again by the pointer leaving and coming back once, the latter counted as `insert.retried`); and at rest once the pointer has left and the previews are gone
(`peeked`). Checks: the canvas shows the gallery with all 20 photos, the control turn took one model turn, each check
took the scripted model's two turns and
ended with nothing changed, the layout check measured the gallery with all 20 images loaded and none failed, the
component check measured the first photo's component whole (every case, none failed or left for later), no larger
preview was open before the walk, the section tiles opened their sketches with no live frame, every live preview became
ready showing its own photo loaded, the walk drew no thumbnail, no preview frame is left once they close, and the project did not move. Metrics: each reading's (`memory.<reading>…`, as `memory`'s), with growth over the checks
(`memory.inspect.growth.*`, `inspected` − `gallery`) and over the previews (`memory.previews.growth.*`, `peeked` −
`hovered`) and each window over its control's peak, what its frames cost (`memory.layoutOverChat.growth.*`,
`memory.componentOverChat.growth.*`, `memory.insertOverHover.growth.*`: the GPU process grows by some 450 MiB on a Mac
whenever the editor draws after a rest, frames or none); per window (`layout`, `component`, `insert`), the pictures its frames held when they were measured, from
the page's own report when the editor's marks are on (`pictures.<window>.measured`, `.pictures` and `.bytes`: the pixels
of the files the browser had chosen when each was measured, four bytes each, a picture offered at several widths counted
at the width of the copy it chose and in the shape its width and height give it; a live preview counted as its last
measurement found it, and all 20 of them needed; a component check's two widths both needed; a copy loaded earlier and
then replaced is not counted, so these say which copy a frame settled on, not every copy it decoded) and how far the canvas's page was scrolled when
it ended (`canvas.<window>.scrollY`); and what the two checks reported, `checks.layout.digest` and
`checks.component.digest` (a number standing for the report the model was given) and `checks.layout.documentHeight`:
the same page measured the same way gives the same, so any change there is a change in what the checks measure. On a
Mac the frames' cost lands in the GPU process (`.mem.gpu`), which draws them, more than in the preview's renderer.
Limits: a page check's frame lives for some 0.2 s, about one period of the peak's sampling (200 ms, with gaps up to 0.5 s
on a busy machine), so `layout`'s peak can miss the frame itself and is mostly the editor's own drawing (compare it with
`chat`); the controls do less than the windows they stand for (one model request against two, no tool card; 10 sketches
at a fixed pace against 20 live previews at their own); and `.mem.preview` follows the canvas frame's renderer, which
the other frames share only while Chromium puts them in the same process (their memory is in `total` and `gpu` either
way).

**`memoryPanels`** (after `launch`, on its own like `memory`): what hidden panels keep as edits and panel switches
interleave (#1041). Open the fixture from its card outside the timed interval. Show AI, Site styles and each sidebar
view once. Close the workspaces over the canvas using their own rail buttons and leave them hidden. Choose the
hero in Layers, show the Inspector and take a reading at rest (`edit0`). Then 30 changes of the hero's Heading in the Inspector, before each another dock
view and another of Pages, Layers, Insert and Assets shown, so each hidden panel holds the revision it was last shown
at, each change applied and left 600 ms; at rest (`edit30`). Checks: everything `open` checks, the Inspector shown again
before each change naming the hero and holding the heading before it, each change shown in the preview and reported
applied by the canvas, the project 30 revisions on with the last heading in the project and on disk, and every panel
the same elements throughout; after the readings, panels shown again catching up at once with what changed while they
were hidden: the Inspector with the last change undone, Layers with the selection cleared. Metrics: each reading's, as
`memory`'s, the growth between them (`memory.panelEdits.growth.*`), and at each reading how many of the snapshots of
the project the editor's transport made (this computer's project, as the main process sends it) are still reachable
(`held.<reading>.snapshots`) and how many distinct states of the project they hold (`held.<reading>.states`, one shared
by snapshots that changed no document). The editor follows them with weak references from when the driver asks
(`__siteoriginPerf.trackHeld`, before the open; nothing is kept in any other run) and counts them on the driver's
`editor.held` mark, made straight after a garbage collection of its own and made again when a snapshot arrived in
between. Memory scenarios run one per launch: each opens the fixture as the warm-up left it.

**`reopen`** (after `launch`, a memory scenario like `memory`, on its own): the fixture opened from its card on Welcome
and closed again (Close Project), five times in one launch, each open checked as `open` checks it and waited for to the
canvas reporting that open's home page ready to edit. Readings at rest: a fresh Welcome (`welcome`), the canvas of the
first open (`canvas`), and Welcome 20 s after the first close (`closed1`) and after the fifth (`closed5`), as `memory`'s
`closed` is read. Checks: every open opened the fixture whole and writable, every close left no project open and
Welcome shown. Metrics: each reading's, as `memory`'s; and growth: `memory.close.growth.*` (`closed1` − `welcome`: what
the closed project left behind), `memory.cycles.growth.*` (`closed5` − `closed1`: what four more opens and closes added
to it) and `memory.reopen.growth.*` (`closed5` − `welcome`).

**`quickReopen`** (after `launch`, a memory scenario like `memory`, on its own): the fixture opened from its card on
Welcome, then closed (Close Project) and opened again from its card at once, 10 times in one launch (#1808). The reopen
is clicked as soon as Welcome is back, within the half second or so Chromium keeps a frame's renderer once the frame
goes, so a renderer kept for the preview's site can take the new page. Each open is checked as `open` checks it and
waited for to the canvas reporting that open's home page ready to edit, then looked around as a person does: the first
two pages after home chosen in Pages until the canvas shows each, home again, Preview and back to Edit with the hero's
heading shown. Readings at rest: the canvas of the first open (`canvas`), of the 5th reopen (`reopened5`) and of the last
(`reopened10`), each once it has been looked around, and Welcome 20 s after the last close (`closed`), as `memory`'s
`closed` is read. Checks: every open opened the fixture whole and writable with the hero's heading in the preview, every
page chosen was shown, every close left no project open and Welcome shown, and every reopen came within 2 s of Welcome
being back. Metrics: each reading's, as `memory`'s; growth `memory.quickReopens.growth.*` (`reopened10` − `canvas`: what
the reopens left the processes holding), `memory.firstReopens.growth.*` (`reopened5` − `canvas`) and
`memory.laterReopens.growth.*` (`reopened10` − `reopened5`); at each reading on the canvas, what the preview frame's
renderer itself holds, through a CDP session on the frame straight after the reading's collection:
`quickReopen.<reading>.preview.documents`, `.nodes` and `.listeners` (`Memory.getDOMCounters`, the whole process) and
`.heap` (the frame's JavaScript heap in use); over the reopens, `quickReopen.renderersReused` (reopens whose preview frame
is in the renderer the open before had, by the frame's process as the main process gives it) and
`quickReopen.renderers` (distinct preview renderers over the 11 opens), `quickReopen.gapMs` (median, Welcome back to the
card's click) and `quickReopen.reopenCanvasReady` (median, the click to the home page ready to edit: timed in a memory
scenario, so compare it only with another `quickReopen`'s).

**`welcomeReopens`** (after `launch`, a memory scenario like `memory`, on its own): the editor's renderer, the one
process Welcome keeps for the app's life, over many ordinary reopens (#1941). The fixture and a second copy of it
(trusted and in Recent projects, as `switch`'s) are opened in turn from their cards on Welcome, each card told apart by
its folder, and closed again (Close Project), 32 times in one launch; Welcome is left at least 20 s after every close,
read or not, so no reopen comes at once (that is `quickReopen`'s). Each open is checked as `open` checks it, from the copy it was opened from, and
waited for to the canvas reporting that open's home page ready to edit. Readings at rest: a fresh Welcome (`welcome`),
the canvas of each copy's first open with its project still open (`canvas1`, `canvas2`), and Welcome after the 1st,
30th, 31st and 32nd closes (`closed1`, `closed30`, `closed31`, `closed32`), each taken as `memory`'s `closed` is.
Before each of those, 16 s after its close and before the reading's collection, the editor's resident set as the main
process gives it (Electron's working set: RSS on macOS and Linux): the figure #1941 reported, read beside the
footprint the readings take because macOS keeps counting a page a process has freed in its RSS until the system takes
it back. Checks: every open opened the copy it was meant to whole and writable, every close left no project open and
Welcome shown, and the editor's renderer was the same process throughout. Metrics: each reading's, as `memory`'s, the
editor's above all (`memory.closed32.mem.editor`, `.heap.editor`, `.dom.editor.*`); growth `memory.firstClose.growth.*`
(`closed1` − `welcome`), `memory.step31.growth.*` (`closed31` − `closed30`), `memory.laterCloses.growth.*` (`closed32`
− `closed1`: what 31 more opens and closes added) and `memory.overWelcome.growth.*` (`closed32` − `welcome`); and
`welcomeReopens.closed<n>.editorWorkingSet` for each close read (a figure the system could not give fails the
iteration), with `welcomeReopens.step31.growth.editorWorkingSet` (the 31st's less the 30th's, signed as a growth is). The readings collect garbage, so from `closed1` on the renderer is one that has been collected
at each reading: an instrumented reproduction, not the untouched one. The copies hold the same project, where #1941
alternated a site with sample pictures and one with 90 posts. A run takes some 12 to 15 minutes a fixture and
iteration (the 20 s after each close alone are 10 min 40 s), so one iteration on one fixture is the usual run:
`npm run perf:run -- --scenario welcomeReopens --fixture large --iterations 1`.

Once Welcome has stood 10 s after a close, uncovered and with no open, create or join begun, the editor's renderer gives
back what the closed project left (Electron's `webFrame.clearCache`, src/renderer/src/lib/release-memory.ts), never
while an open, create or join is under way through the bridge (src/preload/release-gate.ts): every `closed` reading in
`memory`, `reopen`, `quickReopen` and `welcomeReopens` comes 20 s after its close, after it.

**`aiMemory`** (after `launch`, and only on its own, as `memory`): the fixture opened from its card as `open` opens it,
untimed and not read; the scripted model server connected as a local provider in native tool mode (no live provider)
and the window reloaded to take it; then in the AI panel, in Edit mode limited to the home page (This page), the request
`batch` makes: one `apply_operations` call of 30 `instance.setProp` operations on the home page's text properties, then
the model's answer. Readings: at rest with the request typed and not yet sent (`aiIdle`), sampled throughout the first
request for its peak (`aiRun`), until the preview shows the hero's new heading and the request has ended (its checks,
which ask the app for the project, come after the peak), at rest after it (`aiDone`), and after 9 more such requests in a row, in the same conversation, each one's batch worked out from the
project as it is then (`aiDone10`). Checks, for every request: it was limited to the home page, the project moved
exactly one revision and holds every text its batch wrote, so does the home page's document on disk, the log ends with
that request's own answer and no run is under way, and the canvas reported the revision applied; after the last, the
project is 10 revisions on and the scripted model was asked at least twice a request. Metrics as `memory`'s, for each
reading (`memory.aiIdle.*`, `memory.aiRun.peak.*`, `memory.aiDone.*`, `memory.aiDone10.*`), with two growths:
`memory.aiRun.growth.*` (`aiDone` − `aiIdle`: what one request left behind) and `memory.aiRuns.growth.*` (`aiDone10` −
`aiDone`: what the 9 after it left).

**`sourceSync`** (after `open`, a memory scenario, on its own; `--fixture small` is enough: what it measures is the
source's, not the project's): the memory of the app's processes while an external source is synced (#1045). Before the
readings (untimed): 40 camera-sized JPEGs drawn (4032 × 3024, about 3 MB each; `photos.ts` `syncPhotos`, made once per
machine under `.tmp/perf/photos/`), served with 40 records naming them by a server the scenario starts on loopback: the
records as JSON at `/records`, only to a request bearing the source's token, and each picture at
the server's own origin (`/photos/…`), sent in 256 KB pieces 16 ms apart (about 16 MB/s, so the fetch takes some 8 s
and the sync worker is seen even when a busy machine spaces the peak's samples seconds apart). A sync reads a source's
pictures from this computer only at that source's own origin (`src/main/sources/protocol.ts` `loopbackOrigin`), through
the same fetch and checks as any picture's (`src/main/safe-fetch`). Then an empty data-only collection made, the token kept as the source's secret, and a REST source
whose header names it, reading each record's `image.url` as its featured image, tested and saved as Connect source saves
it. Readings: at rest (`ready`); the peak through the sync, from Sync now's call to its answer (`sync`); at rest after it
(`synced`). Checks: the test asked for the records once, signed in, and fetched no picture; the sync made 40 entries and
40 library images; the sync worker was seen in the peak; the records were asked for twice in all, signed in each time,
and each picture exactly once, never with a credential; the project one revision on; each record's entry shows the
library image named after its picture's file, holding the bytes served, on disk; the sync added those 40 images and no
other, each with every responsive copy an import of a 4032-pixel picture makes (`copiesProblem`), on disk; and the
library lists them in the records' order. Metrics: each reading's
(`memory.<reading>…`, as `memory`'s; the main process's and the worker's peaks are `memory.sync.peak.mem.main` and
`.mem.sourceSync`), what the sync added at its peak over `ready` (`memory.sync.growth.*`) and what it left
(`memory.synced.growth.*`); `sourceSync.ms` (the main process's `source.sync` span, from the call to its answer, timed
while memory is sampled) and `sourceSync.images` (the images it said it added); and what the server sent:
`sourceSync.picturesServed`, `.pictureBytesServed` (pictures sent whole) and `.recordRequests`, and
`sourceSync.photosDigest` (a number standing for the photos drawn: a set drawn otherwise shows as changed). The worker's
figure is a sampled peak: it lives only while it reads and fetches, and a spike shorter than the gap between two samples
(the base build's reply, sent at once, reached 415 MiB in one launch) can be missed, so read it with its spread.

**`postsImport`** (after `launch`, a memory scenario like `memory`, on its own): a WordPress export of 1,000 posts read,
reviewed and imported from the Posts panel (#1047). The export (`wordpress.ts`, drawn from a seed once per machine under
`.tmp/perf/wordpress/`) is a site's Tools → Export → All content as WordPress 6 writes it, about 16 MB: 1,000 posts of
block-editor prose of about 11,000 characters each (paragraphs with bold, italic and links, two headings, a list, a
picture with its caption and a quote), with the curly quotes and dashes WordPress stores, each filed under a category or
two and a few tags, with its old address, two comments and its post meta; every fourth with a featured picture, every
20th a draft, and every third after the tenth linking to one written before it; beside them the attachments of 10
pictures, found in an `uploads/` folder beside the export (small JPEGs), 5 pages and 12 menu items. The fixture opened
from its card, untimed, with the Posts panel shown: at rest (`canvas`); the peak from choosing Import… → WordPress
export (the chooser answered through the driver) to the review saying what it would bring (`read`); at rest with the
review open (`review`); at rest once it is cancelled (`cancelled`); then read again, unsampled, and imported: the peak
from Import until the result confirms 1,000 posts and five pages (`commit`), and at rest after closing that result
(`imported`). Verify everything `open` checks. Each review must agree on the site, export, collection, 950 published
posts, 50 drafts, ten pictures, five pages, the 12 menu items that cannot be brought in, and the address breakdown.
Of the old addresses, 958 keep working immediately, 50 depend on publication and 72 category and tag addresses need
checking. Verify that cancelling changes nothing and that the import advances exactly one revision and one History
step. Check the added posts, drafts, pages, pictures, old addresses, archives and feed, and verify a sample post's
text and picture in the project and on disk. Metrics: each reading's, as `memory`'s, and growth: `memory.review.growth.*` (`review` − `canvas`:
what holding the review open costs), `memory.cancel.growth.*` (`cancelled` − `canvas`: what a cancelled review leaves)
and `memory.import.growth.*` (`imported` − `canvas`). The reader process's own peak resident memory once its answer
was sent, the copy sending it made included (`postsImport.readerPeakRss`, `process.resourceUsage().maxRSS`, which the
reader reports in a message after its answer when marks are on, and is ended once it has: the sampled peak, at 200 ms,
can miss a process that lives half a second, and on this Mac usually does), and its time to the answer (`readerMs`); for the first review, the read
(`readMs`, `posts.read`: the reader started, its read, and its answer back), the whole review (`reviewMs`,
`posts.review`), what the review did after the read (`afterReadMs`: the plan and its check, the summary) and the
longest main-process stall in it (`reviewStallMax`); the import (`commitMs`, `controller.commitPostImport`) and its
longest stall (`commitStallMax`); and two digests, `reviewDigest` (the review's text as it is shown) and
`importedDigest` (the posts added, their links and pictures by address and file, their old addresses and the
collection's categories and tags), so a build that shows or imports anything else is `changed`.

**`canvas`** (after `open`): with the home hero selected by a click on it, scroll the home page with the wheel, 30 notches
of 60 px down and as many back up, each 16 ms after the one before was taken (about 30 a second on an M4 Max, so the
outlines move every other frame); then sweep the pointer across the page, corner to corner along both diagonals in 60
moves each, paced the same way. Each window starts from the page's top. The pointer scrolls a third of the way across the page, clear of the
selection's spacing handles and Add buttons, which take the wheel when they pass under it. Checks: the page scrolled
as far as the notches went and back to its top, the hero is still selected, at least one hover was outlined in the
sweep, and, scrolled part of the way down from the top with the pointer on an element of another of the page's sections
(wholly visible, under the pointer and outside anything pinned to the view), the selection's outline
sits on the hero (half out of view) and the hover's on an element under the pointer, each within 1.5 px (and the 6 px of
room a part gets). For a section marked on a `display: contents` wrapper the check measures the union of its
children's boxes in the page. Per window (`canvas.scroll.*`, `canvas.sweep.*`): `ms` (its length), `canvasRenders` (the canvas
component rendered), `rectReports` (the page's reports of where its outlines are), `rectReportsSame` (those identical
to the report before), `hoverReports` (the page saying the pointer reached another element), `rendererCommits`,
`renders` (every component React rendered), `storeUpdates` (changes of the editor's state) and `selectorRuns` (the
selectors of the editor's store hooks run, for a change or in a render, across the whole editor; the panel probes of
`panels` are the harness's and left out), `reportMs` and
`reportMsTotal` (median and sum of the `canvas.rects` and `canvas.hover` spans: one report handled with the React render
and commit it set off), `pageMeasureMs` and `pageMeasureMsTotal` (median and sum, over the reports of the outlines, of
the page's own time measuring for each, with its measurements since the report before that found nothing new: the
editor asks the page to time it while marks are on), and from a watch the scenario
runs in the editor's page for the window, `frames` (animation frames), `droppedFrames` (a frame a period or more late
counts the frames it missed; a watch that saw fewer than half the frames the window should have had fails the
iteration), `longestFrameMs`, `longTasks` and `longTaskMs` (tasks of 50 ms or more); the frame
period, `canvas.framePeriodMs`, is the median between frames over a second at rest before the windows. For the sweep,
`hoversOutlined` and `hoverOutlineMs`: the median time from the pointer moving onto an element in the page (the event's
time, which the page sends with its report) to the animation frame after the commit that first draws that element's
outline where the page measured it (`canvas.hoverOutlined`); a hover overtaken before it was outlined is not counted. Each input
has 5 s to be taken. A machine busy with other work can tell the app late that the project's files changed on disk (they
are put back before every launch): the app reads the project again or the preview reloads its page, and a window that
happens in measures a page loading. So the scenario starts once nothing has reloaded for 3 s, and a window, the
hero's selection or the outlines' check, during which the preview loaded a page or the project was read from disk is done again after another
3 s of quiet, up to five times; the window measured is its last attempt, and five disturbed attempts fail the
iteration. Both arms are held to the same rule.

**`outlineScroll`** (after `open`; run it on `large`, as #1307 asks: the page it scrolls is the home page): how far
the selection's outline trails the page while the page scrolls under it. With the home hero selected by a click on it
and the page at its top, the wheel scrolls it 24 events of 12 px down and as many back up, each 16 ms after the one before
was taken (about a frame apart, as a trackpad sends them), with the pointer a third of the way across the page as in
`canvas`. Before the window (untimed) the scenario puts three markers in the page, magenta blocks 8 × 30 of the page's
pixels starting 0, 40 and 80 px below the hero's bottom edge (its box measured as the bridge measures what it outlines),
which scroll exactly as the page does; they are removed after it. Through the window a CDP screencast of the editor's
window records every frame Chromium composited, the preview frame's pixels with the editor's own over them, and each
frame is read (`outline.ts`): the hero's bottom edge from the earliest marker edge (an overlay drawn over a marker can
only hide its first rows), and the outline's bottom edge from its keylines (ink, the selection colour, white): by the centre of the selection
colour's keyline, which an outline drawn in the page blends into its neighbours as it moves by fractions of a pixel with
the page, taken for a bottom edge when the ink is below it and the white above, every outline found in the column read
within 100 px of the hero's edge. On a fitted page at one device pixel per CSS pixel, even both rows of the blue
keyline can be blended. When there is no core, the reader requires two adjacent blends of the selection colour,
one towards white and the other towards ink, with light above and dark below. A lone hairline does not count.
The hero is still selected, the wheel moved the
page most of the way down and back, every frame shows the hero's edge and an outline (one hidden while the page moves
trails nothing, and fails), at least 10 frames show the page moving, the outline sits within 1.5 px of the hero's edge in
the frame before the scroll and in the last one, once everything has stopped, and afterwards the outline's box in the
editor is on the hero's and the selection has its Add buttons. Metrics: `outlineScroll.offsetPx` (the headline: the
median, over the frames in which the hero moved, of how far the outline was from it, in the editor's CSS pixels; an
outline drawn twice counts as the one further off), `lagMs` (the median of how long before each such frame the hero was
where the outline is drawn, from the hero's path through the frames before), `speedPx` (how far the hero moved per frame
period: the same in both arms), `restAfterPx`, `trailingFrames` (frames, moving or catching up, with the outline more than
1.5 px off), `movingFrames` and `frames`; over the window, `ms`, `rectReports`, `canvasRenders` and `rendererCommits`; and
the frame period, `framePeriodMs`. The hidden window draws at the display's rate as Chromium gives it (60 Hz on the Mac it
was written on): a 120 Hz figure needs a launch that draws at 120 Hz. The screencast's encoding takes some of the
browser process's time in both arms alike. Done again, as `canvas`'s windows are, when the preview loaded a page or the
project was read from disk during it.

**`create`** (after `launch`): on Welcome, New project, a name, the Business starter with its sample images in the app's
default projects folder, Create; to the canvas bridge reporting the new project's home page ready to edit.
**`createAgain`** follows it: the project `create` made is closed (untimed) and a second one made the same way, in the
same launch, which is what a second project made with this app costs. The runner copies the fixtures' npm cache into the
profile when `create` is asked for, so setup installs every package offline, as for an author whose npm cache already
holds them; what either leaves in the profile is put back with it before every iteration, so each iteration's `create` is
the first project this profile has made. Checks: the dialog says the website tools are on this computer, the Business
starter and sample images are chosen, the new project opened writable from its folder with the starter's pages, one
library image per sample photo (each file in the project) and the starter's hero heading, which the preview shows; its
`node_modules` holds every package `npm ci` installs here from its lock (followed from the project's own dependencies,
leaving out other computers' optional ones), with npm's own lock of it, made for this package, and its tools are marked
set up. Times from `newProject.requested` (New project pressed): `dialogShown` (the form on screen), `dialogReady` (the
check of the website tools settled, which Create waits for), `websiteTools` (that check in the main process, span),
`dialogStallMax` (the longest main-process stall until then); from `create.requested` (Create pressed): `controller` (the
whole creation in the main process) and its phases `files` (the template copied), `images` (the sample photos
imported), `session` (the documents written, `session.writeDocs`, and the first publication, `publish`, with its
`publish.icons` and `publish.write`, and `generate`, its two generator runs; `session.localState`), `lock`, `trust`,
`makeWay` (the open project closing, if any) and `attach`; then, after the create call has returned (the editor opens
before the website tools are set up, #3830), `dependencies` (from the install starting beside the project while the
photos are encoded to its tools moved in: `tools.check`, every check of what the tools need,
`tools.npm`, every npm run, and `tools.marker`, none of them for an entry the shared store had already or set up from
the tools a packaged app ships) and `startRuntime` (the new project's first preview start, which sets
the tools up) (spans); `editorShown` (Create pressed to the editor on screen: what the author waits for before editing),
the preview's start as in `open`, and `canvasReady` (Create pressed to the home page ready in the canvas), with
`fromDialog` (New project pressed to the same). Counts, over the whole creation: file writes (all, the images', the
publication's), durable writes and fsyncs, files read and hashed, sample images imported; over the tools' setup: npm
runs, the npm dependency trees worked out (`idealTrees`, and in the dialog's check `dialogIdealTrees`) and checks of the
tools; the longest main-process stall. Run them on `small` alone:
the project made is the same whatever the fixture.

**`drag`** (after `open`): with the home hero selected by a click on it and the page at its top, press its selection grip (on the toolbar or outline) and
drag it: 10 moves down the canvas, 15 into the band along its bottom edge (28 px inside it, about 440 px a second),
120 held there a pixel either way while the page scrolls under the pointer, and 15 back up to the middle of the
canvas, one move every 16 ms; 400 ms later, let it go. Checks: the page scrolled at least 300 px while the pointer was
held in the band, a drop line showed inside the part of the page the canvas shows, the drag said "Split hero after …"
as it was let go, and the release moved the hero, as one revision, at least two sections down, after the section the
drag named, with the page's other sections in the order they were. Done again when the preview loaded a page or the
project was read from disk before the release (an undo puts back a drop that landed first), as `canvas`'s windows
are; an attempt that fails holding the grip lets it go with Escape. Over the
window from the press to the release: `drag.ms`, `canvasRenders`, `dropShows` (the drag worked out where a drop would
go: a pointer move, a scroll step, a measure landing), `measures` and `listsMeasured` (the page asked where its lists
are, and how many), `scrollSteps` (steps of the edge scroll), `measureMs` (median time for the page to answer a
measure), `rendererCommits`, `renders`, and from the frame watch `frames`, `droppedFrames`, `frameMs` (the window's
length over its frames), `longestFrameMs`, `longTasks` and `longTaskMs`; the frame period at rest,
`drag.framePeriodMs`.

**`colour`** (after `open`): in Site styles, the Brand color's hue slider (the first row of Basics) dragged through
60 distinct colours. A press and 59 moves, aiming 5° apart at whole pixels every 16 ms, then release.
The expected colour is calculated from the slider geometry and the starting colour. Wait until the project, the
picker and the preview's primary button show that last colour, every save has landed
and the revision has stopped moving. Checks: the project, the picker and `tokens.json` on disk hold the last color
picked, the drag made one step in History, and one undo puts the color back, in the project and the preview; the main
process began at least one of the edits before the picker was let go (the page follows a drag). Run once: a reload
the drag's own saves set off is the drag's. From the drag's first step to settled: `colour.dragMs` (first step to release), `applies` (edits
the main process took in, `controller.apply`), `appliesPerSecond` (those begun during the drag, over its length),
`queueDeepest` (the most edits in the main process at once, waiting or running), `durableWrites`, `fsyncs` and
`fileWrites` (in those edits), `lastSaveMs` (release to the last edit's answer), `settleMs` (release to the preview
showing the settled revision), `previewUpdates`, `snapshotsSent` and `snapshotBytes`, `rendererCommits`, and the
longest main-process stall.

**`inspectorPreview`** (after `open`): how soon the canvas shows what is done in the Inspector, apart from the save. With
the home hero selected in Layers, its Heading field is selected whole and a new heading typed over it, one key every
100 ms, and the field left (Tab), which saves it; then, in Style with the Heading part chosen, its Color set to a site
color and its Text style to a site text style the heading does not show (`color.accent`, `text.h3`). The editor marks
each key and each change at the moment of its event (`inspectorPreview.input`); the preview frame reads the heading's
text and computed color and typography (size, family, line height, weight, tracking, case) once a frame and marks the end of the first frame drawn
with each change (`inspectorPreview.frame`). Checks: the project moved one revision for the typing and one for each
style, the project and the home page's document on disk hold each, the preview shows each; the frame never drew the
heading as anything but what it was and the text typed so far, never less of it once shown, ending on the saved
heading, nor a style other than the one before and the one saved, never the one before again once the new one showed
(a preview that showed something the save then replaced, or stepped aside before the save showed, fails). The
saved value is read once any style the editor laid over the heading has gone, which must happen within 3 s of the save. Times:
`typeFirstShown` (the first key to the frame first drawn with it), `typeKeyShown` (the median key to the first frame
drawn with the text typed up to it, or more), `typeLastKeyShown`, `typeSaved` (Tab to the canvas showing the saved
revision), `colourShown` and `textStyleShown` (the change to the first frame drawn with the saved value),
`colourSaved` and `textStyleSaved` (to the canvas showing the saved revision); per key while typing, React commits,
renders of the canvas (`canvas.renders`) and store selector runs; `project:changed` snapshots sent while typing; the
longest main-process stall.

**`styleLatency`** and **`insertLatency`** (after `open`): how soon the canvas shows an edit, apart from when the
page shows it saved, for each kind of edit, 20 of each an iteration. Each edit is timed from its input event in the
editor (`performance.timeOrigin + event.timeStamp`) to **`firstVisual`**, the end of the first preview frame that showed
it (whatever drew it: a style or a site style shown before its save, a stand-in, a move's copy, an element taken off,
or the page's own update), and to **`reconciledHmr`**, the later of the preview saying it shows the edit's revision
(`canvas.revisionApplied`, after the input) and the first frame of the last run in which the page showed the saved
result with nothing of the editor's laid over it (no `data-so-style-preview`, `data-so-sp`, `data-so-token-preview`,
`data-so-stand-in`, `data-so-stand-in-bar`, `data-so-move-copy` or `data-so-move-hidden`, and no element parked behind a
`so-deleted` comment). That run must then last 300 ms of frames; a step back starts it again. The preview frame reads
what the edit changes in its animation callback, every frame (not only changes), and stamps each reading with the end of
that frame's rendering (a message posted from the callback, or the next frame's start if that comes first): the state
the page's document was rendered in, not the compositor's presentation of it. Before each edit the editor pings the
frame 20 times through a `MessageChannel`, and the best ping's midpoint maps the frame's times onto the editor's clock,
to within half its round trip plus 0.5 ms, which must be 3 ms or less; the clock and the frame watch must be on the same
page. Every time a metric reads is on the editor's one monotonic clock. **`staleFrames`** counts the frames drawn from
the editor's commit of the edit's revision (`renderer.commit`) on that did not show the saved result: the page behind
the editor, or stepping back from it. Each kind reports `<scenario>.<kind>.firstVisual.p50` and `.p95`,
`.reconciledHmr.p50` and `.p95` (nearest rank: the 10th and 19th of 20 within the iteration; the runner then takes their
median across iterations), `.staleFrames` added up, and `.samples`; a kind without exactly one sample of each of the 20
is missing. An edit the page has not shown saved within 15 s of its input, a page loaded again during an edit, or a
clock known to worse than 3 ms fails the iteration, and the run exits 1.
`styleLatency` first types over the home hero's Heading in the Inspector three times (text only) and looks at every
stylesheet the preview serves of the site's styles (`.siteorigin/cache/dev/src/lib/siteorigin/styles/**/*.css`) before
and after each, by device, inode, size and nanosecond change and modification times, so a file replaced even with the
same bytes counts: `styleLatency.text.devStylesheetWrites` must be 0. Then, with the Heading part chosen in Style, its
Color is set (untimed) to `color.brand`, then 20 times to `color.accent` and `color.brand` in turn (`style`, from the
select's change; the colour each must show is read from the site colour's own variable on the page), then (untimed) left
on `color.accent`. Then in Site styles the Brand color's picker is opened and its hue dragged in four steps across 15% of
the slider, near one end and then back near the other, in turn (`token`, from the press; any colour of the scrub counts
as its first change, and its earlier colours drawn after the final revision's commit as stale); the first scrub must
rewrite a stylesheet (the probe's own check that it watches the files a site style is written to), and `tokens.json` on
disk must end on the colour last saved.
`insertLatency`, in each of 20 rounds, with the home hero selected in Layers, inserts a Paragraph from the command menu
(`insert`, from the click on _Insert Paragraph Element_: a section of its own after the hero), duplicates that section
with ⌘D (`duplicate`), scrolls the next section into view in the preview frame, drags the copy by its grip past it and lets it go once the drop
label says it goes after that section (`reorder`, from the release), and deletes the copy from its row in Layers with
Backspace (`delete`); then deletes the inserted section, untimed, waits for the page to show it, and checks the home
page's sections are as they were. The frame reads the page's sections in the order it shows them; each edit is checked
against the project's sections, one revision an edit.

**`thumbs`** (after `open`; run it on `large` alone: `small` has no project components): the thumbnails of Your
components in Insert, in four windows. Before them (untimed) the fixture's first card, in view in Insert, is painted on
the brand colour, so the colour change must draw it again (drawn again, the fixture's other cards come out the same).
`fill`: Insert opened (hidden until then: no thumbnail was asked for in the launch, and the project's thumbnail cache is
empty, both checked) and Show all pressed, until every tile in view in the panel's scrolling area shows its picture: the
panel filled from cold. `edit`: with Insert open,
the home hero's Heading changed through the editor's API, which cannot change how any component looks. `colour`: the
brand colour changed once (`token.set`), until the preview's primary button shows it and the card painted on it shows a
new picture. `scroll`: the last component's tile scrolled into view, until every tile in view there shows its picture. Each window ends once no thumbnail was asked for, answered or
photographed for 3.5 s and none is under way. Checks: every tile in view shows a picture and none failed, after every
window the picture each tile in view shows is the one the main process gives for the component as the project is now
(asked for after the window, so not counted in it), the edit and the colour change each moved the project one revision
(the heading in the page's document on disk, the colour in the project and on the preview's primary button), the scroll
brought tiles into view that were not before and the last tile into view, and no window was shown or focused (every
window's `show` and `focus` watched from before the first window). A fill that marks no request or photograph fails (a
build without the marks, not a free fill). Per window (`thumbs.<window>.*`): `requests` (the editor's thumbnail requests,
`thumbs.asked`), `components` (the components they named), `bytes` (their answers as IPC serializes them: a picture's
size depends on the machine's display as well as the build, the same 30 pictures 130 KiB in one launch and 1.1 MiB in
another, so compare bytes only between runs taken together and read `pictures` across launches), `pictures` (answers
carrying a picture), `captures` (photographs taken, `thumbs.captures`) and `captureMs` (their time in the hidden
window), `keys` (thumbnail keys worked out), `brands` (brand fingerprints worked out) and `keyMs` (their time in the main
process), `prepareMs` (making and writing each photograph's preview, `thumbs.prepare`), `generateMs` (making every
component preview of the window, synchronously on main, `componentPreview.generate`: the photographs' and the one Insert
shows of its own), `previewFiles` and `previewBytes` (the files those previews were made of, and their size, as made;
a window that took photographs without these marks fails), `busyMs` (from the window's start to the last thumbnail request, answer or photograph in it) and the longest
main-process stall; for `fill` and `scroll`, `ms` (to every tile in view showing its picture) and `inView` (the tiles in
view then).

## Reading and comparing results

Counts and sizes are the portable evidence: they do not depend on the machine, and two runs of the same build give the
same median. Durations are for this machine only, and move between runs; the median is what is compared, never a max or
a tail from a handful of iterations. Distances read off drawn frames (unit `px`, `outlineScroll`'s) move with the
frames' timing as durations do, and have the same band, its floor one pixel.

`perf:compare` matches cases by scenario and fixture, refuses fixtures whose hash differs and results measured
differently (`--cold` against warm, or another `--settle`), notes results from different machines (their durations do
not compare; their counts do) or website tools installed from a different template, and prints, per metric,
before and after medians, the difference, the change in percent and a verdict: `same`, `changed`, or `noise` for a
duration whose difference is within the **noise band**: three times the larger MAD of the two runs, and never under 10%
of the before median or 1 ms. A share (unit `share`, one duration as a fraction of another, shown as a percentage) has the same band, its
floor one percentage point. Two full runs of the same build on a quiet M4 Max kept every duration inside it (with
3 × MAD alone, 4 of 86 fell outside, by 5–8%), and every count identical. Counts and sizes have no band: any difference
is `changed`. A duration that moves by less than the band is not shown to have moved; one that moves by more still
needs the `optimize` skill's interleaved arms before it is a headline. A result compared with itself is exactly zero everywhere.
`--markdown` prints one table per case with Improvement as (before − after) / before, positive when the number fell, the
form the `optimize` skill's pull requests carry. A case that failed on either side is shown as not compared, and the
command exits 1.

## Memory

The harness reads memory; the app never does. Only a chain with a memory scenario makes a memory probe
(`scripts/perf/memory.ts`), so a timing run takes no reading and collects no garbage, and a memory scenario is never
run beside a timing one: `perf:run` refuses `--scenario memory,edit`. The timing scenarios a memory scenario follows
(`launch`) still run before it, unreported.

**What a reading holds.** Every process the app owns (its main process and everything below it, and on macOS and Linux
its process group, as the teardown sweep finds them), each with the memory the OS says it holds: on macOS its physical
footprint (`top`'s MEM, what Activity Monitor shows: what it holds in RAM and compressed, without pages it has handed
back), with `ps` giving who is whose at the same moment; on Linux `ps` RSS; on Windows the working set. macOS reads the
footprint because RSS there follows the machine's memory pressure: it keeps counting pages a process has freed until
the system takes them back, and stops counting pages it compresses. Two runs of one build on a busy machine, the main
process's JavaScript heap identical in every launch, had its RSS 40 to 70 MiB apart, and the editor's a third. Each
process is named by its role, never by its pid:

- `main`, `editor` (the editor window's renderer), `preview` (the renderer of the canvas's preview frame, found by the
  frame's name; one that shares the editor's process is counted once, as the editor), `thumbnails` (the hidden window
  that photographs project components), `gpu`, and Chromium's services by name (`network`, `storage`, …).
- The app's helpers by what they are: `devServer` (the preview's dev server, "SiteOrigin project runtime"),
  `projectBuild`, `media`, `importReader`, `sourceSync`; a new helper by its service name.
- A process Electron does not list, by its parent's role and its executable: `devServer.esbuild`, and `main.unlisted`
  for one the app's own executable runs (npm while it installs a project's tools, or on Windows, where every Chromium
  helper runs that executable, a helper Electron has not reported yet). Arguments are never read.
- A renderer keeps the role it was last seen in: Chromium keeps the preview's renderer some 10 s after its frame goes,
  and it is still the preview then.

Two processes of one role are summed (`.mem.<role>`) and counted (`.processes.<role>`); the result keeps each process
of every reading with its role. Where the figure is RSS (Linux), pages two processes share count in both. Read figures
on one machine, never across machines: compare refuses results read from another source or protocol.

**At rest.** A reading at rest (`ctx.memory.rest(label)`) leaves the app alone for 3 s (work the last step set off: a
workspace save, a thumbnail), waits until two process tables 500 ms apart list the same processes, then collects
garbage twice in the main process (an inspector session inside it), the editor and the preview's frame (CDP sessions on
each; with no editor window, the main process alone), waits 1 s, reads the two heaps (the main process's alone with no
editor window: a reading says whether it expects one, `ctx.memory.rest(label, { window: false })`, and the other
fails it), and takes one sample: the process table and what the app says each process is.
After the sample (the reading's time is the sample's), so it moves none of the sample's figures, it reads the editor's
DOM while it has a window; a DOM that cannot be read fails the reading, saying so. It reads the elements in its document
(`getElementsByTagName('*')`, the preview frame's own document not among them) and Chromium's DOM counters for its
renderer (`Memory.getDOMCounters`: nodes and JavaScript event listeners, detached ones included, of the whole process,
so a preview frame sharing the editor's process is in them). They are counts: two launches of one build give the same
elements, and nodes and listeners within a few.
If the processes changed meanwhile (or a collection failed because one went, or on macOS `top` had not listed one yet)
it starts again, up to three times; a set that does not hold still for one gap within 15 s fails the reading. A reading is taken at a fixed point, never "once
things look done": `closed` starts 20 s after the close (its sample comes some 4.5 s later, after the settle and the
collection), so a build that lets go of the preview's renderer later than another shows it. Helpers are never collected (the dev server's own garbage is its business), so their figures move
more between launches than the main process's or the editor's. Each reading says how it was taken (`how`: the source,
the protocol, the waits, what was collected, the retries), and the result records `memoryProtocol`
(`MEMORY_PROTOCOL` in memory.ts), raised whenever any of this changes, and `memorySource`: results read differently,
from another source, or by a protocol this harness no longer reads are never compared.

**Peaks.** `ctx.memory.peak(label, work)` samples the process table every 200 ms from before `work` starts until after
it ends, never waiting on the app (a busy main process cannot hide its own spike): the app is asked what a process is
only when one appears. The peak is the highest total over the samples, and for each role its highest sum and count:
they need not come at once, so the roles' peaks can add up to more than the total's. A process that lives less than a
period can go unseen; `how` gives the samples taken, the longest gap between two, and how many were left out because a
process in them had no figure yet (macOS: `top` had not listed it).

**Comparing.** Memory figures (unit `memory`, shown in MiB) have their own noise band: **three times the larger MAD of
the two runs, and never under 10% of the before median or 8 MiB**. Process counts have none: any difference is
`changed`. A role one launch had and another did not (a helper that ends a while after its last job, caught by one
launch and not another) counts as none in the launch
without it, within a run and between two runs; a reading that was not taken fails its case. `--markdown` prints a table
per reading in the order they were taken, then each growth: a row per role with its process count, before, after, the
change in MiB and Improvement, then all processes, the two heaps and the editor's DOM (as counts). Growth can be below zero; its change is read in
MiB, never as a percentage of it, in both formats.

How the band was arrived at: on an M4 Max (36 GB, macOS, shared with other work), two runs of one build, 5 iterations
each on both fixtures, were compared (the second run's large case failed one launch, below, and was run again), and a
third with 40 MiB held in the main process (a filled `Buffer`, made at startup on a throwaway build). Between the two runs every process count was identical; on the small fixture every
memory figure stayed inside the band (the largest move 9 MiB on a 548 MiB total, 6 MiB on the main process); on the
large one all but four did: at `canvas` the GPU process still held its open-time memory (about 430 MiB) in 4 of one
run's 5 launches and in none of the other's, which moved its figure and the total, and the preview's renderer moved by
24 and 10 MiB. Read `canvas`'s GPU figure as a state the app is in or not, not a level. With 5% and 4 MiB, the main
process at Welcome (5 MiB) fell outside too. The 40 MiB came out as +39 to +44 MiB in the main process, outside the
band, at every reading of the small fixture and at Welcome, the open's peak, `canvas` and `edit1` of the large one,
with its heap unchanged and no other process's figure moved but the dev server's growth over the edits (its garbage is
never collected). After 50 edits and after the close the large fixture's main process varies by up to 60 MiB from one
launch to the next (the band there is ±51 to 57 MiB), so a change it must show belongs in an earlier reading. One
launch in the 35 of these runs failed: after a reload from disk the preview never showed an edit its bridge reported
applied, an app race the 50 quick edits find, not the reading's.

**Adding a reading.** A memory scenario is a `Scenario` with `memory: true` (its `deadlineMs` may be longer than the
usual five minutes), after `launch` for something done from Welcome. In `run`, take readings with
`ctx.memory.rest(label)` once the app is where the reading belongs (after the step's own check) and wrap work whose
cost is a spike in `ctx.memory.peak(label, () => work)`; never inside a timed window, and never in a timing scenario.
A control, another application read beside the app (`welcome`'s empty window), is `ctx.memory.control(label, source,
seen)`: read as `rest` reads the app and kept with its readings, its processes added to `seen` for the scenario's own
teardown of it, never the app's sweep.
In `measure(trace, fixture, readings)`, `readingMetrics(m, label, reading)` for each and `growthMetrics(m, name, from,
to)` for each difference; a reading the run did not take is reported missing. Labels are lowercase-first words
(`canvas`, `edit50`). A role one side of a comparison has in a reading and the other does not counts as none on the
other side, so a helper that appears or goes is `changed` (its count exactly, its memory against the band); a metric
of a reading only one side took is `new` or `gone`.

## The static report

`perf:static` reads `out/` only. Rows: `renderer.script` and `renderer.style` (what the editor page loads before it can
render: its entry, everything that imports statically, its stylesheet), `renderer.later` (its other files, loaded on
demand), `main`, `preload` and each `worker.*`, each in raw and gzip bytes (level 9, file by file). Below them, the
**main entry's static dependency closure** includes both `boot.mjs` and the `index.js` it awaits. Shared chunks count
once. The standalone CLIs stay out of this row. The report lists the installed packages these entries reach through
their own static imports and `require()` calls with one string, resolved from the importing file as Node resolves them,
with their files and bytes. Imports are read from each file's syntax tree, so one written inside a string (the
generator's templates of website code) does not count. That is what the main process evaluates before its first line
runs, so before the window can be created. Outside the explicit boot entry, a dynamic import is excluded, and a `require()` in a function that never runs is counted. A load that cannot be followed (a package's own
`#imports`, a missing file) is listed, so the closure is never taken as whole when it is not.

Each row and package is shown beside `baseline/static.json`, with what changed. After a change that moves them on
purpose, rebuild and refresh it with `npm run perf:static -- --update-baseline`, in the same pull request.
`--json <file>` writes the full report.

## Animation engines

`scripts/perf/sequence.ts` (no npm alias: run it with `npx tsx --tsconfig tsconfig.node.json`, `--runs <n>` paired runs
per condition, default 10, `--out <file>`, `--no-trace`) measures one seekable three-target sequence in a Svelte 5 code
component (`sequence/`) on the browser's own Web Animations API and on Anime.js v4's timeline submodule (#5053): the
marginal compressed bytes of each over a component with no motion, seek, retarget, cancel, mount and unmount and
reduced-motion checks, requestAnimationFrame cadence idle and with a 100 ms main-thread task, and a Chromium trace of the
frames the compositor drew during that task. It fetches the pinned Anime.js release into `.tmp/perf/sequence/` and checks
its integrity; Anime.js is never installed in the app. The results and the adoption recommendation drawn from them are
in `docs/motion-sequence-benchmark.md`.

## Prompts

`perf:prompt` measures what each model turn of an AI run sends to the provider, and how much of it the provider can
serve from its prompt cache (#977, #2072). That is visible only in what the provider receives, and the built app sends a
cloud provider's requests to that provider's own address and nowhere else, so this one is not a scenario of the built
app: it runs the orchestrator, the project session and the Anthropic and OpenAI adapters (with their SDKs, which put
each request together exactly as in the app) in-process, from source, on the fixture's project, against scripted
servers answered through the adapters' `fetch`. No network and no live provider (`prompt.ts`). It takes `--fixture`
(default both), `--scenario` (default all), `--iterations` (default 3, after one untimed run per case), `--out`,
`--dump <folder>` (every request's body, as `<fixture>-<scenario>-<provider>-<iteration>-NN.json`, written whether or
not the checks pass) and `--app <checkout>`, which runs that checkout's own copy of the script in that checkout, so its
source is what is measured. A checkout whose script predates a scenario, or measures it differently, cannot be compared
case by case: to measure older source with this script, copy `prompt.ts`, `prompt-cache.ts` and `prompt-budget.ts` into a detached worktree
of it and run them there. The result is a benchmark result like `perf:run`'s, with the checkout's commit as its build,
and `perf:compare` reads it.

Scenarios, each scripted the same for both providers (cases `prompt.<scenario>.anthropic` and
`prompt.<scenario>.openai`, per fixture; the local profiles below take each one's first request):

- `site`: a whole-site request of ten model turns: read the project, read the home page, change the hero's heading,
  read the home page again, change the brand color, add a page of three sections, build a new component (which changes
  the page tool: it can place the component from then on), read the project's components, validate, and finish.
- `page`: a request limited to the home page: read it, change the hero's heading, set its search description, finish.
- `selection`: a request about the selected hero: change its heading, finish.
- `ask`: a question: read the project, read the home page, answer.
- `state`: a whole-site request whose steps change what later turns are offered and told: define a collection, add an
  entry, build a component, place it on a new page, set the brand color and a heading font from the font library
  (added by a stand-in for the main process's importer: the family's record, no file), validate, finish.
- `grant`: a page request that asks to change the whole site and is allowed (the answer goes through the
  orchestrator's own `answer`), adds a page and finishes; then a second request in the same conversation, sent with
  Whole site as the composer sends it once a conversation has allowed it (#1732): read the project, change the brand
  color, finish.

Checks, every iteration: each request took its scripted turns and ended with its scripted answer; the turns were offered
(and not offered) the tools their scope gives; every call was answered once, successfully, in the request that
follows it; and the project holds each change. A case with a failed iteration has no metrics.

A request is read as the provider reads it, as blocks (`prompt-cache.ts`): the Messages API's tools, system blocks and
each message's content blocks; the Responses API's tools, its leading developer messages (the instructions), its other
input items, and then any top-level `instructions`, which GPT-6.2 and later models take after the input, so no cached
prefix holds them. Each block is sized by its JSON as sent without its `cache_control` marker. The Messages server
applies Anthropic's documented caching rule over the run: a prefix is kept only at a breakpoint (a marked block, or the
last block when the request has a top-level `cache_control`) of at least 2,048 bytes (the 512 tokens the bench's models
need, at about four bytes a token: bytes stand in for tokens, which only the provider counts); each breakpoint reads
the longest kept prefix among the 20 positions that end at it, its own included (a run of tool_use, or of tool_result,
blocks in one message being one position); what follows the read up to the last breakpoint is written; the rest is
processed afresh; entries do not expire within a run. Each server reports usage at about four bytes a token, which is
what the app records; the metrics are the bytes themselves.

Metrics, per run: `turns`; `promptBytes` (every request's prompt, added up), `firstPrompt`, `lastPrompt`;
`reusableBytes` (each request's leading blocks identical to the request before it: what any prefix cache could reuse);
`toolsChanged`, `systemChanged` and `historyRewritten` (requests whose tools, system or instructions, or a message the
request before already had, differ from the one before); `markers` (the most `cache_control` markers in one request);
`recordedCachedTokens` (the cached input tokens the runs' records say they were given, every request's added up);
`prepMs`, `prepMsMax` and `prepMsTotal` (from the end of a turn's last tool call to the next request of the same
request reaching the server: the run putting it together). Anthropic's also: `cacheRead`, `cacheWrite`, `uncached` and
`freshBytes` (written or uncached: what the provider processed rather than read), and per turn `turnNN.cacheRead` and
`turnNN.fresh`. A live provider's time to first token, and whether its cache does what the rule says, are not measured
here: a handful of live runs outside the harness settle that.

### Student and compatible-server prompt budgets

OpenAI and Anthropic run every step against scripted providers. The following profiles measure the first
turn of every scenario on both fixtures. The actual adapter captures its request and receives a scripted
final answer. A request that cannot fit the window fails the case. These measurements need no model,
credentials or running server.

- `local-0.8b` and `local-2b` exercise the on-device loader input with 12,288 and 16,384 tokens allocated
  respectively. The smaller allocations test memory pressure. The students can use larger windows.
- `siteorigin` uses the hosted Qwen4 profile and the service's native tool schemas.
- `local-json` and `local-json-32k` use a general compatible server with grammar-constrained JSON and
  12,288 and 32,768 tokens respectively.

Every profile, cloud ones included, reports its first turn's budget (`prompt-budget.ts`): `systemTokens` (the system
prompt), `selectedTools` and `toolTokens` (the tools selected for the turn, as schemas, or for constrained JSON as the
signatures and instructions the model reads), `firstTurnTokens` (the whole input, as the app estimates it to fit a run
into the window), `windowTokens`, and the body as sent: `firstTurnWireBytes`, `firstTurnWireTokens`, and on
constrained JSON `responseFormatBytes`, the grammar the server enforces and the model never reads.

## The preview bridge

`npm run perf:bridge` (`bridge.ts`, `bridge-bench.ts`, `bridge-probe.js`) counts the work the preview bridge
(`src/runtime/bridge.client.js` and `src/runtime/bridge/`) does inside the page each time something sets it off, on
generated pages of 500 and 2,000 placements. It needs no build, no Electron, no Vite and no network: the bridge is
bundled with esbuild as the preview server serves it, and loaded into headless Playwright Chromium (`npx playwright
install chromium` once) behind routed origins that answer nothing else. The default run takes about 10 seconds on a
current laptop.

The page is `--nodes` elements the editor marks (`data-so-node`), sections of up to ten placements, each card holding a
heading and text the editor does not mark, above unmarked room to scroll into. A probe the page runs before the bridge
loads wraps `querySelectorAll`, `querySelector`, `getComputedStyle` and `requestAnimationFrame`. The host page around the
frame plays the editor: it puts the canvas in Edit with `mode`, posts each `track` to the frame as the editor does,
answers each `hover` the bridge reports with the `track` for it, hands the bridge a `stylePort`, and counts every
message the bridge posts.

| Scenario (`--scenario`)                 | Trigger                                                                                            | Checked                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `hover`: pointer hover                  | the pointer moves onto another placement, and the editor answers the bridge's `hover` with `track` | a `hover` naming it, and an outline of it |
| `select`: selection rect refresh        | the editor selects another placement with `track`                                                  | its outline and spacing reported          |
| `scroll`: scroll tick                   | the page scrolls by one step with a placement selected                                             | the selection's outline at the new scroll |
| `mutation`: unmarked attribute mutation | an attribute nothing watches changes on an unmarked element, with a placement selected             | the attribute changed                     |
| `style`: style-preview update           | a style picked in the Inspector replaces the one shown, sent over the style port                   | the element shows the new value           |

Each sample is the trigger and the two animation frames after the events it sets off, closed after a task so every
callback of the second frame has run. A frame callback counts for the sample it was asked for in, so one asked for
before the sample is not the trigger's. Work the page's own timers do later (the forms report a new stylesheet sets
off, 100 ms on) is let finish between samples, and is not counted. Each row is the median of `--iterations` samples
(default 5) after `--warmup` (default 1):

- **sync ms**: time in the trigger's handlers: an event's, from a listener added before the bridge's to one added after
  them, and the style port's message handler; for the mutation, from the change through its microtask checkpoint,
  where an observer that saw it would run. The page is cross-origin isolated, so its clock reads to a few microseconds.
- **frame ms** and **frames**: the bridge's animation-frame callbacks in the sample, and their time.
- **qSA** and **qS**: `querySelectorAll` and `querySelector` calls, on any element.
- **marked walks**: those lookups made from the document, its root or its body for a selector naming a `data-so-*`
  attribute, a measure of whole-page traversals: such a lookup walks the page, whether or not it finds anything.
- **gCS**: `getComputedStyle` calls, a measure of style-flush pressure (a call can reuse styles already worked out, and
  geometry reads can flush layout too, uncounted).
- **messages** and **bytes**: what the bridge posted to the editor, and its size as UTF-8 JSON.

A sample whose check fails, whose trigger never reached its handlers, that ran no frame where the bridge measures in one,
in which the page threw, or that does not finish fails the run (exit 1) rather than reporting less work; a run that cannot start
exits 2. `--json` prints the whole run, every sample and the message types, in place of the table: run it as
`npm run --silent perf:bridge -- --json` so npm adds nothing before it. `--scenario` picks scenarios and `--nodes` the
page sizes, each a comma-separated list. `tests/unit/perf-bridge-browser.test.ts` runs every scenario on a small page, so a
change that leaves the benchmark measuring nothing fails there.

## Help search

`npm run perf:help` (`help.ts`, `help-bench.ts`, `help-child.ts`) measures what searching Studio Help costs and shows
that nothing of it stays once it is idle (#5813). It needs `npm run build` and no network, project or AI provider. It
runs the app's own Help service (`src/main/help/service.ts`) over the built task thread and the built Help files, in
fresh processes of Electron's binary run as Node, so V8 and Node are the app's. The default run takes about two minutes.

```sh
npm run perf:help                           # the Help this build ships
npm run perf:help -- --articles 100         # and the same with 100 synthetic articles added, compiled into .tmp/
npm run perf:help -- --trials 1 --cycles 30 --idle 500   # a long run of loads and idle exits
```

`--trials` (default 5) is the number of processes, `--cycles` (8) how many more times each loads search after the first
idle exit, `--warm` (50) its warm searches, `--idle` (2000 ms) the idle time in place of the app's three minutes, and
`--out` the JSON file (default `.tmp/perf/help-<time>.json`). Neither output holds a question, an article or a path. The
three minutes themselves are tested on fake time, through the same cleanup (`tests/unit/help-service.test.ts`).

**What fails a run** (exit 1) is what must hold on any machine: listing and reading start no thread; callers at once
share one; a thread reads each Help file once, and the main isolate none that only search needs; an idle thread ends, and
the next search loads once and finds the same sections; a search with the index missing, or whose thread is lost, is
answered as unavailable and the next one works; and a process with an idle or loading thread ends by itself. After the
last cycle the main isolate's heap snapshot must hold none of the tokenizer's word pieces, the index's labels or a search
file's unparsed text. The first two are looked for in the loaded thread's snapshot too, so a check that stops seeing
them fails. Those checks run in a process of their own, apart from the timed ones. Two sizes are limits too, each far
above the noise: over the cycles the main isolate may not grow by what one loaded thread holds, nor keep array buffers
the size of the smallest semantic file. No time and no other memory figure fails a run.

**Reading the memory.** The live figures are what V8 counts after a collection, for the main isolate and for the
thread's. The system's figures also hold what allocators keep to use again after the thread has gone, so they stay
above the start. What matters is that they stop rising. On macOS read the physical footprint, not RSS ("Memory", above).

Measured on 2026-12-15 on an M4 Max (14 cores, 36 GB, macOS, busy with other work), Electron 45.6.1, with
`npm run perf:help -- --articles 100`. Medians of 5 trials, with the lowest and highest:

| Measure                                                     | Target      | 3 articles, 16 sections (shipped) | 103 articles, 616 sections |
| ----------------------------------------------------------- | ----------- | --------------------------------- | -------------------------- |
| Help files in the package                                   | under 10 MB | 0.75 MB                           | 3.91 MB                    |
| Cold search, first of the process                           | 200 ms      | 98 ms (92 to 112)                 | 168 ms (165 to 262)        |
| Cold search, after an idle exit                             | 200 ms      | 71 ms (67 to 115)                 | 151 ms (132 to 597)        |
| Warm search                                                 | 30 ms       | 0.12 ms (0.03 to 1.05)            | 0.41 ms (0.05 to 3.04)     |
| Main event loop's longest hold-up in a cold search          |             | 1.1 ms (0.4 to 1.7)               | 0.9 ms (0.7 to 5.2)        |
| Live in the loaded thread                                   |             | 8.1 MiB                           | 11.3 MiB                   |
| Live in the main isolate, first idle exit against the start |             | +0.4 MiB                          | +0.5 MiB                   |
| The same, over 8 more loads                                 |             | +0.2 MiB                          | +0.2 MiB                   |
| Highest RSS sampled around the first cold search, against the start |             | +43.5 MiB                         | +72.3 MiB                  |
| Footprint with the thread loaded, against the start         |             | +26 MiB                           | +54 MiB                    |
| Footprint after the first idle exit, against the start      |             | +17 MiB                           | +33 MiB                    |
| Footprint after 8 more loads, against the start             |             | +16 MiB                           | +26 MiB                    |

The main isolate's small growth levels off: in one run of 30 loads it came to 0.2 MiB, with under 1 KiB over the last five.
The slow cold searches in the larger Help (597 ms at worst) came while other work held the machine's cores.

`tests/e2e/help-search.mjs` checks the rest in the launched app: launching, listing and reading start no search thread,
the editor and the main process keep running through a cold search, and quitting ends the app with a search thread idle
or loading.

## Editor panel renders

`npm run perf:render` (`render.ts`, `render-bench.ts`, `render-page.ts`, `render-types.ts`) counts the React commits and
render time the editor's panels spend on each of its high-frequency actions, over the real store (`src/renderer/src/store.ts`).
It needs no build, no Electron, no Vite server and no network: `render-page.ts` is bundled in memory by Vite's build
with the editor's stylesheets and React's production profiling variant (`react-dom/profiling` in production mode: the
renderer the app ships, with `<Profiler>` reporting), and loaded into headless Playwright Chromium (`npx playwright
install chromium` once) behind routed origins that answer nothing else. The default run takes about 14 seconds on a
current laptop; the table's header says how long the scenarios took, and how long bundling and loading the themes took
before them.

Each page mounts Layers, the Inspector, the Canvas, Chat, the Toolbar and the StatusBar side by side, each in a
`<Profiler>` of its own, on a new blank project showing the `layers` scenario's page of 400 nodes (`layers-page.ts`: 16
sections of 25, seeded so it is the same project every run) and a conversation whose last reply is still streaming.
Scenarios that start from the same place share a page (`RENDER_PAGES`: the keystroke and the save; the hover, the
selection and the rects; the stream), each set up afresh before its samples.

- **The preload** is a stand-in that answers each call the panels make as main would (the AI providers, which App loads
  as the editor starts, and Chat then shows as connected), and answers `project.apply` as main does: the edit applied by
  the engine, recorded in History, the new snapshot delivered as its own message, then the reply. A call it has no
  answer for fails the run, naming it, so a panel is never measured doing less than it does because main said nothing.
- **The preview** is a stand-in page that answers the canvas as the bridge does: it says it is ready, answers each
  `track` with a `rects` report of a box for each element named, and once told of a save reports the revision shown
  two frames on (`revisionApplied`). The benchmark counts only the messages the canvas would accept from it (the
  bridge's own `acceptMessage`), so a check never passes on a report the canvas dropped.

| Scenario (`--scenario`)           | Trigger                                                                                       | Checked                                                                    | Must render       |
| --------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------- |
| `keystroke`: content keystroke    | a character typed into the selected heading's Text field (its `input` event)                  | React rendered the field with it, and nothing was saved                    | Inspector         |
| `save`: content save (field left) | the field left after a character typed (the typing is not counted), saving it                 | the project holds the text at the next revision, in History, and previewed | Inspector, Layers |
| `hover`: layer hover              | another heading hovered, as a Layers row sets it (`setOverlay({ hover })`)                    | the canvas took the page's box for it, and draws the hover outline         | Canvas            |
| `select`: selection change        | another heading selected, as a Layers click does (`showLayer`)                                | its Layers row selected, its Text field shown, the selection box drawn     | Inspector, Layers |
| `rects`: overlay rect update      | the page's `rects` report with the selection's box moved, as the bridge sends while scrolling | the overlay holds the new box, and the outline moved as far as it did      | Canvas            |
| `stream`: AI streaming chunk      | a piece of the reply's text, as main sends it (`applyAiEvent`)                                | the reply ends with it, and the chat shows it                              | Chat              |

The `rects` report is dispatched on the editor's window as a message from the preview's frame, with the frame's origin
and session, so the canvas takes it as the bridge's. Each sample is the trigger, what it waits for, and everything it
set off until nothing has rendered for a short quiet window of the scenario's own (longer for a selection, whose Layers
row scrolls into view 60 ms on). A commit that lands after a sample closed, before the next trigger or in a
longer wait after the scenario's last sample, is counted by none and fails the run. Every row is `--iterations` samples (default 10) after `--warmup` (default 2):

- **commits**: React commits that reached any panel, over the samples, and per sample at the middle.
- **p50 ms** and **p95 ms**: each sample's render time (React's `actualDuration`, summed over its commits), nearest-rank.
  The page is cross-origin isolated, so its clock reads to a few microseconds.
- per panel: how many commits re-rendered it over the samples, and their time: the panels a change reaches that do not
  show it are the ones to look at.

A sample that threw, whose check fails, that committed nothing, that came after uncounted commits, or that left a panel
which must show it unrendered fails the run (exit 1) rather than reporting less work, as does a page that threw, a
preload call with no answer, or a scenario that does not finish; a run that cannot start (Chromium missing, the page
never loading) exits 2. `--json` prints the whole run, every sample and the preload calls each page made, in place of
the tables: run it as `npm run --silent perf:render -- --json` so npm adds nothing before it. `--scenario` picks
scenarios, a comma-separated list. `tests/unit/perf-render-browser.test.ts` runs every scenario, so a change that leaves the
benchmark measuring nothing fails there.

## The trace format

With `SITEORIGIN_PERF_FILE` set, the main process appends one JSON record per line, its own and the editor's (which sends
them over IPC). Unset, no file is opened, no IPC channel is registered and every hook returns at once. The format is in
`src/shared/perf.ts`:

- `t`: when it happened (a span's end), epoch ms with sub-millisecond precision, on one clock for both processes.
- `kind`: `meta` (once, about the process), `mark` (a point) or `span` (a stretch of work, `ms` long).
- `name`, `proc` (`main` or `renderer`), `pid`, `seq` (the order records reached the file), `attrs` (small values: a
  revision, a count, a mode).
- `c` on a mark: every counter of its process, cumulative. `dc` on a span: what each counter gained while it ran.

Counters: `fs.writes`, `fs.durableWrites`, `fs.fsyncs` (`src/main/project/fsutil.ts`), `files.read`, `files.hashed`
(project, generated and theme pack files) and `files.hashedBytes` (the bytes those hashes ran over), `favicon.read`,
`favicon.readBytes` and `favicon.hashedBytes` (the site's favicon picture read and hashed to make its icons,
`src/main/project/site-icons.ts`; not in `files.read`), `media.reads` and `media.readBytes` (a picture or other media
file the main process read to answer about it or keep it: a library image's metadata or web-sized copy, `readLibraryImage`
in `src/main/export.ts`; the favicon; a saved version's media and its objects, `src/main/project/versions.ts`; a file
being imported or reviewed for import, `src/main/project/assets.ts`), `files.stats` (a
project file looked at by its path without being read: a stat, an lstat, or a handle opened for its stat alone;
`src/main/project/stable-read.ts` and the session's publication), `fs.syncCalls` (synchronous filesystem calls on the
main process's event loop by path containment, `safeJoin`, the server-hook check and the publication), `docs.read` (canonical document files read from the project folder, also
counted in `files.read`; `src/main/project/documents.ts`), `export.filesRead`, `export.bytesRead` (what an export reads
in the main process, `src/main/export.ts`), `export.filesCopied` (files and links its copies made, `copyTree`), `deploy.filesRead`, `deploy.bytesRead`, `deploy.bytesHashed` and `deploy.bytesSearched` (what listing a built website for a host read, hashed and searched for the user's secrets, `src/main/hosting/publish.ts`), `deploy.uploadReads` and `deploy.uploadBytes` (the files an upload read again), `export.pagesChecked` (pages of a built website opened in a browser before it is delivered, #1534), `publishing.filesListed`, `publishing.filesHashed` and `publishing.bytesHashed` (the project files a read of the publishing state listed, and the hand-written ones it hashed, `ProjectSession.authoredDigest`), `ipc.projectChanged.sends`, `ipc.projectChanged.bytes` (as
IPC serializes the snapshot), `ipc.aiEvent.sends`, `ipc.aiEvent.bytes` and `ipc.aiEvent.unsized` (the assistant's
events, sized the same way), `compile.files` and `compile.svelte` (Svelte files a build check looked at, and the
compiler runs it made for them: `src/main/compile.ts`), `apply.docsCopied` (per applied edit, the canonical documents
its new state does not share with the old, `src/main/project/session.ts`), `docs.serialized` (canonical documents
serialized, `src/main/project/documents.ts`), `run.docsHashed` (documents an AI run's recovery marker hashed),
`session.reloadFromDisk`, `session.reloadUnchanged` (a reload that read the project and
found nothing changed), `tools.npmRuns` (npm runs that set up a project's website tools), `tools.idealTrees` (the npm
dependency trees worked out to check what they need, `src/main/runtime/manager.ts`), `catalogue.images` (catalogue pictures asked of main by the renderer), `thumbs.requests` and
`thumbs.bytes` (Insert's thumbnail requests and their answers as IPC serializes them, `src/main/controller.ts`),
`thumbs.captures` (thumbnails photographed), `kept.wants` and `kept.shots` (kept pages asked for and photographed, `src/main/kept-pages.ts`), `hiddenPage.windows` (hidden windows made for a job, `src/main/hidden-page.ts`), `thumbs.keys`, `thumbs.brands` and `thumbs.keyMs` (thumbnail keys and brand
fingerprints worked out, and the time the keys took: `src/main/runtime/component-thumbs.ts`), `componentPreview.files`
and `componentPreview.bytes` (the files an isolated component preview was made of and their size, counted as it is
made, for every caller, `src/main/controller.ts`), `main.stalls` (main), `studio.frames` (frames Component Studio
loaded for a preview, renderer), and
`react.commits`, `react.renders`
(components rendered, counted from each commit's fibers), per panel marked with `timedPanel`
(`src/renderer/src/lib/perf-panels.tsx`) `panel.<id>.renders` and `panel.<id>.renderMs` (the time between two probes
React renders before and after the panel), `chat.messageRenders` (a Chat message rendered) and `chat.textParses` (model
text read into blocks), `chat.textParsedChars` (the characters those reads took in: a streaming reply's finished blocks
settle and are not read again, `src/renderer/src/lib/model-text.ts` `streamedBlocks`) and `chat.textBlockRenders` (a block of model text rendered, those inside a list
or quote included), `store.updates` (a change of the editor's state) and `store.selectorRuns` (a selector of a store
hook run, as its component renders or as the store tells it of a change, the harness's panel probes left out;
`src/renderer/src/store.ts`), `canvas.renders`,
`tree.instancesOf` and `tree.instancesOfNodes` (the editor's searches of every tree for a component's placements, and
the nodes they read), `walk.sampleContactFields` (the content fields the sample contact scan read), `walk.<name>` and `walk.<name>Ms` (the editor's walks over the whole project that `perfTimed`
times, `sampleContacts`, `headerNotices`, `assetLabels`, `tokenUses` and `seoDocuments`: how many, and their time), `canvas.rectReports`, `canvas.rectReportsSame` and `canvas.hoverReports` (the `canvas` scenario's), `canvas.dropShows`, `canvas.dropMeasures`, `canvas.dropMeasured` and `canvas.dropScrolls` (a drag
onto the page, `drag`'s), `layers.rows` (a Layers row rendered), `tree.findParent` and `tree.subtreeIds` (the editor's
calls of the two scans of a tree in `src/engine/tree.ts`, counted from zero), `seo.overviews` (the SEO overview worked
out for a project state), `seo.routes` (the website read for an entry's address in its search previews) and
`chat.starters` (the AI panel's starters worked out), each counted from zero (renderer). The main process also
watches its event loop every 20 ms and records each time the watch ran 50 ms or more late as a `main.stall` span of that
lateness (a block shorter than about 70 ms can go unseen).

A span's `dc` is everything the process counted while it ran, its own work and anything else running at the same time
(a lock heartbeat every 30 s, a workspace save 300 ms after a panel changes). A scenario keeps that out of its window:
the `edit` scenario waits for the workspace save its own panel choice set off before it starts.

## Adding a mark or a counter

- **Main process**: `import { perf, timed } from './perf'` (`src/main/perf.ts`). `perf.mark(name, attrs?)` for a point,
  `const end = perf.span(name, attrs?)` … `end(more?)` for a stretch, `perf.count(name, by?)` for a counter, and
  `timed(name, fn, attrs?)` to wrap an async function, which returns `fn` itself when marks are off.
- **Editor**: `perfMark(name, attrs?)` or `perfMarkOnce(...)` from `src/renderer/src/lib/perf.ts`; `perfCount(name, by?)`
  for a counter, which every later mark carries; `perfWork(name, fn, attrs?)` to time an update the editor makes with
  the React render and commit it sets off (a span ending in a microtask queued after `fn`, with the `commits` it took).
- **Workers** report to the main process by message, which marks on receipt (as `runtime.ready` and `runtime.published`
  are).
- **No cost when off.** A hook is an empty function then; anything costly to work out for one (serializing, walking
  state) goes behind `if (perf.on)` / `if (perfOn)`. Names are lowercase-first, dotted (`session.publish`). A mark that
  belongs to a revision carries `revision`, so a scenario can match it across processes.
- Never put paths, page text or snapshots in `attrs`, and never change what the app does because marks are on.
- A new counter, or a new mark, needs nothing more. Making an existing counter count something else (another read
  site, another kind of write) raises `PERF_COUNTERS_VERSION` in `src/shared/perf.ts`: results whose counters mean
  different things are then never compared.

## Adding a scenario

In `scenarios.ts`, add a `Scenario` and list it in `SCENARIOS` after the one it follows:

- `after`: `launch` for something done from Welcome, `open` for something done in the editor.
- `run(ctx)`: do what a person does through `ctx.win` (Playwright, real input; answer native choosers through the
  driver's desktop fixtures, never by patching `dialog`), bracketed by `ctx.mark('scenario.start' | 'scenario.end',
{ scenario })`, then check with `expect(...)` that the feature did its job, on what the person would see and on disk.
- `measure(trace)`: a `Collector`: `need()` each record the metrics depend on (a missing one fails the iteration),
  `since()` for times from the scenario's start, `span()` for spans, `count()` for counters from `dc` or the difference
  of two marks' `c`. Match records by revision or by the scenario's own boundary marks, never by "the next one".
- Prove the check can fail: break the feature on a throwaway commit, run three iterations, see the case reported as
  FAILED, then reset.
- Add a unit test of `measure` on a small trace (`tests/unit/perf-results.test.ts` has the pattern).

AI scenarios never call a live provider: start the scripted model server the driver uses (`MockOpenAIServer` in
`tests/unit/mock-openai-server.ts`) and point the app at it as `useScriptedProvider` in `tests/driver/session.ts` does,
in the scenario's `run` before its `scenario.start` mark (settings live in the profile, which is put back before every
iteration).
