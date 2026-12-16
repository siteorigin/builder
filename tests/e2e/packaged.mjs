// P01: the packaged app creates a project and previews it with no system Node or Git on PATH, makes the starter
// images' responsive copies in its media worker, and serves the preview with the packaged-only frame policy. It carries
// its own licence and the generated third-party notices, which Help > Third-Party Notices opens (#823), and its bundled
// Git writes and reads a versions repository from its own worker (#1152), and its task threads load their tasks from
// inside app.asar (#4276), and it reads the Help its build compiled, with the data for searching it by meaning, from
// inside app.asar too (#5789, #5804). On macOS its bundle also declares no camera, microphone, audio capture or Bluetooth use. It
// carries no theme (#2336, #5017): a clean install has none, and installs Foundation's published release, signed with
// the production release key, from a theme file, with no request to the theme catalogue. It ships with its Electron fuses flipped and its app.asar hash
// embedded, and starts that way (#3871); the rest drives a copy with Node's inspector allowed, which Playwright attaches
// through (packaged-app.mjs). A photo imported into the project gets its responsive copies, which only the packaged
// image library's native code can make; no sample photo's copies ship ready-made (#5061), so the starter's are made on
// this computer too. It ships the starter's tools installed, with this computer's native bindings, and no npm cache (#3827).
// Written for macOS, Windows and Linux. The macOS and Windows release workflows run it against the app they are about
// to publish, and a failure stops that OS's release (#3877); the local stabilization run takes it on macOS. APP_BIN
// overrides the executable.
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  answerChoosers,
  chooseMenu,
  copiesMade,
  desktopCursor,
  desktopEvents,
  desktopIntents,
  eventually,
  withTimeout
} from './harness.mjs';
import { assertHardened, inspectableCopy, startShipped } from './packaged-app.mjs';
import starterToolchain from '../../build/starter-toolchain.cjs';

/** The preview may be framed by the packaged editor's origin only, never by a loopback dev server. */
const PACKAGED_FRAME_POLICY = 'frame-ancestors app://editor';

const WORK = process.env.WORK ?? join(tmpdir(), 'so-packaged');
rmSync(WORK, { recursive: true, force: true });
// electron-builder's folder for each build: an Intel Mac's app is in dist/mac, an Apple silicon one's in dist/mac-arm64.
const defaults = {
  darwin: `dist/${process.arch === 'arm64' ? 'mac-arm64' : 'mac'}/SiteOrigin Studio.app/Contents/MacOS/SiteOrigin Studio`,
  win32: 'dist/win-unpacked/SiteOrigin Studio.exe',
  linux: 'dist/linux-unpacked/siteorigin-studio'
};
const executablePath = resolve(process.env.APP_BIN ?? defaults[process.platform]);
assert.ok(existsSync(executablePath), `the packaged app is at ${executablePath}`);
if (process.platform === 'darwin') {
  // The bundle that holds this executable: Contents/MacOS/<executable> beside Contents/Info.plist.
  const plistPath = join(dirname(realpathSync(executablePath)), '..', 'Info.plist');
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', plistPath], { encoding: 'utf8' }));
  const declared = Object.keys(plist).filter((key) => /^NS(Camera|Microphone|AudioCapture|Bluetooth\w*)UsageDescription$/.test(key));
  // The microphone alone, for on-device dictation (#4535).
  assert.deepEqual(
    declared,
    ['NSMicrophoneUsageDescription'],
    'the bundle declares microphone use, and no camera, audio capture or Bluetooth use'
  );
  assert.equal(plist.LSApplicationCategoryType, 'public.app-category.graphics-design', 'the bundle is in Graphics & Design');
  // The app's own identity (#5687): the name the Dock, the app menu and the permission prompts show, and its app ID.
  assert.equal(plist.CFBundleIdentifier, 'com.siteorigin.studio', 'the bundle has the app ID of its own');
  assert.equal(plist.CFBundleName, 'SiteOrigin Studio', 'the bundle is named SiteOrigin Studio');
  assert.match(plist.NSMicrophoneUsageDescription, /^SiteOrigin Studio /, 'the microphone prompt names the app');
  // siteorigin://open links (#4578): macOS hands them to the app the bundle says takes the scheme.
  assert.ok(
    (plist.CFBundleURLTypes ?? []).some((t) => (t.CFBundleURLSchemes ?? []).includes('siteorigin')),
    'the bundle declares the siteorigin:// scheme'
  );
}
/**
 * The system's own programs and nothing else, and no Git among them: Windows' folders have none, and elsewhere PATH is a
 * folder of links to everything in /usr/bin and /bin but git (macOS's /usr/bin/git stand-in included).
 */
function minimalPath() {
  if (process.platform === 'win32') {
    for (const dir of ['C:\\Windows\\System32', 'C:\\Windows']) assert.ok(!existsSync(join(dir, 'git.exe')), `no git in ${dir}`);
    return 'C:\\Windows\\System32;C:\\Windows';
  }
  const dir = join(WORK, 'path');
  mkdirSync(dir, { recursive: true });
  for (const from of ['/usr/bin', '/bin'])
    for (const name of readdirSync(from))
      if (!/^git(-|$)/.test(name) && !existsSync(join(dir, name))) symlinkSync(join(from, name), join(dir, name));
  assert.ok(!existsSync(join(dir, 'git')), 'no git on the app’s PATH');
  return dir;
}
// Launched by path, the app does not see Playwright's loader: SITEORIGIN_HEADLESS says a test drives it, so it stays
// off screen and answers its own native choosers (#494).
const env = { PATH: minimalPath(), SITEORIGIN_USER_DATA: join(WORK, 'u'), SITEORIGIN_HEADLESS: '1' };
for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'SystemRoot', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR'])
  if (process.env[k]) env[k] = process.env[k];
const args = process.platform === 'linux' ? ['--no-sandbox'] : [];
await assertHardened(executablePath);
await startShipped(executablePath, { args, env: { ...env, SITEORIGIN_USER_DATA: join(WORK, 'u-shipped') } });
const app = await electron.launch({ executablePath: await inspectableCopy(executablePath, join(WORK, 'app')), args, env });
let win;
// On Windows Playwright can wait forever for another frame from a hidden, idle packaged window. Capture the
// frame Electron has already painted, keeping the window hidden just as the editor's own screenshots do.
async function captureWindow(path, timeout = 30000) {
  if (process.platform !== 'win32') return win.screenshot({ path, timeout });
  const window = await app.browserWindow(win);
  const png = await withTimeout(
    window.evaluate(async (w) => (await w.webContents.capturePage(undefined, { stayHidden: true })).toPNG().toString('base64')),
    timeout,
    'capturing the packaged window'
  );
  assert.ok(png, 'the packaged window has painted a frame');
  writeFileSync(path, Buffer.from(png, 'base64'));
}

/** A question no section of Help has the words for, which only searching by meaning answers, with that section. */
const HELP_MEANING_ONLY = 'do my WordPress plugins still work afterwards';
const HELP_MEANING_ANSWER = 'importing.wordpress#pictures';
/** Where the main process notes each Help search thread that is told to end or ends, written as it happens. */
const HELP_THREADS = join(WORK, 'help-search-threads.log');
/** Whether the app was asked to quit with a Help search thread running, whose end the quit then has to show. */
let helpQuitWatched = false;
const appEnded = new Promise((done) => app.process().once('exit', (code, signal) => done({ code, signal })));

/**
 * Studio Help offline in the packaged app (#5816), on its clean profile before any theme is installed. The archive's Help
 * passes the release layout check (scripts/release/verify-help.ts), whose keyword index alone finds nothing for
 * `HELP_MEANING_ONLY`. Then, with every request to the network refused and recorded: Help › Studio Help opens, a search
 * for WordPress finds its import section, which opens at its heading, and Escape closes it, choosing no file and
 * handing nothing to the desktop. The search ran on Help's own thread, given the Help inside app.asar for this version,
 * and asked `HELP_MEANING_ONLY` it answers with `HELP_MEANING_ANSWER`, which only the packaged semantic data can find, so
 * a keyword answer standing in for a missing file can't pass. That section reads directly, too. Nothing was fetched.
 */
async function studioHelpOffline(resources) {
  const archive = join(resources, 'app.asar');
  const checked = spawnSync(
    process.execPath,
    [
      join('node_modules', 'tsx', 'dist', 'cli.mjs'),
      '--tsconfig',
      'tsconfig.node.json',
      'scripts/release/verify-help.ts',
      archive,
      '--built',
      join('out', 'main', 'help'),
      '--keyword',
      HELP_MEANING_ONLY,
      '--json'
    ],
    { encoding: 'utf8' }
  );
  const layout = JSON.parse(checked.stdout.trim().split('\n').pop() || '{}');
  assert.deepEqual(layout.problems, [], `the packaged Help passes the layout check: ${checked.stderr}`);
  assert.equal(checked.status, 0, 'the layout check passes');
  assert.deepEqual(layout.keyword?.[HELP_MEANING_ONLY], [], 'the packaged keyword index alone finds nothing for the question');

  // The network, refused and recorded: the editor's own requests, and the main process's. A task thread's own Node
  // fetch is out of its reach, which the thread is given no address for; a disconnected run (docs/releasing.md) covers it.
  let requested = null;
  await app.evaluate(({ BrowserWindow, net }, marker) => {
    const { Worker } = process.getBuiltinModule('node:worker_threads');
    const { appendFileSync, writeFileSync } = process.getBuiltinModule('node:fs');
    writeFileSync(marker, '');
    const seen = (globalThis.__packagedHelp = { requests: [], resources: [], started: 0, exited: 0, live: 0, restore: [] });
    // A request that would leave this computer. The app's own files (app://, served through net.fetch of file://) and
    // its loopback servers stay as they are.
    const external = (url) => {
      try {
        const { protocol, hostname } = new URL(String(url));
        return /^(https?|wss?):$/.test(protocol) && !['localhost', '127.0.0.1', '[::1]'].includes(hostname);
      } catch {
        return false;
      }
    };
    const urlOf = (input) => String(input?.url ?? input);
    const sessions = new Set(BrowserWindow.getAllWindows().map((w) => w.webContents.session));
    for (const ses of sessions) {
      ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, done) => {
        const out = external(details.url);
        if (out) seen.requests.push(details.url);
        done({ cancel: out });
      });
      seen.restore.push(() => ses.webRequest.onBeforeRequest(null));
    }
    const guard = (target, name) => {
      const original = target[name];
      target[name] = function (input, ...rest) {
        if (!external(urlOf(input))) return original.call(this, input, ...rest);
        seen.requests.push(urlOf(input));
        if (name === 'request') throw new TypeError('offline (packaged smoke)');
        return Promise.reject(new TypeError('offline (packaged smoke)'));
      };
      seen.restore.push(() => (target[name] = original));
    };
    guard(globalThis, 'fetch');
    guard(net, 'fetch');
    guard(net, 'request');
    // Help's search threads: what each search is given, and each thread's end, noted on the disk as it comes, since a
    // quit ends the inspector this reads through.
    const searching = new WeakSet();
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.task === 'help-search') {
        seen.resources.push(message.input?.resources ?? null);
        if (!searching.has(this)) {
          searching.add(this);
          seen.started++;
          seen.live++;
          this.once('exit', () => {
            seen.exited++;
            seen.live--;
            appendFileSync(marker, 'exit\n');
          });
        }
      }
      return post.call(this, message, ...rest);
    };
    const terminate = Worker.prototype.terminate;
    Worker.prototype.terminate = function (...args) {
      if (searching.has(this)) appendFileSync(marker, 'terminate\n');
      return terminate.apply(this, args);
    };
  }, HELP_THREADS);
  try {
    const cursor = await desktopCursor(app);
    await chooseMenu(app, ['Help', 'Studio Help']);
    const help = win.getByRole('dialog', { name: 'Studio Help' });
    const field = help.getByRole('searchbox', { name: 'Search Help' });
    await field.waitFor({ timeout: 30000 });
    await field.fill('WordPress');
    const result = help.locator('.help-results').getByRole('link', { name: 'Import into this project', exact: true });
    await result.waitFor({ timeout: 30000 });
    await result.click();
    const heading = help.getByRole('heading', { name: 'Import into this project', exact: true });
    await heading.waitFor({ timeout: 30000 });
    await eventually(async () =>
      assert.ok(await heading.evaluate((h) => h === document.activeElement), 'Help opens the WordPress import section at its heading')
    );
    assert.match(await help.innerText(), /add a WordPress site to a project that is already open/, 'the section reads as written');
    await win.keyboard.press('Escape');
    await help.waitFor({ state: 'detached', timeout: 30000 });
    const handed = (await desktopEvents(app, cursor)).entries.filter((e) => e.type === 'chooser' || e.type === 'intent');
    assert.deepEqual(handed, [], 'reading Help chooses no file and hands nothing to the desktop');

    const answer = await win.evaluate(
      (text) => window.builder.help.search({ requestId: crypto.randomUUID(), text, locale: 'en' }),
      HELP_MEANING_ONLY
    );
    assert.equal(answer.status, 'ok', `the packaged Help answers: ${JSON.stringify(answer)}`);
    assert.ok(
      answer.hits.some((h) => h.ref === HELP_MEANING_ANSWER),
      `searching by meaning finds ${HELP_MEANING_ANSWER}: ${JSON.stringify(answer.hits.map((h) => h.ref))}`
    );
    const read = await win.evaluate((ref) => window.builder.help.read(ref, 'en'), HELP_MEANING_ANSWER);
    assert.equal(read.status, 'ok', `${HELP_MEANING_ANSWER} reads directly`);
    assert.equal(read.section.heading, 'Bring the pictures too', 'the section read is the one asked for');
    assert.match(read.section.text, /does not recreate the site's plugins/, 'with its words');

    const seen = await app.evaluate(({ app: electronApp }) => ({
      appPath: electronApp.getAppPath(),
      version: electronApp.getVersion(),
      requests: globalThis.__packagedHelp.requests,
      resources: globalThis.__packagedHelp.resources,
      started: globalThis.__packagedHelp.started
    }));
    assert.equal(seen.appPath, archive, 'the packaged app runs from its own app.asar');
    assert.ok(seen.started >= 1 && seen.resources.length >= 2, 'the searches ran on Help’s own thread');
    for (const given of seen.resources)
      assert.deepEqual(
        given,
        { dir: join(archive, 'out', 'main', 'help'), appVersion: seen.version },
        'each search is given the Help inside app.asar, for this version'
      );
    console.log('help', `offline: WordPress opens its section; "${HELP_MEANING_ONLY}" finds ${HELP_MEANING_ANSWER} by meaning`);
  } finally {
    // Taken off, with every request it refused, a late one included. A failure above stays the one reported.
    requested = await app
      .evaluate(() => {
        for (const restore of globalThis.__packagedHelp.restore.splice(0)) restore();
        return globalThis.__packagedHelp.requests;
      })
      .catch(() => null);
  }
  assert.deepEqual(requested, [], 'Help asked the network for nothing');
}

/**
 * Right before the app is asked to quit: a Help search, so a search thread is running whatever ran out its idle time
 * since, and the note of thread ends emptied, so the quit's own shows.
 */
async function helpBeforeQuit() {
  const answer = await win.evaluate(
    (text) => window.builder.help.search({ requestId: crypto.randomUUID(), text, locale: 'en' }),
    HELP_MEANING_ONLY
  );
  assert.ok(
    answer.hits?.some((h) => h.ref === HELP_MEANING_ANSWER),
    'Help still searches by meaning'
  );
  const live = await app.evaluate((_, marker) => {
    process.getBuiltinModule('node:fs').writeFileSync(marker, '');
    return globalThis.__packagedHelp.live;
  }, HELP_THREADS);
  assert.equal(live, 1, 'one Help search thread is running');
  helpQuitWatched = true;
}

try {
  win = await app.firstWindow();
  await win.waitForSelector('.welcome', { timeout: 60000 });
  // The editor itself is served from the app's own origin, under its own content policy.
  const editor = await win.evaluate(() => ({
    origin: location.origin,
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? ''
  }));
  assert.equal(editor.origin, 'app://editor', 'the packaged editor is served from app://editor');
  assert.match(editor.csp, /default-src 'self'/, 'the editor page carries its content security policy');
  assert.match(editor.csp, /script-src 'self'(;|$)/, 'the editor runs only its own scripts');
  // Its policy also comes as a response header from app://editor, and neither carries the dev server's localhost (#3873).
  const page = await win.evaluate(() =>
    fetch(location.href).then((r) => ({
      status: r.status,
      type: r.headers.get('content-type') ?? '',
      csp: r.headers.get('content-security-policy') ?? ''
    }))
  );
  assert.equal(page.status, 200, 'app://editor serves the editor page');
  assert.match(page.type, /^text\/html/, 'as a page');
  assert.equal(page.csp, editor.csp, 'app://editor sends the same content security policy as a header');
  assert.equal(
    await win.evaluate(() => document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]').length),
    1,
    'the page carries the policy once'
  );
  assert.match(page.csp, /connect-src 'self'(;|$)/, 'the packaged editor connects only to its own origin');
  assert.doesNotMatch(page.csp, /localhost/, 'the packaged editor allows no dev-server connection');

  // With no Bluetooth use declared, macOS would end the app if a page reached for it.
  if (process.platform === 'darwin') assert.equal(await win.evaluate(() => 'bluetooth' in navigator), false, 'Web Bluetooth is off');

  // A packaged build registers none of the development-only builderTest handlers (#494). Driven by a test it still
  // answers its own native choosers, so a chooser nobody answered is closed and recorded, never shown on screen.
  assert.equal(await app.evaluate(({ app: a }) => a.isPackaged), true, 'this is the packaged app');
  const devHooks = await win.evaluate(() =>
    Promise.all(
      Object.entries(window.builderTest).map(([name, call]) =>
        call().then(
          () => [name, 'answered'],
          (e) => [name, String(e?.message ?? e)]
        )
      )
    )
  );
  assert.ok(devHooks.length >= 7, `the preload offers the builderTest calls (${devHooks.length})`);
  for (const [name, outcome] of devHooks)
    assert.match(outcome, /No handler registered for 'test:/, `a packaged build has no handler for builderTest.${name}`);
  assert.equal(
    await app.evaluate(() => typeof globalThis[Symbol.for('siteorigin.desktopFixtures')]?.events),
    'function',
    'the packaged app answers its choosers from the test'
  );
  const picked = await Promise.race([
    win.evaluate(() => window.builder.dialogs.chooseFolder('Choose a folder')),
    new Promise((_, reject) => setTimeout(() => reject(new Error('the folder chooser did not close within 10s')), 10000))
  ]);
  assert.equal(picked, null, 'an unanswered folder chooser chooses nothing');
  const choosers = await app.evaluate(() =>
    globalThis[Symbol.for('siteorigin.desktopFixtures')]
      .events(0)
      .entries.filter((e) => e.type === 'chooser')
      .map((e) => [e.title, e.outcome])
  );
  assert.deepEqual(choosers, [['Choose a folder', 'unanswered']], 'it was closed and recorded, not shown');

  // The app's own licence and the notices the build generated sit in its resources, on every platform (#823).
  const resources = await app.evaluate(() => process.resourcesPath);
  assert.equal(readFileSync(join(resources, 'LICENSE.txt'), 'utf8'), readFileSync('LICENSE', 'utf8'), 'the app ships its own licence');
  const notices = readFileSync(join(resources, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  console.log('notices', `${(notices.length / 1024).toFixed(0)} KB`, notices.match(/^Packages: .*$/m)?.[0]);
  // Each package and font is checked inside its own entry, so a label or a licence text from a neighbour cannot stand in.
  const entries = new Map(
    notices
      .split(`${'='.repeat(78)}\n`)
      .slice(1)
      .map((e) => [e.split('\n')[0], e])
  );
  const entry = (heading) => {
    const found = [...entries.entries()].find(([h]) => heading.test(h));
    assert.ok(found, `the notices have an entry for ${heading}`);
    return found[1];
  };
  // [heading, declared licence, a part it is included in, a line of its licence text]
  const listed = [
    [/^react \d/, 'MIT', 'compiled into the editor', /Permission is hereby granted/],
    [/^@codemirror\/view \d/, 'MIT', 'compiled into the editor', /Copyright \(C\) .*Marijn Haverbeke/],
    [/^@radix-ui\/react-dropdown-menu \d/, 'MIT', 'compiled into the editor', /Copyright \(c\) .*WorkOS/],
    [/^lucide-react \d/, 'ISC', 'compiled into the editor', /Copyright \(c\) 2013-present Cole Bemis/],
    [
      /^rolldown \d/,
      'MIT',
      'compiled into the editor',
      /--- THIRD-PARTY-LICENSE ---\n\n[\s\S]*github\.com\/rollup\/rollup[\s\S]*Copyright \(c\) 2020 Evan Wallace/
    ],
    [/^@oxc-project\/runtime \d/, 'MIT', 'compiled into the app', /Sebastian McKenzie/],
    [/^svelte \d/, 'MIT', 'shipped with the app', /Copyright \(c\) .*Svelte Contributors/],
    [/^isomorphic-git \d/, 'MIT', 'shipped with the app', /the 'isomorphic-git' authors[\s\S]*Permission is hereby granted/],
    [/^sharp \d/, 'Apache-2.0', 'shipped with the app', /Apache License/],
    [/^npm \d/, 'Artistic-2.0', 'npm, which sets projects up', /The Artistic License 2\.0/],
    [/^@sveltejs\/kit \d/, 'MIT', "the website starter's tools, shipped with the app", /Copyright \(c\) 2020 \[these people\]/],
    [
      /^Font: JetBrains Mono \(/,
      'OFL-1.1',
      'the font library',
      /The JetBrains Mono Project Authors[\s\S]*SIL OPEN FONT LICENSE Version 1\.1[\s\S]*PERMISSION & CONDITIONS/
    ]
  ];
  // No theme ships (#5017), so no font is listed as one a theme brings: each theme carries its own fonts' notices.
  assert.deepEqual(
    [...entries.values()].filter((e) => /^Included in theme packs: /m.test(e.slice(0, e.indexOf('\n\n')))).map((e) => e.split('\n')[0]),
    [],
    'the notices list no font from a theme'
  );
  for (const [heading, licence, part, text] of listed) {
    const e = entry(heading);
    // The header is the lines before the first blank one; the licence texts follow it.
    const header = e.slice(0, e.indexOf('\n\n')).split('\n');
    assert.equal(
      header.find((l) => l.startsWith('Licence: ')),
      `Licence: ${licence}`,
      `${heading} declares ${licence}`
    );
    if (part)
      assert.ok(
        (header.find((l) => l.startsWith('Included in: ')) ?? '').slice('Included in: '.length).split('; ').includes(part),
        `${heading} is listed as ${part}`
      );
    assert.match(e.slice(e.indexOf('\n\n')), text, `${heading} carries its licence text`);
  }
  // The starter's tools ship installed (#3827), in place of the npm cache of their tarballs the app used to carry: exactly
  // what the starter's lock installs on this computer, each native binding loading in the app itself (on a signed Mac,
  // with the app's signature on it) and listed in the notices with its licence.
  const toolchainDir = join(resources, starterToolchain.TOOLCHAIN_DIR);
  assert.ok(!existsSync(join(resources, 'npm-cache')), 'the app ships no npm cache');
  const starterLock = readFileSync(join('templates', 'sveltekit-brochure', 'files', 'package-lock.json'), 'utf8');
  assert.equal(
    readFileSync(join(toolchainDir, 'package-lock.json'), 'utf8'),
    starterLock,
    "the starter's tools are installed from the starter's own lock"
  );
  const [appPlatform, appArch] = await app.evaluate(() => [process.platform, process.arch]);
  assert.deepEqual(
    starterToolchain.treeProblems(toolchainDir, JSON.parse(starterLock), appPlatform, [appArch]),
    [],
    `the starter's tools are what its lock installs on ${appPlatform}-${appArch}`
  );
  const natives = starterToolchain.nativesFor(JSON.parse(starterLock), appPlatform, [appArch]);
  assert.ok(
    natives.some((l) => l.includes('rolldown')) && natives.some((l) => l.includes('lightningcss')),
    `the starter's lock binds Rolldown and Lightning CSS natively on ${appPlatform}-${appArch}`
  );
  const nativeFiles = [];
  const findNative = (at) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== 'node_modules') findNative(join(at, e.name));
      else if (e.isFile() && e.name.endsWith('.node')) nativeFiles.push(join(at, e.name));
    }
  };
  for (const location of natives) {
    const at = join(toolchainDir, ...location.split('/'));
    findNative(at);
    const { name, version } = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
    const notice = entries.get(`${name} ${version}`);
    assert.ok(notice, `the notices have an entry for ${name} ${version}`);
    assert.ok(
      notice.includes("Included in: the website starter's tools, shipped with the app"),
      `${name} is listed among the starter's tools`
    );
    assert.match(notice, /\n--- [^\n]+ ---\n/, `${name} carries a licence text`);
    if (name.startsWith('@rolldown/binding-')) assert.match(notice, /\n--- rolldown\/LICENSE ---\n/, `${name} carries Rolldown's licence`);
  }
  const loaded = await app.evaluate((_electron, files) => {
    return files.map((file) => {
      try {
        const mod = { exports: {} };
        process.dlopen(mod, file);
        return Object.getOwnPropertyNames(mod.exports).length ? null : `${file} exports nothing`;
      } catch (e) {
        return `${file}: ${e instanceof Error ? e.message : String(e)}`;
      }
    });
  }, nativeFiles);
  assert.deepEqual(loaded.filter(Boolean), [], "every native binding of the starter's tools loads in the app");
  // Its JavaScript loads as well: the tools' entry points, imported from inside the tree the way a project's code
  // resolves them, in a Node of their own.
  const probe = `const vite = await import('vite'); const { compile } = await import('svelte/compiler'); const kit = await import('@sveltejs/kit/vite');
console.log(JSON.stringify([typeof vite.createServer, compile('<h1>Hi</h1>', { generate: 'client' }).js.code.includes('Hi'), typeof kit.sveltekit]));`;
  const imported = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: toolchainDir, encoding: 'utf8' })
    .trim()
    .split('\n')
    .pop();
  assert.deepEqual(
    JSON.parse(imported),
    ['function', true, 'function'],
    "the starter's Vite, Svelte compiler and SvelteKit load from the tree"
  );
  console.log(
    'starter toolchain',
    `${natives.length} native bindings loaded:`,
    natives.map((l) => l.replace(/^node_modules\//, '')).join(', ')
  );
  // No theme ships with the app (#2336, #5017): neither the committed releases nor the development fixtures, nor any
  // ready-made sample photo copies (#5061). A clean install starts with no theme, and reports none missing.
  for (const dir of ['packs', 'packs-dev'])
    assert.ok(!existsSync(join(resources, 'resources', dir)), `the app ships no theme releases (resources/${dir})`);
  assert.ok(!existsSync(join(resources, 'starter-samples')), 'the app ships no ready-made sample photo copies (#5061)');
  const installedThemes = async () => {
    const c = await win.evaluate(() => window.builder.app.catalogue());
    return [c.packs.map((p) => [p.id, p.version, p.digest, p.signed, p.firstParty]), c.refused];
  };
  assert.deepEqual(await installedThemes(), [[], []], 'a clean install has no theme, and refuses none');
  // The packaged app knows SiteOrigin's catalogue (#4998), but an automated launch has no catalogue to fetch from: the
  // one service every catalogue request goes through (index, covers, repair) can't check, and asked to, fetches nothing.
  const themeCatalog = await win.evaluate(() => window.builder.app.checkThemeCatalogue());
  assert.deepEqual(
    [themeCatalog.state, themeCatalog.canCheck, themeCatalog.themes.length],
    ['unavailable', false, 0],
    'an automated launch of the packaged app fetches no theme catalogue'
  );
  {
    // New project says a theme is needed before anything can be made.
    const dialog = win.getByRole('dialog', { name: 'New project' });
    await win.locator('.welcome-hero').getByRole('button', { name: 'New project' }).click();
    const noTheme = dialog.locator('[data-notice="none-installed"], [data-notice="no-theme"]');
    await noTheme.waitFor({ timeout: 30000 });
    assert.match(await noTheme.innerText(), /No theme is installed yet|A theme has to be downloaded/, 'New project says a theme is needed');
    await win.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  }
  await studioHelpOffline(resources);

  // Foundation's published release (#5064), as a theme file, installed through the app's own installer: staged, its
  // signature checked against the keys this executable trusts (the production ones alone), then put in place.
  const sopack = join(WORK, 'foundation.sopack');
  // tsx's CLI run by this Node with no shell, so a WORK path with spaces reaches it whole on every platform.
  const made = spawnSync(
    process.execPath,
    [
      join('node_modules', 'tsx', 'dist', 'cli.mjs'),
      '--tsconfig',
      'tsconfig.node.json',
      'tests/e2e/fixtures/published-theme.ts',
      sopack,
      'foundation'
    ],
    { encoding: 'utf8' }
  );
  assert.equal(made.status, 0, `Foundation's published release is written as a theme file: ${made.stderr}`);
  const published = JSON.parse(made.stdout.trim().split('\n').pop());
  await answerChoosers(app, [{ dialog: 'open', paths: [sopack] }]);
  const install = await win.evaluate(() => window.builder.app.installTheme());
  assert.equal(install.ok, true, `Foundation installs from its theme file: ${JSON.stringify(install)}`);
  assert.deepEqual(
    await installedThemes(),
    [[['foundation', published.version, published.digest, true, true]], []],
    `the packaged app loads Foundation ${published.version}, signed with ${published.keyId}, and refuses nothing`
  );
  assert.ok(existsSync(join(env.SITEORIGIN_USER_DATA, 'packs', 'foundation', 'pack.sig')), 'Foundation is installed in the profile');
  // On-device dictation (#4535): its utility process loads sherpa-onnx's native module and ONNX Runtime from outside
  // the archive (electron-builder.yml asarUnpack), with no model or microphone needed to prove it.
  assert.deepEqual(
    await win.evaluate(() => window.builder.dictation.check()),
    { ok: true },
    'the packaged dictation engine loads its native module'
  );

  // Help > Third-Party Notices hands that file to the desktop (recorded, as a test drives the app).
  const before = await desktopCursor(app);
  await chooseMenu(app, ['Help', 'Third-Party Notices']);
  const opened = (await desktopIntents(app, before)).map((e) => [e.kind, e.target]);
  assert.deepEqual(opened, [['open-path', join(resources, 'THIRD_PARTY_NOTICES.txt')]], 'Help > Third-Party Notices opens the notices');

  // The bundled Git (#1152): its worker, from inside the packaged app, makes a versions repository, saves a commit to
  // its branch and reads it back, with nothing on its PATH at all.
  const gitProject = join(WORK, 'git-project');
  const emptyPath = join(WORK, 'empty-path');
  mkdirSync(gitProject, { recursive: true });
  mkdirSync(emptyPath, { recursive: true });
  const bundledGit = await app.evaluate(
    async ({ app: electronApp, utilityProcess }, { project, path }) => {
      const worker = utilityProcess.fork(`${electronApp.getAppPath()}/out/main/git-worker.js`, [], {
        serviceName: 'SiteOrigin versions (test)',
        env: { PATH: path },
        stdio: 'pipe'
      });
      let stderr = '';
      worker.stderr?.on('data', (d) => (stderr += d));
      const waiting = new Map();
      worker.on('message', (m) => waiting.get(m.id)?.(m));
      // A worker that cannot start says why at once, rather than at the first answer's deadline.
      const ended = new Promise((_, reject) =>
        worker.once('exit', (code) => reject(new Error(`the Git worker exited (${code}): ${stderr.slice(0, 2000)}`)))
      );
      ended.catch(() => undefined);
      let ids = 0;
      const ask = (op) =>
        Promise.race([
          ended,
          new Promise((resolve, reject) => {
            const id = ++ids;
            const timer = setTimeout(
              () => reject(new Error(`the Git worker did not answer ${op.op} within 30s: ${stderr.slice(0, 2000)}`)),
              30000
            );
            waiting.set(id, (m) => (clearTimeout(timer), m.ok ? resolve(m.value) : reject(new Error(`${op.op}: ${m.code}: ${m.message}`))));
            worker.postMessage({ id, ...op });
          })
        ]);
      try {
        const version = await ask({ op: 'version' });
        await ask({ op: 'init', root: project });
        const unborn = await ask({ op: 'resolveRef', root: project, ref: 'refs/heads/siteorigin-versions' });
        const tree = await ask({
          op: 'writeFiles',
          root: project,
          files: [{ path: 'siteorigin/site.json', bytes: new TextEncoder().encode('{"name":"Packaged"}\n') }]
        });
        const who = { name: 'SiteOrigin Studio', email: 'versions@siteorigin.invalid', timestamp: 1790000000, timezoneOffset: 0 };
        const commit = await ask({
          op: 'writeCommit',
          root: project,
          commit: { tree, parents: [], author: who, committer: who, message: 'Packaged\n' }
        });
        await ask({ op: 'advanceRef', root: project, ref: 'refs/heads/siteorigin-versions', next: commit, expected: null });
        const tip = await ask({ op: 'resolveRef', root: project, ref: 'refs/heads/siteorigin-versions' });
        const text = new TextDecoder().decode(await ask({ op: 'readBlob', root: project, oid: commit, filepath: 'siteorigin/site.json' }));
        return { version, unborn, commit, tip, text };
      } finally {
        worker.kill();
      }
    },
    { project: gitProject, path: emptyPath }
  );
  console.log('bundled git', bundledGit.version, bundledGit.commit);
  if (process.platform === 'win32') {
    // Electron's synchronous removals follow a junction there and delete what it leads to; the app replaces them
    // (src/runtime/windows-remove.ts). Without that, the file behind the junction would be gone.
    const kept = await app.evaluate(async () => {
      const fs = process.getBuiltinModule('node:fs');
      const { join } = process.getBuiltinModule('node:path');
      const base = fs.mkdtempSync(join(process.getBuiltinModule('node:os').tmpdir(), 'so-junction-'));
      fs.mkdirSync(join(base, 'shared'));
      fs.writeFileSync(join(base, 'shared', 'file.txt'), 'kept');
      fs.mkdirSync(join(base, 'project'));
      fs.symlinkSync(join(base, 'shared'), join(base, 'project', 'linked'), 'junction');
      fs.rmSync(join(base, 'project'), { recursive: true, force: true });
      const result = { project: fs.existsSync(join(base, 'project')), file: fs.existsSync(join(base, 'shared', 'file.txt')) };
      await fs.promises.rm(base, { recursive: true, force: true });
      return result;
    });
    assert.deepEqual(kept, { project: false, file: true }, 'removing a folder leaves what a junction in it leads to');
    console.log('a removal leaves a junction’s target');
  }
  assert.equal(
    bundledGit.version,
    JSON.parse(readFileSync('package.json', 'utf8')).dependencies['isomorphic-git'],
    'the bundled Git is the version the app pins'
  );
  assert.equal(bundledGit.unborn, null, 'a new repository’s branch does not exist yet');
  assert.match(bundledGit.commit, /^[0-9a-f]{40}$/, 'the commit has a Git name');
  assert.equal(bundledGit.tip, bundledGit.commit, 'the branch points at the commit saved');
  assert.equal(bundledGit.text, '{"name":"Packaged"}\n', 'the file reads back as saved');
  assert.equal(
    readFileSync(join(gitProject, '.siteorigin', 'versions.git', 'refs', 'heads', 'siteorigin-versions'), 'utf8'),
    `${bundledGit.commit}\n`,
    'the branch is on the disk'
  );

  // Studio Help (#5789): the build's Help is data inside app.asar, read there by the app itself: a manifest for this
  // version naming each part by its SHA-256 and size, those parts, the seed articles among them, and the very files
  // this checkout's build wrote. The semantic data (#5804) is there with them, and nothing it was compiled from.
  const help = await app.evaluate(({ app: electronApp }) => {
    const { readdirSync, readFileSync } = process.getBuiltinModule('node:fs');
    const { createHash } = process.getBuiltinModule('node:crypto');
    const { join } = process.getBuiltinModule('node:path');
    const dir = join(electronApp.getAppPath(), 'out', 'main', 'help');
    const manifest = readFileSync(join(dir, 'manifest.json'), 'utf8');
    const { files, semantic } = JSON.parse(manifest);
    const walk = (at, rel = '') =>
      readdirSync(join(at, rel), { withFileTypes: true }).flatMap((e) => {
        const path = rel ? `${rel}/${e.name}` : e.name;
        return e.isDirectory() ? walk(at, path) : [path];
      });
    const out = join(electronApp.getAppPath(), 'out');
    const renderer = join(out, 'renderer');
    return {
      version: electronApp.getVersion(),
      manifest,
      parts: Object.fromEntries(Object.values(files).map((f) => [f.file, readFileSync(join(dir, f.file), 'utf8')])),
      semantic: Object.values(semantic.files).map((f) => {
        const data = readFileSync(join(dir, f.file));
        return { file: f.file, sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length };
      }),
      listed: walk(dir),
      // Whatever else the archive's build output holds under the names of the model's files or its reference data.
      modelFiles: walk(out).filter((f) => /\.safetensors$|(^|\/)(tokenizer|source|reference|codepoints)[^/]*\.json$/.test(f)),
      // The scorer names its files' formats, so a bundle that took it in holds the name.
      editorScripts: walk(renderer).filter((f) => /\.m?js$/.test(f)).length,
      inEditor: walk(renderer).filter(
        (f) => /\.safetensors$/.test(f) || (/\.m?js$/.test(f) && readFileSync(join(renderer, f), 'utf8').includes('siteorigin-shimmer'))
      )
    };
  });
  // Read from the archive, never unpacked beside it, where Electron would quietly redirect the same paths.
  assert.ok(!existsSync(join(resources, 'app.asar.unpacked', 'out', 'main', 'help')), 'the Help is not unpacked from app.asar');
  const helpManifest = JSON.parse(help.manifest);
  assert.equal(helpManifest.appVersion, help.version, 'the packaged Help was built for this version');
  assert.deepEqual(Object.keys(help.parts).sort(), ['catalogue.json', 'content.json', 'index.json'], 'the manifest names each Help part');
  for (const { file, sha256, bytes } of Object.values(helpManifest.files)) {
    const text = help.parts[file];
    assert.equal(createHash('sha256').update(text, 'utf8').digest('hex'), sha256, `the packaged ${file} is the one its manifest names`);
    assert.equal(Buffer.byteLength(text, 'utf8'), bytes, `the packaged ${file} has the size its manifest names`);
  }
  assert.deepEqual(help.semantic, Object.values(helpManifest.semantic.files), 'the packaged semantic data is what the manifest names');
  assert.deepEqual(
    help.listed.sort(),
    ['manifest.json', ...Object.keys(help.parts), ...help.semantic.map((f) => f.file)].sort(),
    'the Help folder holds what its manifest names and nothing else'
  );
  assert.ok(help.editorScripts > 0, 'the packaged editor has scripts');
  assert.deepEqual(help.inEditor, [], "the editor's page carries none of the semantic data or its scorer");
  assert.deepEqual(
    help.modelFiles.sort(),
    help.semantic.map((f) => `main/help/${f.file}`).sort(),
    'the archive holds no other part of the model Help is encoded with, nor its reference data'
  );
  const besideArchive = readdirSync(resources, { recursive: true, encoding: 'utf8' });
  assert.ok(besideArchive.includes('THIRD_PARTY_NOTICES.txt'), "the app's resources are listed");
  assert.deepEqual(
    besideArchive.filter((f) => /\.safetensors$|(^|[\\/])(help-search|shimmer)([\\/]|$)/.test(f)),
    [],
    'nothing of that model ships beside the archive'
  );
  assert.match(
    readFileSync(join(resources, 'THIRD_PARTY_NOTICES.txt'), 'utf8'),
    new RegExp(`^${helpManifest.semantic.model.repo} ${helpManifest.semantic.model.revision}\nLicence: MIT$`, 'm'),
    'the notices credit the model the semantic data is compiled from'
  );
  const helpRefs = JSON.parse(help.parts['catalogue.json']).sections.map((s) => s.ref);
  for (const ref of ['importing.wordpress#existing-project', 'history.versions'])
    assert.ok(helpRefs.includes(ref), `the packaged Help has ${ref}`);
  assert.equal(
    help.manifest,
    readFileSync(join('out', 'main', 'help', 'manifest.json'), 'utf8'),
    'the archive carries the Help this checkout built'
  );
  console.log(
    'help',
    `${helpManifest.sections} sections`,
    [...Object.values(helpManifest.files), ...Object.values(helpManifest.semantic.files)].map((f) => `${f.file} ${f.bytes} B`).join(', ')
  );

  // The main process's task threads (#4276): the thread's script, from inside the packaged app, starts with the options
  // the app gives it, loads a task from its own chunk, takes bytes moved to it and moves them back, and turns down a
  // task it does not have.
  const threadTask = await app.evaluate(async ({ app: electronApp }) => {
    const { Worker } = process.getBuiltinModule('node:worker_threads');
    const worker = new Worker(`${electronApp.getAppPath()}/out/main/thread-worker.js`, {
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128 }
    });
    const waiting = new Map();
    worker.on('message', (m) => waiting.get(m.id)?.(m));
    // A thread that cannot start says why at once, rather than at the first answer's deadline.
    const ended = new Promise((_, reject) => {
      worker.once('error', (e) => reject(new Error(`the task thread failed: ${e?.stack ?? e}`)));
      worker.once('messageerror', (e) => reject(new Error(`the task thread's answer could not be read: ${e?.stack ?? e}`)));
      worker.once('exit', (code) => reject(new Error(`the task thread exited (${code})`)));
    });
    ended.catch(() => undefined);
    const ask = async (request, transfer) => {
      let timer;
      try {
        return await Promise.race([
          ended,
          new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`the task thread did not answer ${request.task} within 30s`)), 30000);
            waiting.set(request.id, resolve);
            worker.postMessage(request, transfer);
          })
        ]);
      } finally {
        clearTimeout(timer);
        waiting.delete(request.id);
      }
    };
    try {
      const sent = new Uint8Array([3, 5, 8]);
      const reply = await ask({ id: 1, task: 'handshake', input: { bytes: sent } }, [sent.buffer]);
      // A name that is not exactly a task's, however close to one, finds nothing.
      const unknown = [];
      for (const [id, task] of [
        [2, 'no-such-task'],
        [3, 'handshake.ts'],
        [4, '../thread-tasks/handshake']
      ])
        unknown.push(await ask({ id, task, input: { bytes: new Uint8Array(1) } }, []));
      // The web page reader's tasks (#4290), with the shared code they read by bundled into their chunks.
      const page = await ask(
        {
          id: 5,
          task: 'extract-web-page',
          input: { body: '<title>A &amp; B</title><h1>Hi</h1><a href="/x">X</a>', address: 'https://a.test/', type: 'html' }
        },
        []
      );
      const sitemap = await ask(
        { id: 6, task: 'parse-sitemap', input: { body: '<urlset><url><loc>https://a.test/x?a=1&amp;b=2</loc></url></urlset>' } },
        []
      );
      // A task with a package of its own (Acorn, #4287) finds it in the packaged app.
      const source = new TextEncoder().encode("import './a.js';\nexport const later = () => import('./b.js');\n");
      const loads = await ask({ id: 7, task: 'module-loads', input: { source } }, [source.buffer]);
      return {
        detached: sent.byteLength,
        reply: reply.ok ? { ...reply, output: { ...reply.output, bytes: [...reply.output.bytes] } } : reply,
        unknown,
        page: page.ok ? { title: page.output.title, headings: page.output.headings, links: page.output.links } : page,
        sitemap,
        loads
      };
    } finally {
      await worker.terminate();
    }
  });
  console.log('task thread', threadTask.reply.output?.url);
  assert.equal(threadTask.detached, 0, 'the bytes sent moved to the thread');
  assert.deepEqual(
    { ...threadTask.reply, output: { ...threadTask.reply.output, url: undefined } },
    { id: 1, ok: true, output: { sum: 16, bytes: [3, 5, 8], url: undefined } },
    'the task thread answers the handshake'
  );
  assert.match(threadTask.reply.output.url, /\/app\.asar\/out\/main\/chunks\/[^/]+\.js$/, 'the task loads from its own chunk in app.asar');
  assert.deepEqual(
    threadTask.unknown,
    [2, 3, 4].map((id) => ({ id, ok: false, code: 'unknown-task' })),
    'the thread turns down a task it does not have'
  );
  assert.deepEqual(
    threadTask.page,
    { title: 'A & B', headings: [{ level: 1, text: 'Hi' }], links: [{ text: 'X', href: 'https://a.test/x' }] },
    'the thread reads a web page'
  );
  assert.deepEqual(
    threadTask.sitemap,
    { id: 6, ok: true, output: { kind: 'pages', locs: ['https://a.test/x?a=1&b=2'], cutShort: false } },
    'the thread reads a sitemap'
  );
  assert.deepEqual(
    threadTask.loads,
    {
      id: 7,
      ok: true,
      output: {
        loads: [
          { spec: './b.js', dynamic: true },
          { spec: './a.js', dynamic: false }
        ]
      }
    },
    'the task thread reads what a server module loads'
  );

  // A fresh profile has no npm cache and no store: only the starter's tools shipped with the app can set a first project
  // up with nothing downloaded (#3828).
  assert.equal(
    await win.evaluate(() => window.builder.projects.websiteTools()),
    'local',
    "a first project's website tools need no download"
  );
  const progress = [];
  // Each step is printed as it comes, so a create that hangs still shows in the log how far it got.
  await win.exposeFunction('__progress', (p) => (progress.push(p), console.log('create:', p)));
  await win.evaluate(() => window.builder.on('create:progress', (p) => window.__progress(p.detail ?? p.message)));
  const t0 = Date.now();
  // Its own deadline, inside the release step's, so a hang fails here with a screenshot rather than at the step's timeout.
  const r = await withTimeout(
    win.evaluate(
      (dir) =>
        window.builder.projects.create({
          name: 'Packaged Test',
          parentDir: dir,
          themeId: 'foundation',
          starter: 'business',
          sampleImages: true
        }),
      join(WORK, 's')
    ),
    10 * 60000,
    'creating the project'
  );
  console.log('create', JSON.stringify(r), Date.now() - t0, 'ms');
  assert.ok(r.ok, `the packaged app creates a project: ${JSON.stringify(r)}\n${progress.join('\n')}`);
  {
    // The project CLI (#4576) ships unpacked from the archive, and runs with plain Node (this test's own: the app's PATH
    // has none) on the project the app has open: reads and dry runs take no lock and write nothing.
    const cliPath = join(resources, 'app.asar.unpacked', 'out', 'main', 'siteorigin.mjs');
    assert.ok(existsSync(cliPath), `the project CLI is unpacked at ${cliPath}`);
    const { dir: projectDir, state } = await win.evaluate(() => window.builder.project.snapshot());
    const siteorigin = (...argv) => {
      // The app's profile, so the CLI finds the theme the app installed there: it brings none of its own either.
      const run = spawnSync(process.execPath, [cliPath, ...argv], {
        encoding: 'utf8',
        env: { PATH: env.PATH, SITEORIGIN_USER_DATA: env.SITEORIGIN_USER_DATA },
        timeout: 60000
      });
      assert.equal(run.status, 0, `siteorigin ${argv.join(' ')} exits 0: ${run.stderr}${run.stdout.slice(0, 2000)}`);
      assert.equal(run.stderr, '', `siteorigin ${argv.join(' ')} writes nothing to stderr`);
      return run.stdout;
    };
    const help = siteorigin('help');
    assert.match(help, /^Usage: siteorigin /, 'the CLI prints its usage');
    assert.match(help, /\bdoctor\b/, 'its usage lists doctor');
    const schema = JSON.parse(siteorigin('schema', '--json'));
    assert.equal(schema.schemaVersion, 1);
    assert.ok(schema.ok && schema.result.operations.includes('site.update'), 'schema lists the operations');
    const doctor = JSON.parse(siteorigin('doctor', '--json', '--project', projectDir));
    assert.deepEqual(
      [doctor.command, doctor.ok, doctor.error, doctor.result.counts.error],
      ['doctor', true, null, 0],
      `doctor finds the new project sound: ${JSON.stringify(doctor.diagnostics)}`
    );
    assert.deepEqual(
      [doctor.result.projectId, doctor.result.name, doctor.result.themeId],
      [state.manifest.projectId, state.site.name, state.site.themeId],
      'doctor reads the project the app has open'
    );
    const watched = ['siteorigin/site.json', join('.siteorigin', 'lock.json')];
    const bytes = () => watched.map((p) => readFileSync(join(projectDir, p), 'utf8'));
    const was = bytes();
    const plan = JSON.parse(siteorigin('site', 'update', '--name', 'Packaged CLI dry run', '--json', '--project', projectDir));
    assert.deepEqual(
      [plan.command, plan.ok, plan.dryRun, plan.result.status, plan.result.requiresYes],
      ['site.update', true, true, 'planned', false],
      'a write without --apply is planned'
    );
    assert.ok(
      plan.result.files.some((f) => f.path === 'siteorigin/site.json' && f.change === 'update'),
      `the plan updates site.json: ${JSON.stringify(plan.result.files)}`
    );
    assert.deepEqual(bytes(), was, 'the plan writes nothing, and leaves the lock as the app holds it');
    assert.ok(!existsSync(join(projectDir, '.siteorigin', 'cli-journal')), 'the plan journals nothing');
    console.log('project CLI', 'help, schema, doctor and a plan ran with plain Node');
  }
  {
    const frame = await (await win.waitForSelector('.frame-box iframe', { timeout: 120000 })).contentFrame();
    await frame.waitForSelector('h1', { timeout: 120000 });
    const heading = (await frame.innerText('h1')).trim();
    console.log('preview h1:', heading);
    assert.ok(heading, 'the starter preview shows its heading');
    console.log('setup:', progress.filter((p) => /bundled|download/i.test(p)).join(' | '));
    // Its tools are the store's one entry, set up from the starter's tools shipped with the app, with no npm (#3828).
    const storeEntries = join(WORK, 'u', 'website-tools', 'entries');
    const stored = readdirSync(storeEntries);
    assert.equal(stored.length, 1, `the first project's tools are one entry in the store: ${stored.join(', ')}`);
    const note = JSON.parse(readFileSync(join(storeEntries, stored[0], 'node_modules', '.siteorigin-tools.json'), 'utf8'));
    assert.equal(note.shipped, true, `the store's entry was set up from the tools shipped with the app: ${JSON.stringify(note)}`);

    // The starter's photos got their responsive copies from the packaged media worker.
    const snap = await win.evaluate(() => window.builder.project.snapshot());
    const photo = Object.values(snap.state.assets.assets).find((a) => a.variants?.length);
    assert.ok(photo, 'the starter images have responsive copies');

    // The policy is on the wire: on a page SvelteKit renders, and on a static file.
    const page = new URL(frame.url());
    const responses = [
      { what: 'rendered page', url: page.href, accept: 'text/html', type: /^text\/html/ },
      {
        what: 'image copy',
        url: new URL(`/${photo.variants[0].file.replace(/^static\//, '')}`, page.origin).href,
        accept: 'image/*',
        type: /^image\/(jpeg|webp|avif)/
      }
    ];
    for (const { what, url, accept, type } of responses) {
      const res = await fetch(url, { headers: { accept }, signal: AbortSignal.timeout(30000) });
      await res.arrayBuffer();
      console.log(what, res.status, res.headers.get('content-type'), '|', res.headers.get('content-security-policy'));
      assert.equal(res.status, 200, `the ${what} is served (${url})`);
      assert.match(res.headers.get('content-type') ?? '', type, `the ${what} has its content type`);
      assert.equal(res.headers.get('content-security-policy'), PACKAGED_FRAME_POLICY, `the ${what} carries the packaged frame policy`);
    }

    // A photo nobody made copies of before: its copies come from the packaged image library's native code, run in the
    // media worker, as the starter's were.
    const fresh = Buffer.from(
      await win.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 1600;
        c.height = 1000;
        const g = c.getContext('2d');
        g.fillStyle = '#2060a0';
        g.fillRect(0, 0, 1600, 1000);
        g.fillStyle = '#e0a020';
        g.fillRect(200, 200, 600, 400);
        return c.toDataURL('image/jpeg', 0.9).split(',')[1];
      }),
      'base64'
    );
    const freshPath = join(WORK, 'packaged-photo.jpg');
    writeFileSync(freshPath, fresh);
    const imported = await withTimeout(
      win.evaluate((p) => window.builder.project.importAssets([p]), freshPath),
      60000,
      'importing the photo'
    );
    assert.equal(imported.ok, true, `the photo imports: ${imported.message}`);
    const freshId = imported.assetIds[0];
    const freshAsset = (await withTimeout(copiesMade(win, [freshId]), 150000, 'making the photo’s copies')).state.assets.assets[freshId];
    const formats = [...new Set((freshAsset.variants ?? []).map((v) => v.file.split('.').pop()))].sort();
    console.log('imported photo copies', (freshAsset.variants ?? []).map((v) => `${v.width}.${v.file.split('.').pop()}`).join(' '));
    assert.ok(
      formats.includes('jpg') && formats.includes('webp'),
      `the imported photo gets JPEG and WebP copies from the packaged image library (${formats.join(', ') || 'none'})`
    );
    await captureWindow(join(WORK, `packaged-${process.platform}.png`));
    await helpBeforeQuit();
    console.log('packaged checks passed');
  }
} catch (e) {
  // What the window showed when it failed, for the release workflow to keep beside the app's log.
  if (win) await captureWindow(join(WORK, `packaged-${process.platform}-failure.png`), 10000).catch(() => undefined);
  throw e;
} finally {
  // A quit that hangs must not hold the run (or a release job) until its timeout, nor hide the failure above, and it
  // is a failure of its own: the app and everything it started are killed and the run fails.
  let timer;
  const closed = await Promise.race([
    app.close().then(
      () => true,
      () => false
    ),
    new Promise((r) => (timer = setTimeout(() => r(false), 30000)))
  ]);
  clearTimeout(timer);
  if (!closed) {
    killTree(app.process().pid);
    console.error('the packaged app did not quit within 30s');
    process.exitCode = 1;
  } else if (helpQuitWatched) {
    // Quitting with a Help search thread running (#5816): the app tells it to end and ends by itself, cleanly.
    assert.deepEqual(
      await withTimeout(appEnded, 30000, 'the app ending'),
      { code: 0, signal: null },
      'the packaged app ended by itself, cleanly'
    );
    assert.match(readFileSync(HELP_THREADS, 'utf8'), /^terminate$/m, 'quitting ends Help’s search thread');
    console.log('help', 'quitting ended its search thread, and the app');
  }
}

/**
 * The launched process and everything under it. On Windows Playwright starts the app through a shell, so killing the
 * shell alone would leave the app; elsewhere it starts its own process group.
 */
function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}
