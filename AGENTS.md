# SiteOrigin Builder

Electron + React desktop editor that builds portable SvelteKit 3 / Svelte 5 websites. Canonical JSON documents under `siteorigin/` are the source of truth; the generator turns them into plain Svelte and CSS with no Builder runtime in the exported site. Manual edits and the AI assistant both go through the same validated `EditOperation` pipeline.

**Scope.** Brochure and content sites (business sites, blogs, portfolios, small publications) are the target: the defaults, starters and Foundation sections are built for them first. They are not the limit. A site can grow into its own code components, a Node.js server with API endpoints, outside data sources, Git-backed versions and live sessions with clients and collaborators, for authors working at a developer's level. Don't cut, refuse or narrow a feature because a brochure site wouldn't need it: judge it on whether it works, is reachable and is worth maintaining.

## Where the project is

We are working towards a full, highly polished 1.0 release for SiteOrigin's users. There is no written specification: the feature set is what ships, and the work now is polishing all of it, finding and fixing bugs and edge cases until every part of the app feels finished. Changes reach `develop` through pull requests: branch from `develop` and open the pull request against it. In a `/work-batch` run in Daintree (`.daintree/`), each issue that needs a change gets a `/work` PR, its agent sees the PR's CI through, and `/merge-prs` lands them. The exceptions are the `stabilize` skill (below), which pushes its fixes to `develop` itself, and the `release` skill, which merges each release into `main` and back into `develop`.

**Pre-release: no backwards compatibility.** Nothing has shipped, and every existing project is throwaway development data. Never spend effort keeping old projects, old document formats or old component definitions working: no migrations, schema-version bumps, compatibility shims, fallbacks for old shapes, or deprecation paths. Change the format or the contract directly and update the starters, fixtures and tests to match. An old project that breaks gets deleted and recreated. Compatibility work starts at the first public release.

**CI runs on pull requests only: the unit tests and the type check, on Linux.** The repository is public, and `.github/workflows/ci.yml` runs `npm ci` and the unit tests the pull request can affect (`vitest run --changed` against its base, following the import graph; the whole suite when `package.json`, the lockfile, the Vitest config, `tests/unit/setup.ts` or the workflow changes) on `ubuntu-latest`, with Chromium installed for the browser tests, for every push to a pull request, as the check `Unit tests`, beside a `Typecheck` check that runs `npm run typecheck`. A test that reads its input through `fs` rather than importing it is not reached; the stabilize pass catches those. Nothing runs on a push to `develop`, and CI has no e2e, build, packaged smoke, WebKit or other OS: keep it to that, and add no other workflow, unless asked. The other workflows are the release ones, `.github/workflows/release-macos.yml`, `release-linux.yml` and `release-windows.yml`: each runs the whole unit suite and builds its OS's installers (signed and notarized on macOS); a version tag's run then publishes them to R2, and a dry run by hand stops before that. Releases are shipped with the `release` skill (`docs/releasing.md`). An agent that opens a PR can watch its CI to a verdict (`gh pr checks <n> --watch`) and fix what its change broke: fetch before pushing, never force-push, and rerun only a clear flake. The rest of the test surface is owned by the local stabilize workflow (below).

## Testing

- `npm run typecheck` — the app's two tsconfigs and the relay's (`relay/tsconfig.json`).
- `npm test` — Vitest unit tests in `tests/unit/` (engine, generator, agent harness, sessions, codecheck, SVG, and the live session relay in Cloudflare's local simulator, offline).
- `npm run relay:dev` — the live session relay (`relay/`) on port 8787; copy `relay/.dev.vars.example` to `relay/.dev.vars` first. Point the app at `http://relay.localhost:8787` (not `127.0.0.1` or bare `localhost`): each room's preview is its own origin, `http://p-<label>.relay.localhost:8787`, and must be the same site as the viewer.
- `npm run test:e2e` — Playwright scripts in `tests/e2e/` that drive the built Electron app (`npm run build` first). `tests/e2e/ai.mjs` calls a live provider and costs money: run it only when asked. So does `tests/e2e/publish-live.mjs`, which publishes a fixture site as a static and a full site to real Vercel, Netlify and Cloudflare accounts (a token each in `SITEORIGIN_LIVE_VERCEL_TOKEN`, `SITEORIGIN_LIVE_NETLIFY_TOKEN`, `SITEORIGIN_LIVE_CLOUDFLARE_TOKEN`; a host without one is skipped), checks the live sites and deletes what it made: run it only on purpose, never in `npm run test:e2e` or CI.

**E2E runs headless, always.** The main process detects a Playwright launch (or `SITEORIGIN_HEADLESS=1`) and never shows the window, never takes focus, and keeps the app out of the Dock (`src/main/index.ts`). Nothing may pop up on the user's screen during tests: don't call `show()`/`focus()` on test paths. An automated launch answers every native chooser from the test and records the links and reveals it hands to the desktop instead of acting on them (`src/main/headless-desktop.ts`): set answers with the harness's `answerChoosers` or the driver's `desktop.setAnswers` rather than patching Electron's `dialog` or `shell`. `SITEORIGIN_HEADED=1` shows the window only when a human is debugging a script.

Definition of done for a change: typecheck green, unit tests covering the change added and green, and the one e2e script that covers the change run when there is one. Don't chase e2e failures outside your change. Bug fixes get a regression test that fails without the fix. Never weaken an assertion to make a change pass.

**Stabilization.** The whole tree — unit, e2e, build, packaged smoke — is driven to green by the `stabilize` skill (`.agents/skills/stabilize/`), run with Codex (`$stabilize`) or Claude Code (`/stabilize`), and only when a human invokes it. For now it is **local only, on macOS**; PR CI's unit tests are the only Linux run, and Windows has none yet. Failures in the full suites are fixed there, not by every change.

## Rules

- No AI attribution anywhere: no `Co-Authored-By` trailers, no "generated with" lines in commits or docs.
- No OS keychain or Electron `safeStorage` by default, and never a keychain prompt the user didn't ask for. Saved credentials live in `userData` files with mode 0600 (API keys in `api-keys.json`). Keychain encryption is only ever an opt-in the user turns on in Settings (#3200), and headless and automated launches never touch it.
- Live AI provider calls are expensive. Default model is OpenAI `gpt-6.2-sol`; prefer the fake-adapter tests in `tests/unit/agent.test.ts` and keep live runs to a handful.
- Exported sites must stay free of Builder lock-in: editor instrumentation lives only in `.siteorigin/cache/dev`, never in `src/`.
- Temporary output goes in `.tmp/` (gitignored), never the repo root.
- Never edit Foundation's committed releases by hand: `resources/packs/foundation/`, `resources/packs-dev/foundation-alt/` and `resources/packs.lock.json` are built output, and the next refresh from builder-themes undoes any edit made to them. A Foundation change is made in `siteorigin/builder-themes` (committed and pushed to its `develop`) and lands here through `npm run build:packs` (CONTRIBUTING.md, "Theme releases"), in the same pull request as the Builder changes it needs, one Foundation change at a time.
- Local product workflow runbooks go in `.workflows/` (gitignored): markdown files describing specific end-to-end user workflows and their linked issues so they can be re-run and verified once those issues land.

**The `design-review` label** routes an issue to `/design-review` (an expensive scored visual loop) instead of `/work`. Use it only when the job is taking a surface that works and making it look, work or interact better, so that the answer is an open design question worth iterating on. Never use it for something one agent can fix against a clear acceptance check: logic bugs, overflow or clipping with a known expected result, small CSS fixes, copy, i18n, or wiring a missing indicator or control.

## Audit and issue screenshots (R2)

GitHub CLI cannot upload local images into issue bodies directly, so visual evidence for GitHub issues and usability audits goes into the public Cloudflare R2 bucket `siteorigin-builder-audit`. The repository is public, so all objects in this bucket are served publicly by default at `https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev`.

Organize uploads in date-stamped folders (`YYYY-MM-DD/<category>/<filename>.png`, for example `2026-11-27/annotated/01-issue.png` or `2026-11-27/deep-dives/example.png`):

```bash
wrangler r2 object put "siteorigin-builder-audit/$(date +%F)/annotated/example.png" \
  --file path/to/example.png --content-type "image/png" --remote
```

Embed the resulting URL directly in GitHub issue markdown (`![Short description](https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/YYYY-MM-DD/annotated/example.png)`).

## Video screencast capture

Use the `screencast` skill (`.agents/skills/screencast/`, symlinked in `.claude/skills/screencast`) to record automated product footage through the headless Playwright Electron harness (`tests/e2e/` + `headless-desktop.ts`). Capture clean UI frames via CDP `Page.startScreencast` into a temporary binary spool and composite every output frame deterministically offline at exact `t = n / 30` via `sharp` + `ffmpeg` `rawvideo` into **Apple ProRes 422 LT (`.mov`)** Rec.709 editing masters for DaVinci Resolve (CPU-independent, zero loose PNG/JPEG frames left on disk). Keep every video identical: native 4K (`3840x2160`, `1920x1080` logical at `2x` DPR, 16:9) at `30 fps`, Light appearance by default (unless demonstrating dark mode), showing the full interface with our `36x45` px sub-pixel quintic-smoothstep Bézier cursor, tip-anchored press/ripple clicks, and spotlight highlighting (`spotlightLocator` / `dismissSpotlight`) instead of zooming. Store raw footage locally (outside Git and Dropbox, e.g. `/Volumes/Storage/SiteOrigin Builder/Video/`) with a `shots.json` cue log for syncing to audio-only narration; capture native OS chrome (menu bar Wi-Fi, Activity Monitor, Finder) manually when needed.
