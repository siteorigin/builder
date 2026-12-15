# Contributing to SiteOrigin Studio

Thanks for helping. This guide covers setting up the app, the checks every change needs, and the few rules that keep projects safe and portable. The [README](README.md) describes what ships and has an architecture overview. To write or change Studio Help articles, see [documentation/AUTHORING.md](documentation/AUTHORING.md).

## Proposing a new integration

Before writing code for a new built-in service, please [search the issues](https://github.com/siteorigin/studio/issues) and join an existing discussion or [open an issue](https://github.com/siteorigin/studio/issues/new). Give the maintainers a chance to discuss whether the service belongs in Studio before you invest time in a pull request.

Tell us who would use it and what they want to do. Share any requests from site owners or explain what the service makes possible that existing options don't cover. Link to the service's setup and privacy documentation, and mention any connection you have to the provider. We welcome proposals from providers themselves.

Adding a service to Studio means taking responsibility for the integration as the service changes. We weigh demand and the value of built-in support against the work of testing and maintaining it. We also look at who runs the service, what data it collects and how visitors can control that collection.

If we agree on built-in support, link the issue in your pull request. Keep exports portable. Sites that leave the service off should include no code for it and make no requests to it. For analytics, use the [analytics test harness](#checks) to verify the service's own script on a generated site. Check that it counts visits correctly across page changes, respects consent and stops collecting when a visitor withdraws consent. Keep editor visits out of the reports.

For services that only need a script tag, a setup guide on the provider's site may be enough. With Developer mode on, authors can paste a snippet into **Site settings → Custom code → Head code**. When the consent banner is enabled, Studio holds those scripts until visitors accept analytics. The guide should cover any extra steps the service needs when a visitor withdraws consent.

## Setup

You need Node and npm: Node 24.15 or newer in the 24 line is recommended, and the pinned tooling also supports 22.22.2+ and 26+. The websites the app creates need nothing more: it bundles its own runtime for them.

```sh
npm ci
npx playwright install chromium   # on Linux add --with-deps, as CI does
npm run dev        # the app with hot reload, in a visible window
```

Playwright's Chromium is for the browser tests (`npm run test:browser`, the `*-browser.test.ts` files), which skip themselves without it, and for drawing the theme thumbnails when the committed theme releases are refreshed (below). The WebKit cases skip themselves too unless you also install WebKit (`npx playwright install webkit`, with `--with-deps` on Linux); CI does not run them.

`SITEORIGIN_USER_DATA=/some/folder` gives the app a separate settings and cache folder, which is useful for keeping test runs apart from your own projects. In development builds, `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` from the environment are used when no key is saved in Settings.

A launch from the source (`npm run dev`, `npm start`) reads the production theme catalogue at `https://themes.siteorigin.com/`, as a packaged app does, so you browse, install and update the themes people will. It loads none of the releases committed here either (below): like a packaged app, it starts with the themes installed in its profile, and gets Foundation from the catalogue the first time you choose one of its designs. `SITEORIGIN_CATALOGUE_URL=https://…/` points it at another catalogue (one signed with SiteOrigin's catalogue key), and `SITEORIGIN_CATALOGUE_URL=off` turns the catalogue off. Each catalogue's saved copy and history are kept apart, so pointing a launch elsewhere never makes the production catalogue refused afterwards. An automated launch (Playwright, `SITEORIGIN_HEADLESS=1`) never touches the network: it reads only the fixture its test names ([docs/themes.md](docs/themes.md), "The theme catalogue index").

## Theme releases

No theme comes with the app. Every first-party theme SiteOrigin offers, Foundation included, is made in the public [`siteorigin/studio-themes`](https://github.com/siteorigin/studio-themes) repository and published from there to the theme catalogue (#4976): releases signed with SiteOrigin's release key, listed in one index signed with its catalogue key, served from `https://themes.siteorigin.com/`. The app downloads a theme from the catalogue when someone chooses it, in New project, App settings → Themes or Site styles → Change theme ([docs/themes.md](docs/themes.md), "Installed themes" and "The theme catalogue index"). A theme file (`.sopack`) can still be installed by hand from App settings → Themes, but that is not how themes reach people.

A theme is published in studio-themes, and nothing here changes for it. There, a finished theme moves into `PUBLISHED_THEMES` (`themes/index.ts`), and the `release` skill (`.claude/skills/release/`) releases every theme listed: the Sopack workflow's production run (on `develop`, with `production` ticked) builds each one against the commit of this repository its `studio/` submodule pins and signs it with SiteOrigin's release key, the skill checks what was signed, and the Catalogue workflow uploads each new release exactly as it was signed (a version is published once, and never replaced), then a new index that lists them, signed with the catalogue key. studio-themes' AGENTS.md ("Publishing a theme") has the details. The app trusts only SiteOrigin's production keys, `TRUSTED_PACK_KEYS` for releases (`src/main/packs/signing.ts`) and `TRUSTED_CATALOGUE_KEYS` for the index (`src/main/packs/catalogue-index.ts`), and offers the listed, unrevoked releases that run in its version while the verified index is current ([docs/themes.md](docs/themes.md), "The theme catalogue index").

The two repositories pin in one direction only. studio-themes pins this repository as its `studio/` submodule, because it builds, checks and signs its releases and the catalogue index with this repository's own code (the pack format and loader, the authoring DSL, the release signature, `src/main/packs/catalogue-index.ts`), so each release is made against a known commit of this repository and checked as the app will check it. A change to this repository that a theme needs lands here first, and studio-themes then moves its submodule to it. This repository never pins studio-themes: a pin each way would make each repository's pin wait on the other's, every checkout and spotexec slot (which gets a one-commit `.git`) would have to fetch the submodule before it could run, and nothing here needs studio-themes to build, test or ship. `resources/packs.lock.json` names a studio-themes commit (`builderThemesCommit`), but only as the record of where the committed releases below were taken from, not a pin: nothing checks studio-themes out at it.

The releases committed here are for development and tests only, and are never packaged (#5017). `BUNDLED_PACKS` (`src/catalogue/pack.ts`) declares them once: Foundation, the tests' default theme, in `resources/packs/foundation/`, and its development fixture `foundation-alt` in `resources/packs-dev/foundation-alt/`. The unit tests, e2e, the test driver, screencasts, the agent evaluation and the other scripts load them, pinned by version and digest in `resources/packs.lock.json`; a launch you make by hand (`npm run dev`, `npm start`) doesn't, and reads the catalogue instead (above). To try the committed releases by hand, name their folders, `resources/packs` and `resources/packs-dev`, in `SITEORIGIN_DEV_PACKS` (below); the project CLI reads the themes installed in the app, as the app does, and `--themes-dir resources/packs` reads committed Foundation in their place (for a project made with that published release). Foundation's committed release is the one studio-themes published: the files of its signed `.sopack`, `pack.sig` included, exactly as people download it from the catalogue, so the tests run against that release and not one built here; its pin also names the commit of this repository studio-themes built it against, the key that signed it and its archive's SHA-256. A development fixture is never published, and is built here. You don't need studio-themes for any of this: `npm run dev`, `build`, `pack` and `dist` check the committed releases against the lock, and a release that has changed without its lock fails that check. `src/catalogue/` holds the authoring DSL, the pack and content formats and the starter list, but no theme.

Refreshing them starts in studio-themes, with the release that publishes Foundation's new version (above). Then, with a studio-themes checkout beside this one (a `studio-themes` folder next to this checkout, or next to the main checkout when you work in a worktree), or named by `SITEORIGIN_BUILDER_THEMES=/path/to/studio-themes`, at the commit the release was built from, with no uncommitted changes and its dependencies installed (`npm ci` there):

```sh
gh run download <run> -R siteorigin/studio-themes -n sopack-release -D .tmp/sopack-release
npm run build:packs -- --release-dir=.tmp/sopack-release
```

takes each published release committed here (Foundation's) from that output: its archive must be the one its `release.json` records, publishable, built clean from the checkout's commit, and signed by a key this app trusts; it is unpacked exactly as it was signed and loaded both as an installed theme and as the app loads a committed one. The development fixtures are built from the checkout against this checkout's code, with their thumbnails drawn (Playwright's Chromium). Only once every release has staged and loaded are the committed releases and the lock replaced. A refresh refuses a release whose theme and version the lock already pinned to another published release's digest, in the working tree or in any commit (so it needs the whole history, not a shallow clone): one version of a theme is one release, and a changed one is published under a new version. Commit the releases and the lock together. Without `--release-dir`, `npm run build:packs` only checks the committed releases, and takes out any release `BUNDLED_PACKS` doesn't declare or that sits in the wrong folder. A change here that stops the committed releases loading fails `tests/unit/committed-packs.test.ts`, and a change to them or to the lock makes Vitest select the whole unit suite (a force-rerun trigger in `vitest.config.ts`), so `npm run test:changed` stops and leaves that run to the stabilize pass.

Committing another theme's release here is only for one this repository's own development or tests need; a theme reaches people by being published, never by being committed here:

1. Add it to `BUNDLED_PACKS`: `{ id: '<id>', devOnly: false }` for a published release, after Foundation and before the development fixtures, or `{ id: '<id>', devOnly: true }` for a fixture built here, last. Foundation stays first, as the tests' default theme.
2. List it with the same `devOnly` in studio-themes' `BUNDLED_THEMES` (`themes/bundled.ts`), and run `npm run build:packs -- --release-dir=<dir>` against a studio-themes commit whose `BUNDLED_THEMES` lists exactly the declared IDs, with that commit's release build output holding a signed, publishable release of each one that is not a development fixture. It refuses a checkout that lists any other set, or disagrees about which are development fixtures.
3. Commit its release folder, the other refreshed releases and `resources/packs.lock.json` with the declaration, in one pull request.

The tests hold the committed releases, the lock and the loaded themes to that list, so nothing else names it. Removing one is the same in reverse: drop its entry on both sides and refresh, which deletes its release here and changes nothing in the catalogue.

To try a change in studio-themes, or a theme you are making there, without a release, build it there and start SiteOrigin Studio with that build output named in `SITEORIGIN_DEV_PACKS`, folders separated as in `PATH` (`;` on Windows):

```sh
SITEORIGIN_DEV_PACKS="$HOME/Projects/studio-themes/dist/packs:$HOME/Projects/studio-themes/dist/packs-dev" npm run dev
```

A packaged build reads the variable too. Every release in those folders loads through the app's loader, trusted as the app's own for that launch: it may bring Svelte code of its own without a signature, and one with the ID of a theme `BUNDLED_PACKS` declares takes the place of the release committed here where a launch loads that (an automated one), and leads the themes in the order `BUNDLED_PACKS` gives. An installed theme keeps its ID: remove it in App settings → Themes to load a development release of it. After a rebuild, App settings → Themes → **Reload development themes** loads them again without a restart: Insert, New project and the open project's theme styles follow at once (a project open read-only makes its files again once it can be edited), and its placed components offer the rebuilt versions under Update components. While development themes are loaded the status bar and the Welcome screen say so, and a release the loader refuses is listed with its reason on Welcome, in Site styles and in App settings → Themes. Nothing is committed and nothing reaches `resources/` or the lock. Automated launches ignore the variable unless the launcher also passes `SITEORIGIN_ALLOW_DEV_PACKS=1`, and the e2e harness drops both from the environment it inherits. More in [docs/themes.md](docs/themes.md), "Development themes".

To check such a theme without a person at the screen, run the theme check against the built app (`npm run build` first) with the build folder named: it loads the theme from the folder in a profile of its own (and fails unless that is where the theme loaded from), makes a project from each of its site kits in the kit's own style and the showcase (the theme's components on its category pages), and from its default kit in each style variation, exports each as a website (which builds it), then serves the exported pages (up to 40 a website, `--max-pages`) and opens each at 1280 and 390 pixels wide. Each case's editor and every page opened at both widths are screenshotted, and `report.json` lists each case's errors (the theme not loaded from the folder, a project not made, an export that failed, a page error, a failed request for the export's own files: they fail the run) and warnings (the export's own, console errors, a request to another host that failed, a page wider than the screen or with no text), with the themes the app loaded and refused. From a studio-themes checkout, `npm run studio:check -- <theme>` builds the theme and runs this check with it.

```sh
node tests/e2e/theme-check.mjs --dev-packs ../studio-themes/.tmp/dev-packs/packs --theme <id> [--starters <ids|all>] [--variations default|all|none|<ids>] [--sample-images] [--out <folder>]
```

An agent that would rather drive the app itself uses the test driver's MCP server (below), started with `SITEORIGIN_DRIVER_DEV_PACKS` naming the folders: `session_start` with `project: { theme, starter, variation? }` opens a new project made from that theme, and its reply lists every theme the app loaded (each with its starters and style variations) and every release it refused, with the reason.

Each release also records, in its `pack.json`, the code of the components that render the same without JavaScript, which lets a page built from them be served as plain HTML. The generator takes that record from a release committed here or one SiteOrigin signed, and ignores it in any other installed release. Which components count is declared once per theme in `STATIC_HTML_CHECKS` (`scripts/packs/locked-releases.ts`), after reading their code; `npm run build:packs` writes the SHA-256 of each one's code into the release's `pack.json` (so the lock's digest pins it), and the check above fails when a release's record and the declaration disagree. When a refresh changes the code of a component the committed release records as checked, it stops before replacing anything: read the new code, then run it again accepting each one it names (`-- --accept-static-html=foundation/hero.split`), or take a component that now needs scripts out of the declaration. Declare a component `static` only when its code needs no script for any value or variant it can be given.

What a theme ships beyond its components (page layouts, patterns, site kits, style variations, collection layouts and sample pictures), how themes mix, switch and redesign, and how themes are installed, from the catalogue or by hand from a `.sopack` file, are described in [docs/themes.md](docs/themes.md).

## Checks

After installing dependencies in a new checkout, run `npm run hooks:install` once to enable the repository’s pre-commit hook. It runs `npm run check:code` against the working tree and stops the commit if a check fails.

Run `npm run check:code` to check formatting, linting and dependency usage. Run `npm run format` to apply the formatter. Prettier covers the app, Workers, build scripts and tests, with generated files and byte-sensitive fixtures excluded. Oxlint checks for correctness issues. Knip checks for unused files and dependencies, undeclared dependencies and unresolved imports across SiteOrigin Studio and its Workers. `npm run check:boundaries` (`scripts/check-boundaries.mjs`) holds the layers of `src/` to their import boundaries: `src/shared/` imports only within itself, `src/engine/` and `src/generator/` import no Electron or `src/main/`, and `src/renderer/` imports no `src/main/`, Node built-ins or Electron, nor does any module it loads at run time. Its `ALLOWED` list holds the `src/shared/` imports that predate the rule; it only shrinks.

Every change needs:

```sh
npm run typecheck
npm test                  # the unit suite (vitest, tests/unit, browser and slow files aside)
npm run build             # the end-to-end scripts drive the built app in out/
node tests/e2e/<script>.mjs   # the end-to-end script that covers your change, when there is one
```

Add unit tests that cover the change, and give every bug fix a regression test that fails without the fix. Never weaken an assertion to make a change pass. `npm run test:browser` runs the browser suite (`*-browser.test.ts`: Chromium through Playwright) and `npm run test:slow` the slow suite (`*-slow.test.ts`: exhaustive sweeps, real subprocesses and large images); no change runs either, and the stabilize pass and the release workflows run both. Name a test that needs a browser `*-browser.test.ts`, and put one that spawns processes, encodes large images or sweeps hundreds of cases in a `*-slow.test.ts` file. `npm run test:e2e` runs the chain of end-to-end scripts listed in `package.json` (not every script in `tests/e2e/` is in it); pull-request CI runs only the unit tests the change can affect, on Linux, and the full suites are driven to green by a separate local stabilization pass rather than by every change.

The end-to-end scripts in `tests/e2e/` drive the real Electron app with Playwright and fail on the first broken step. A check for a tracked app bug can be wrapped in `knownFailure()`: it prints `!! KNOWN FAILURE` without failing the run, and prints a reminder to remove the wrapper once it passes. Each run of a script that uses the harness's `scratch()` creates a fresh scratch folder inside `WORK` (default: the OS temp folder) and deletes it when the script passes; a failed run keeps it and prints its path. Screenshots go to `SHOTS` (default: `so-e2e-shots` in the OS temp folder). Run one Electron script at a time.

Playwright launches are headless: the app never shows a window, takes focus or appears in the Dock, so tests never interrupt whoever is at the computer. `SITEORIGIN_HEADLESS=1` does the same for other drivers. When you are debugging a script yourself and want to watch it, set `SITEORIGIN_HEADED=1`, which takes precedence; never set it in a script. Test paths must not call `show()` or `focus()`. An automated launch answers every native chooser from the test, and records the links and reveals it would hand to the desktop instead of acting on them (`src/main/headless-desktop.ts`). Set chooser answers with the harness's `answerChoosers` (as `export.mjs` does) or the test driver's `desktop.setAnswers`; never patch Electron's `dialog` or `shell`. On Linux, run the scripts under `xvfb-run -a`.

Other scripts:

| Command                                              | What it does                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:export-build`                          | The export integrity test, plus a standalone `npm ci && npm run build` of the exported source (spec I07). Slower, and needs the npm registry.                                                                                                                                                                                                                                                                         |
| `npm run test:analytics`                             | Each analytics integration on a production build of a small site, opened in headless Chromium with the service's real script served from a local copy: every page counted once, with consent and without (#3608). Needs no app build. Its first run needs the npm registry and the services' own servers, to fetch their scripts into `.tmp/analytics-scripts/`; `-- --refresh` fetches them again.                   |
| `npm run test:ai`                                    | The real-provider agent test: OpenAI with `OPENAI_API_KEY`, or Anthropic with `PROVIDER=anthropic` and `ANTHROPIC_API_KEY`. It costs money: run it only when asked.                                                                                                                                                                                                                                                   |
| `npm run pack && npm run test:packaged`              | Launches the packaged app with a minimal `PATH` (so it relies on its bundled Node) and creates and previews a project. On a Mac it expects the arm64 build; set `APP_BIN` to the executable for any other layout. Unlike the scripts above, it uses `WORK` itself (default `so-packaged` in the OS temp folder), clears it at the start and leaves its screenshot there, so point `WORK` only at a disposable folder. |
| `npm run test:model-smoke`                           | An external model (Codex) takes the principal journey with only the test driver's MCP tools. It costs Codex usage: run it on purpose, after `npm run build` (see "Interaction coverage").                                                                                                                                                                                                                             |
| `DESIGN_CAPTURE=1 node tests/e2e/design-capture.mjs` | After `npm run build`: screenshots of selected editor states, most in light and dark, written under the OS temp folder or to `DESIGN_CAPTURE_DIR`; `tests/e2e/design/` has more capture scripts, each for one surface.                                                                                                                                                                                                |

Write end-to-end steps with `node:assert/strict` and the helpers in `tests/e2e/harness.mjs` (`eventually` instead of fixed sleeps, `MOD` for Cmd/Ctrl shortcuts), so a broken flow exits non-zero.

## Driving the app from Codex or another MCP client

The test driver the end-to-end scripts use (`tests/driver/`) is also a local MCP server, so Codex or any other MCP client can launch a disposable copy of the built app, look at it and use it as a person would, with no Playwright script. The server is `tests/driver/mcp.ts`: the client starts it and talks to it over stdio, and it is test tooling only, never part of the app or an exported site.

**Prerequisites**, from a fresh checkout:

```sh
git clone <this repository> studio && cd studio
npm ci
npm run build             # the server drives the built app in out/: build again after changing the app
```

Node 24.15 or newer runs the server's TypeScript directly. On Linux, start the client under `xvfb-run -a`, as for the end-to-end scripts, and let `DISPLAY` and `XAUTHORITY` through to the server: clients that pass on only a few variables, as Codex and the MCP SDK do, need them named (`--print-config` does this for Codex on Linux).

**Codex.** Print the server's entry for this checkout, with the full paths of your Node and the checkout filled in, and add it to `~/.codex/config.toml`:

```sh
node tests/driver/mcp.ts --print-config >> ~/.codex/config.toml
codex mcp list            # siteorigin_builder is listed
```

The entry looks like this:

```toml
[mcp_servers.siteorigin_builder]
command = "/usr/local/bin/node"
args = ["/path/to/studio/tests/driver/mcp.ts"]
cwd = "/path/to/studio"
startup_timeout_sec = 30
tool_timeout_sec = 300
# Codex asks before each tool that is not read-only, and `codex exec` refuses them. Uncomment to run them unasked:
# the app is a disposable copy, but in Developer mode it runs code a person writes, with your permissions.
# default_tools_approval_mode = "approve"
```

Keep `tool_timeout_sec` at 300 or more: starting a session can take up to three minutes on a cold machine. As printed, and unless your own Codex settings already approve them, Codex asks before each tool that isn't read-only, which is the safe default for an interactive session. `codex exec` can't ask, so it refuses those tools; uncomment `default_tools_approval_mode = "approve"` to let them run unasked. Only do that knowingly. The session is a disposable copy of the app in a temporary profile of its own, and its choosers only reach the session's own folders. But the tools can do anything a person can do in the app, and that includes turning on Developer mode and writing code that the project's preview runs with your user's permissions. Then start Codex anywhere and ask it to use the tools, for example:

> Use the SiteOrigin Studio MCP tools. Start a session at Welcome and tell me what the screen shows. Open New project, fill Project name with "MCP smoke", read the value back, and show me a screenshot of the dialog. Cancel with Escape. Use the old Project name ref again and report the error, then open the dialog again and fill the new field. Try a snapshot with maxNodes 0 and report the error. Then close the session.

**Other clients** launch it the same way: command `node` (or its full path), arguments `["/path/to/studio/tests/driver/mcp.ts"]`, stdio transport, and a per-call timeout of at least five minutes. As JSON, for clients that read an `mcpServers` object:

```json
{ "mcpServers": { "siteorigin_builder": { "command": "node", "args": ["/path/to/studio/tests/driver/mcp.ts"] } } }
```

**What the tools do.** There is one tool per driver operation, named with `_` for `.` (`ui.click` is `ui_click`), and each tool's description says its kind: `observe` looks at the app or session (a screenshot or `evidence_save` also writes a file), `act` does what a person could with real input, `fixture` prepares state no person made through the UI (chooser answers, sample files), and `session` manages the run. A call answers with the driver's own reply, both as structured content and as the same JSON in text. A failure is that reply marked as an error: `{ code, message, retryable, details }`, the same codes the Node tests see (`details.hint` often says what to do next, such as observing again after `STALE_REF`). `ui_snapshot` with `screenshot: true` saves screenshots, and `evidence_read` returns one by its id as an image. `ui_waitFor` waits for an element to appear or go. `wait_for` waits for a named condition (a save settled, the preview ready, an export finished), `project_summary` and `exports_inspect` check outcomes without the UI, and `evidence_log` and `evidence_save` return the run's record and write a replayable `replay.json`. `assistant_script` and `assistant_release` set what the scripted model answers (fixtures), and `assistant_observe` and `assistant_wait` read the assistant's runs by their IDs.

**A theme being made.** `session_start` takes `project: { theme, starter, variation?, sampleImages? }` in place of a fixture, and opens a new project made from that loaded theme: one of its site kits, `blank`, or `showcase`. Its reply (and `session_describe`) lists the themes the app loaded, each with its starters and style variations, and the releases it refused, with why. A development theme's folders reach the app only when the server itself is started with `SITEORIGIN_DRIVER_DEV_PACKS` naming them, as `SITEORIGIN_DEV_PACKS` takes them (`env` in the client's server entry): no request can name a folder, since a development release runs code of its own unsigned, and the caller's own `SITEORIGIN_DEV_PACKS` never reaches the app.

Each session runs headless in its own profile and workspace, by default with a scripted AI provider that costs nothing. Over MCP the window can't be shown and the artifacts stay inside the session's run folder (`keepArtifacts: "always"` keeps them after it closes; `session_close` says where). After `session_close`, the next `session_start` starts a fresh session. If the client disconnects, the app and every process it started are ended, and the run's folder is removed, except for the artifacts the session was asked to keep. Lifecycle messages go to the server's stderr. `HOST_LOST` means the session's host process ended: whatever that call did may or may not have happened, and `session_start` starts again.

`node tests/e2e/mcp.mjs` drives the same journey with the official MCP SDK client, as a regression test.

## Interaction coverage

`tests/coverage/interactions.ts` lists what a person can do in SiteOrigin Studio, one row per user intent: where it starts, the discoverable actions that do it (Welcome, the menus, the toolbar and command menu, panels, context menus, shortcuts, the preview, the chat), what proves it happened, the scenario it is proven in, the platforms and builds it applies to, the tests that prove it, and what is still missing with its owner. `node tests/coverage/interactions.ts --markdown` prints it as tables.

**A change that adds, removes or renames a way to do something updates its row**: the route, a proof (a test that takes that route and checks the outcome), or a gap with its owner. `npm test` holds the list to the app (`tests/unit/interaction-coverage.test.ts`): every action it can read from the source (the application menu on each platform, the writing menu, the command menu, the sidebar's views, the keys the editor's shortcut handler acts on, and the items of every menu the editor draws, one key standing for each file's items labelled wholly from data) must be a route of some row, and every such route must still exist. Every script in `tests/e2e/` must be linked from a row as a test that drives the app, and a proof's kind must fit where it lives. A proof in a script that declares steps names the one that proves the row, as all or a unique part of a declared `step()` (or `it()`) title; a unit test may be linked as a whole. A row that only screen captures prove needs a gap. The readers read the shapes the app uses today; an action written another way (a command built by a helper in another file, a key compared outside `handleShortcut`, preview keys such as a visitor's Back and Forward), and Welcome, toolbar and panel buttons, canvas gestures and the preview, which are listed by name, are not found from the source, so for those the rule is yours to keep.

`node tests/e2e/journeys.mjs` takes the principal journey through the test driver: from a fresh Welcome, a site created, edited, discussed with the assistant (a question, then an edit it may only make once allowed, declined and then allowed), undone and redone, exported, closed and opened again, with a cancelled chooser on the way. The session's record must prove the journey with its expected text and site names (`tests/coverage/journey-proof.ts`), and it is replayed in a fresh session, which must end with the same project and export.

`npm run test:model-smoke` gives the same journey, in words, to an external model: Codex, run in an empty folder in the OS temporary folder (outside any repository) with a read-only sandbox, no user configuration, rules or project documents, its own shell, browser, image, app, plugin and sub-agent tools turned off, and the driver's MCP server, whose tools are approved. Codex cannot list what it was given, so its transcript is the check: any tool other than SiteOrigin Studio's, even an attempt, fails the run, as does a transcript that cannot be read whole. SiteOrigin Studio tools can do whatever a person can in the app; Developer mode, where the app runs code a person writes with your permissions, is locked off in the sessions this test starts (`SITEORIGIN_DEVELOPER_MODE=locked-off`, which the driver passes to the app), the model is told to leave it alone, and a record that shows it reached for it fails the run and is not replayed. The session's own record must prove the journey by the same check as `journeys.mjs`, with this run's text and names, and it is replayed from Node in a fresh session, which must end with the edit saved and the site renamed. A replay that stops at a step the record marks as not replayable (the model clicked screenshot pixels, which it is asked not to) is reported as partial rather than failed. The assistant inside the app stays scripted, so only Codex usage is spent. `npm run test:model-smoke -- --probe` checks the setup with one tool call first, and `--no-replay` skips the replay (the verdict says so). Each run keeps its evidence in `.tmp/model-smoke/<run>/`: `transcript.jsonl` (every event, with host paths, the user's name, credentials and image data taken out), `report.md` (the model's own account, redacted the same way), `evidence/` (the session's `replay.json` and `app.log`, redacted the same way), `proof.txt` and `summary.json`. No screenshot is kept unless asked for with `--keep-screens`: pixels are not redacted, and a dialog can show a folder path. `MODEL` and `EFFORT` choose the Codex model and reasoning effort. How well a model builds sites is measured separately, by `npm run eval:agent`.

**Platforms.** Local runs, including stabilization, are macOS only for now. Rows for what only Windows and Linux have (Open Project Folder… and Quit in the File menu, and Ctrl+Y as the Edit menu's Redo key on Windows) are listed, but no local run exercises them; the packaged smoke test (`tests/e2e/packaged.mjs`) is the subset proven on a packaged build.

## Worktrees

Parallel work uses git worktrees, each with its own install. A new worktree starts without `node_modules`, and nothing installs it for you (the repository has no Daintree setup command): run `npm ci` in it before building or testing.

The Daintree assistant's `/work-batch` skill (`.daintree/assistant/.claude/skills/work-batch/`) works the issue backlog this way: `/next-batch` picks, one `/work` agent per issue opens a PR and sees its CI through, and `/merge-prs` lands them.

## Rules that matter

- **Every edit is an operation.** Manual and AI changes alike go through the typed operations in `src/shared/ops.ts` and the engine in `src/engine`. Don't write project files from the UI or the agent directly.
- **Generated output is deterministic and portable.** The same documents must generate the same bytes. Editor instrumentation never reaches project source or exports, and an exported project must build with plain `npm ci && npm run build`.
- **API keys stay in `api-keys.json`.** Keys are kept in the app's data folder, written with mode `0600` (user-only) on macOS and Linux; on Windows the data folder's permissions apply. The OS keychain (`safeStorage`) is never used by default or on a headless launch: it is only an opt-in the user turns on in Settings (`src/main/credential-protection.ts`, which every credential file is read and written through), so the app never prompts for it unasked. Never put a key in a project, a log, a tool result or an export.
- **The AI gets typed tools only.** No shell, filesystem or network access, and no image bytes are sent to a model.
- **Plain language in the UI.** The editor is for people who make websites (business sites, portfolios, blogs), not developers. Code features stay behind Developer mode.
- **Accessibility.** Every control is reachable and operable by keyboard, has an accessible name, and meets WCAG 2.2 AA contrast in light and dark themes.
- **Cursors.** The arrow on everything that operates the editor, its chrome on the canvas included; the hand only on a link that opens the browser (an `a[href]`, or a control with `data-external-link`: `MenuItem.external`, `ConfirmRequest.confirmExternal`, `TextLink.external`); a cursor of its own only where a drag or the text under it calls for one (`grab`, a resize cursor, `text`, `not-allowed`). Show that something can be clicked with its hover and pressed states. One rule in `src/renderer/src/styles/primitives.css` writes `cursor: pointer`; `tests/unit/renderer-cursor-css.test.ts` fails any other.
- **No AI attribution** in commits, pull requests or docs.

## Commits

Keep each commit to one coherent change, with the checks above passing. Commit messages follow the existing style: a type, an optional scope and a plain summary, such as `feat(renderer): make the media gallery findable` or `fix(agent): retry a rate-limited stream once`, with a few bullets on what changed and why.

Branch from `develop` and open pull requests against it, describing what changed for users and how you tested it, with screenshots for visible changes. No CI runs on pull requests: before you open one, run `npm run typecheck` and the unit tests your branch can affect with `npm run test:changed` (add `-- --sx` to run them on spotexec's Linux VMs when `spotexec supported` says `true`), and the e2e script that covers your change.

## Licence

SiteOrigin Studio is licensed under Apache-2.0, and the Foundation theme (`resources/packs/foundation/`) under MIT-0, because their components are copied into exported websites. By contributing, you agree that your contributions are licensed under the same terms as the code they change. Don't add assets or dependencies whose licences are incompatible, and keep the notices of anything redistributed. A first-party theme's sample pictures are always CC0-1.0 (the loader refuses any other licence for them), so the one notice a source export carries for them stays true.
