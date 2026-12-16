# Releasing

A release is shipped by the `release` skill (`.agents/skills/release/`): run `/release` in Claude Code, optionally with the version (`/release 0.2.0`). After one question about the version it runs unattended:

1. **Pin and cut.** It pins `origin/develop` and cuts `release/vX.Y.Z` in its own worktree.
2. **Prove before tagging.** It dry-runs every OS whose packaging, signing, release scripts or dependencies changed since the last tag without a green dry run that built them (every OS for the first release, unless one already has), while analyst agents write the changelog from the PRs since the last tag (the first release's notes come from the README instead).
3. **Merge, tag, push.** It writes the `CHANGELOG.md` section, merges into `main` and back into `develop`, tags `vX.Y.Z`, and pushes all three together.
4. **Watch and recover.** It watches the three release workflows until every update feed carries the new version, recovering from failures with one restart as the plan (a second only for a failure the first couldn't have carried).
5. **Publish the notes.** It creates the GitHub Release with the changelog section.

The skill's `SKILL.md` and `references/ci-and-recovery.md` are the detailed runbook.

## Before a release, by hand

The skill proves the release pipeline; these need a person:

- [ ] The local stabilize pass (`/stabilize`) is green on the commit being released: typecheck, the unit, browser and slow suites, e2e, the build and the packaged smoke, on macOS.
- [ ] Smoke-test every advertised provider live (cloud runs cost money): `PROVIDER=openai npm run test:ai` for OpenAI and `PROVIDER=anthropic npm run test:ai` for Anthropic, each with its API key set, reading the logged replies as well as the exit code. For a local model, start its server and run `npm run eval:agent -- --live --provider local`.
- [ ] No theme ships with the app (#5017): people download themes from the theme catalogue, and a packaged build carries neither the releases committed in `resources/packs/` nor the development fixtures (`foundation-alt`) in `resources/packs-dev/`. Those are what the unit tests and a checkout's automated launches load (e2e, the driver), pinned by `resources/packs.lock.json`; a launch made by hand from a checkout gets its themes from the catalogue, as a packaged app does; the workflows only check them against the lock and never need studio-themes. The packaged smoke installs Foundation from a theme file made from its committed release, signature included, so it checks the release people download. Foundation's committed release is the one studio-themes published, signed, byte for byte (its pin names the commit of this repository it was built against, the key that signed it and its archive's SHA-256). Newer Foundation work reaches the versions of the app it runs in when studio-themes publishes it to the catalogue, with no app release; the committed release then follows it here, refreshed from that release with `npm run build:packs -- --release-dir=<dir>` by someone with a studio-themes checkout (CONTRIBUTING.md, "Theme releases") and landed through a pull request like any change, which the next item needs.
- [ ] On the commit being released, `npm run build:packs -- --check-catalogue` passes: the live theme catalogue's signed index offers this version of the app, as its newest release of each published theme committed here (Foundation), exactly the committed release (the version, manifest digest and archive the lock pins), and this version downloads and installs it from there into an empty themes folder, file for file the committed release. It checks the production catalogue a packaged app reads (`PRODUCTION_CATALOGUE_BASE_URL`; another only when named with `--catalogue-url=<url>`, never one `SITEORIGIN_CATALOGUE_URL` names) with the catalogue keys the app trusts, so it fails until studio-themes publishes a signed index there. If it fails, publish the committed release to the catalogue, or refresh the committed releases from the one it offers, before tagging.
- [ ] A packaged build of the commit being released (`npm run pack`), on a fresh profile with networking on, lists the live catalogue's themes and their site kits in New project, installs Foundation from it, and creates and previews a project from one of its kits. On another fresh profile with networking off, New project says a theme has to be downloaded first.
- [ ] Run the agent benchmark (`npm run eval:agent`; free with its scripted adapter; live with `-- --live --provider <provider> --model <model>`, which only prints the estimated cost until you add `--yes`).
- [ ] Root `LICENSE` (Apache-2.0) and `CONTRIBUTING.md` present. A source export that ships a first-party theme's sample pictures (public domain, CC0-1.0) carries `SAMPLE-PICTURES-NOTICE.md`; the static export doesn't need one.

And after it:

- [ ] Download each installer from `https://downloads.siteorigin.com/releases/` on a clean machine, install it, and on a fresh profile install Foundation from the theme catalogue (no theme comes with the app, #5017); then create a project with networking off (its website tools come from the toolchain the app ships, #3828, and its live preview shows), then with networking back on export it and build the export. On a second Mac, `scripts/release/verify-macos.sh D9674SJ8J4 <dmg>` checks a downloaded DMG the way the workflow did.

## The release workflows

A `vX.Y.Z` tag starts three independent workflows. Each runs every Vitest suite, unit, browser and slow (with Chromium, `--retry=3`; e2e stays in the stabilize pass), builds its OS's installers, and publishes them the moment its own run is green. On macOS (each architecture on its own runner, after signing and notarization) and on Windows, the build job also runs the packaged smoke test (`tests/e2e/packaged.mjs`) against the app it is about to upload: it launches with no system Node or Git and with no theme, loads its Git and image library, installs Foundation's committed release (signed with the production release key) from a theme file with no request to the catalogue, and creates and previews a starter project from it. It also searches and reads the app's Studio Help with the network refused (below). The Linux job, which has no packaged smoke, checks that its app carries no theme and checks the layout of its Help. A failure stops that OS's upload and publish, and keeps whichever of the window's screenshot and the app's log it got to as a `packaged-smoke-*` artifact (a launch that fails before the app writes either leaves none):

| Workflow | Builds | Feed |
| --- | --- | --- |
| `release-macos.yml` | For arm64 (`macos-15`) and x64 (`macos-15-intel`): a Developer ID signed, notarized and stapled DMG, and an update zip holding the same signed, notarized and stapled app, each verified | `latest-mac.yml`, listing both zips |
| `release-linux.yml` | An x64 AppImage | `latest-linux.yml` |
| `release-windows.yml` | An x64 NSIS installer, not Authenticode-signed yet | `latest.yml` |

A manual run with `dry_run` does everything but publish: `gh workflow run release-macos.yml --ref <branch> -f dry_run=true`.

Publishing (`.github/actions/publish-release`) uploads to the R2 bucket `siteorigin-builder-updates`, served at `https://downloads.siteorigin.com/`, in an order that never advertises a missing file:

1. **Version gate.** It refuses a version that isn't newer than the live feed's. An equal version means the OS already published it, and nothing is uploaded again.
2. **Installers first.** It uploads the installers under `releases/`, cached for good, and checks each is served at its full size.
3. **Feed last.** It uploads the feed's metadata, never cached, and checks the domain serves exactly that file.
4. **Website.** It tells the website to read the new feed, when that's set up.

A `vX.Y.Z-rc.N` or `-beta.N` tag publishes to `rc-*.yml` or `beta-*.yml` instead of `latest-*`. The feed files follow electron-updater's format and naming, and every build bundles the feed's address (`resources/app-update.yml`). The installed app reads it (`src/main/app-updates.ts`): it checks the feed 30 seconds after launch and four hours after each check ends (not while a downloaded update waits), and from Check for Updates… (in the app menu on macOS, in Help elsewhere); downloads a newer version on the same channel, checked against the feed's SHA-512; and asks to restart to install it. On macOS an update put off installs at the next quit; on Windows and Linux it waits for Restart to Install Update…, and an AppImage is copied beside the running one and renamed over it under the same name, so a copy that fails leaves the old one in place, and the new one starts once the old has exited. Windows and Linux installers are checked only against the feed's SHA-512 until they are signed (#3843): whoever controls the download domain controls what they install, as with a first download. A build run from the source and every automated launch never check.

## Studio Help checks

Studio Help is built into every app from `documentation/` (`scripts/help-build.ts`) and read from inside `app.asar`: no download, no account and no runtime beyond the app's own. None of them is required of a pull request; they are the focused ones to run when Help, its search or the packaging changes. The release workflows run the layout check and the packaged smoke, as the table under **Each target** shows; the editor's flows are e2e, run by the stabilize pass.

| What | Command | Kind |
| --- | --- | --- |
| The source | `npm run help:check` | Builds Help in memory and reports each problem by file and line |
| A lookup | `npm run help:check -- --search "do my WordPress plugins still work afterwards"`, `--read importing.wordpress#pictures` | What a search finds, and one section as the reader gets it |
| The build | `npm run build`, then `npm run help:check -- --built` | `out/main/help/` is this source's Help |
| The ranking | `npm run help:relevance` | Optional: the relevance set's scores (docs/help-search-relevance.md) |
| The package's layout | `npx tsx --tsconfig tsconfig.node.json scripts/release/verify-help.ts <app.asar> --built out/main/help` | A layout check, not a runtime test (below) |
| The packaged app | `npm run pack`, then `npm run test:packaged` | The runtime test: the packaged smoke |
| The editor's flows | `npm run build`, then `node tests/e2e/no-themes.mjs`, `node tests/e2e/help-search.mjs`, `node tests/e2e/export.mjs` | Headless, with a fake provider and no paid call |

**The layout check** (`scripts/release/verify-help.ts`) reads an `app.asar` without starting the app. It opens the archive's Help for the archive's own version as the app does: the manifest, catalogue, content and keyword index, the tokenizer, query data and postings, each the size and SHA-256 the manifest names, the postings bound to exactly those sections. Every one of them has to be packed inside the archive, the Help folder has to hold nothing else, and the task thread's entry (`out/main/thread-worker.js`) and the chunk it loads Help's search from, with every chunk that imports, have to be there. Given `--built`, the archive must carry the Help that folder holds, so an archive left from an earlier build fails. Each failure names its file. `tests/unit/help-artifact-check.test.ts` takes each of those away from a disposable archive in turn.

**The runtime test** is the packaged smoke (`tests/e2e/packaged.mjs`). On its clean profile, before a theme is installed, it runs the layout check on its own archive, then refuses and records every request to the network, from the editor and from the main process. Requests made through Node's own `http`, `https` or a task thread's `fetch` are out of the recorder's reach; the disconnected Linux run below shows Help still works with them failing, though not that none was tried. It opens Help › Studio Help, searches for WordPress, opens Import into this project at its heading and closes with Escape, with no file chooser and nothing handed to the desktop. It asks a question the archive's keyword index alone answers with nothing (`do my WordPress plugins still work afterwards`) and must get Bring the pictures too, which only the packaged semantic data finds, so a keyword answer standing in for a missing file fails. That section must read directly too. Each search is checked to have been given the Help inside `app.asar`, for this version, and nothing may have reached the network. At the end it searches again, so a Help search thread is running, and quits: the app must tell that thread to end, and exit by itself with code 0.

**The editor's flows** run in a checkout's build. `no-themes.mjs` reads, searches and follows Help at Welcome and in a project with AI off, and has a fake provider answer from Help at Welcome and in a project chat. Each answer cites the right section, which opens Help there and the place it is about, with no file chosen and nothing edited. `help-search.mjs` starts Help's search thread only for a search, and quits with one idle or loading. `export.mjs` checks that no export carries any of Studio Help's files.

**Each target:**

| Target | Archive | Layout check | Runtime test |
| --- | --- | --- | --- |
| macOS arm64 | `dist/mac-arm64/SiteOrigin Studio.app/Contents/Resources/app.asar` | In the packaged smoke | `release-macos.yml` (`macos-15`) and the local stabilize pass |
| macOS x64 | `dist/mac/SiteOrigin Studio.app/Contents/Resources/app.asar` | In the packaged smoke | `release-macos.yml` (`macos-15-intel`) |
| Windows x64 | `dist/win-unpacked/resources/app.asar` | In the packaged smoke | `release-windows.yml` |
| Linux x64 | `dist/linux-unpacked/resources/app.asar` | `release-linux.yml` | By hand, below |

**On Linux,** the release workflow runs only the layout check. To run the packaged smoke, offline, on a Linux x64 machine with Node 24 and Xvfb:

1. With the network on, install and build: `npm ci`, then `npm run pack -- --linux --x64`.
2. Disconnect: take the machine off the network, or run the rest in a container started with `--network none` that has the checkout, its `node_modules` and Xvfb.
3. Run `xvfb-run -a npm run test:packaged`. It finds the app at `dist/linux-unpacked/siteorigin-studio`, starts it with `--no-sandbox` and a fresh profile, and checks Help as above, then the rest of the smoke, none of which downloads anything.

## One-time setup

Repository secrets (Settings, Secrets and variables, Actions):

| Secret | Value |
| --- | --- |
| `MAC_CERTS` | The Developer ID Application `.p12`, base64-encoded |
| `MAC_CERTS_PASSWORD` | The `.p12` password |
| `APPLE_API_KEY` | The contents of the App Store Connect API key's `AuthKey_<id>.p8` |
| `APPLE_API_KEY_ID` | That key's ID |
| `APPLE_API_ISSUER` | The issuer ID shown above the key list in App Store Connect, Users and Access, Integrations |
| `APPLE_TEAM_ID` | `D9674SJ8J4` |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | An R2 API token with Object Read & Write on `siteorigin-builder-updates` only (Cloudflare, R2, Manage R2 API Tokens) |
| `R2_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
| `R2_BUCKET` | `siteorigin-builder-updates` |
| `WEBSITE_WEBHOOK_SECRET` | Optional: the bearer token the website's refresh-releases endpoint checks |

And one repository variable, optional: `WEBSITE_REFRESH_URL`, the website endpoint each publish POSTs to so it reads the new feed. Without it and the secret, the step skips with a notice.

The bucket is set up like Daintree's: location ENAM, Standard storage, the default rule that aborts incomplete multipart uploads after 7 days, the `r2.dev` URL off, and the custom domain `downloads.siteorigin.com` on the `siteorigin.com` zone.

## Signing

Only macOS is signed. Windows has no Authenticode certificate yet, so SmartScreen warns on the installer; AppImages are not signed.

The macOS workflow signs with the "Developer ID Application: Greg Priday (D9674SJ8J4)" certificate and notarizes with an App Store Connect **Team** API key (an individual key can't authenticate `notarytool`). Its build jobs fail before building if any of the six signing secrets is missing.

Locally, `npm run dist` signs with the Developer ID identity when it is in the keychain, or with `CSC_LINK` (the `.p12` path) and `CSC_KEY_PASSWORD`, and notarizes and staples the **app** when `APPLE_API_KEY` (the `.p8` path), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` are set. The DMG around it gets its own ticket only in the workflow; to do it locally, run the workflow's `xcrun notarytool submit <dmg> --wait --key <p8> --key-id <id> --issuer <issuer>` and `xcrun stapler staple <dmg>`. Without a certificate a macOS build is only ad-hoc signed. `scripts/release/verify-macos.sh --signed-only <team-id> dist/*.dmg dist/*.zip` checks a build signed without notarization.
