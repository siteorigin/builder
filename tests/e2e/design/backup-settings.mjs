// Design capture for Site settings' Backups card (#5514, #6857): what an owner sees when they come back to check on a
// project's backups, in every state that changes what comes first. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/backup-settings.mjs
//
// The backups are real: a business project, a backup folder chosen through the app's own folder chooser (answered by
// the headless launch), the first backup it makes, a schedule and a number kept set through the card's own selects, a
// second backup from Back up now, and the number kept lowered below what the folder holds. What a test machine can't be
// made to show on demand (a folder in a cloud drive or on another disk, a failed backup, one made without files, a
// backup held, records that can't be read, a project open read-only, a Git remote) is pushed through the main process's
// own `project:changed` broadcast, on top of the real status. The temporary folder's path is shown as a sample one, as
// an owner's would read. A failed action holds the main process's own handler for a moment. Writes `{state}--{theme}.png`
// (the card, with a margin) plus the card in its window and the Project health row that says the same status; every
// capture checks its state on screen after it settles and throws rather than writing a wrong image.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerChoosers, createProject, launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('backup settings capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'backup-settings');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-backups-')));
const BACKUPS = join(WORK, 'Project backups');
mkdirSync(BACKUPS, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const WIDE = { width: 1440, height: 1200 };
// The smallest window the app allows (minimumWindowSize in src/shared/window-chrome.ts).
const NARROW = { width: 1100, height: 700 };
const SAMPLE = '/Users/alex/Documents/Alder & Finch/Project backups';
const ICLOUD = '/Users/alex/Library/Mobile Documents/com~apple~CloudDocs/Alder & Finch backups';
const DRIVE = '/Volumes/Backup Drive/Alder & Finch backups';
const HOUR = 3600e3;
// One clock for every seeded time, so each state reads the same in light and dark.
const NOW = Date.now();

const { app, win } = await launch(WORK, {}, { viewport: WIDE });
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system', developerMode: false }));

const card = win.locator('#project-backups-row');
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

/**
 * Say `backup` in place of the real status in everything the main process sends the editor on `project:changed`, its
 * own messages rewritten on their way, then have the editor ask for the whole project: the main process's numbering of
 * its messages stays its own, so the editor's copy keeps up as it always does. Null goes back to the real status.
 */
const sayBackup = async (backup) => {
  await app.evaluate(({ BrowserWindow }, backup) => {
    const wc = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed()).webContents;
    globalThis.__backupSaid = backup;
    if (!wc.__backupRewrite) {
      const send = wc.send.bind(wc);
      wc.send = (channel, payload, ...rest) => {
        const said = globalThis.__backupSaid;
        if (channel !== 'project:changed' || !said || !payload) return send(channel, payload, ...rest);
        const c = structuredClone(payload);
        if (c.base === null) c.snapshot.backup = said;
        else if (c.fields?.backup || c.parts?.backup) {
          if (c.parts) delete c.parts.backup;
          (c.fields ??= {}).backup = said;
        }
        return send(channel, c, ...rest);
      };
      wc.__backupRewrite = true;
    }
  }, backup);
  await win.evaluate(() => window.builder.project.resync());
  await pause(450);
};
/** The real status, its folder shown as the sample path, changed by `mutate` (status, now) when given. */
async function seed(mutate) {
  const { backup } = await snapshot();
  if (backup?.automatic) backup.automatic.folder = SAMPLE;
  if (mutate) mutate(backup, NOW);
  await sayBackup(backup);
}
const holdHandler = (channel, reply) =>
  app.evaluate(
    ({ ipcMain }, [channel, reply]) => {
      const handlers = ipcMain._invokeHandlers;
      globalThis.__held ??= {};
      globalThis.__held[channel] = handlers.get(channel);
      handlers.set(channel, () => new Promise((resolve) => setTimeout(() => resolve(reply), 300)));
    },
    [channel, reply]
  );
const releaseHandler = (channel) =>
  app.evaluate(({ ipcMain }, channel) => {
    ipcMain._invokeHandlers.set(channel, globalThis.__held[channel]);
  }, channel);

/** Wait until the main process's own status says `test` of the automatic backups. */
async function until(test, what, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const auto = (await snapshot()).backup?.automatic;
    if (auto && test(auto)) return auto;
    if (Date.now() > end) throw new Error(`backups never reached: ${what} (${JSON.stringify(auto)})`);
    await pause(400);
  }
}

/**
 * Capture `state` per theme: the card with a margin, or the whole window. Before each, `prepare` (a seed, say) runs and
 * the card must then hold `text` and show `tone`, else nothing is written.
 */
async function shot(state, { text, tone, themes = BOTH, window = false, prepare, verify } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(250);
    // A status the main process announces of its own accord (a recheck, a change just made settling) can land over a
    // seeded one: seeded again, up to three times, before nothing is written.
    let failed = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      if (prepare) await prepare();
      await blur();
      await win.mouse.move(2, 600);
      await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await pause(250 + attempt * 600);
      const problem = await card.evaluate(
        (el, [text, tone]) => {
          if (text && !el.innerText.includes(text)) return `no "${text}" in the card`;
          if (tone && !el.querySelector(`[data-backup-tone="${tone}"]`) && el.getAttribute('data-backup-tone') !== tone)
            return `no ${tone} tone in the card`;
          return '';
        },
        [text, tone]
      );
      failed = problem || (verify ? await verify() : '');
      if (!failed || !prepare) break;
    }
    if (failed) {
      await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
      console.log(`${state}: the card says\n${await card.innerText()}`);
      throw new Error(`state "${state}" (${theme}): ${failed}; refusing to write (the window is in debug-${state}--${theme}.png)`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    if (window) await win.screenshot({ path });
    else {
      const box = await card.boundingBox();
      const view = win.viewportSize();
      if (!box || box.y < 0 || box.y + box.height > view.height) throw new Error(`state "${state}": the card is not wholly in view`);
      const m = 16;
      // The card alone: a notice the seeded status raised (a failure) is the window's, not the card's.
      await win.screenshot({
        path,
        clip: { x: box.x - m, y: box.y - m, width: box.width + 2 * m, height: box.height + 2 * m },
        style: '.toasts { visibility: hidden !important; }'
      });
    }
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

const openProjectGroup = async () => {
  await win.locator('[data-rail="site"]').first().click();
  await win.locator('.site-settings-view').waitFor();
  await win.locator('.ssg-row[data-group="project"]').click();
  await card.waitFor();
  await pause(500);
};

// ---- A business site with its five pages and sample pictures, Site settings open on its Project group ----
await createProject(win, { name: 'Alder & Finch', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
await pause(1200);
await openProjectGroup();
await until(() => true, 'a status').catch(() => {});

// Before a folder is chosen: nothing off this computer.
await shot('setup', { text: 'Only on this computer', tone: 'warn' });

// A folder chosen through the app's own chooser, on the project's own disk: the first backup follows.
await answerChoosers(app, [{ dialog: 'open', selection: 'folder', paths: [BACKUPS] }]);
await card.locator('#project-backup-choose').click();
await until((a) => a.count >= 1 && !a.running, 'the first backup');
await pause(400);
// Every 6 hours, keeping the newest 14, through the card's own selects; then a second backup from Back up now.
await card.locator('#project-backup-interval').selectOption('6');
await until((a) => a.intervalHours === 6, 'every 6 hours');
await card.locator('#project-backup-keep').selectOption('14');
await until((a) => a.keep === 14, 'keep 14');
await card.getByRole('button', { name: /Back up now/ }).click();
await until((a) => a.count >= 2 && !a.running, 'the second backup');
await pause(600);

// Two backups on the project's own disk, fourteen to be kept.
await shot('same-disk', { text: 'Alder & Finch', tone: 'warn', prepare: () => seed() });

// The card in its window, and at the narrowest Site settings width.
await shot('in-window', { text: 'Alder & Finch', themes: LIGHT, window: true, prepare: () => seed() });
await win.setViewportSize(NARROW);
await pause(500);
await shot('narrow', { text: 'Alder & Finch', themes: LIGHT, prepare: () => seed() });
await win.setViewportSize(WIDE);
await pause(500);

// A backup being made now.
await shot('running', { text: 'Alder & Finch', themes: LIGHT, prepare: () => seed((b) => (b.automatic.running = true)) });

// The number kept lowered below what the folder holds: the next backup, once written, removes both.
await sayBackup(null);
await card.locator('#project-backup-keep').selectOption('1');
await until((a) => a.keep === 1 && a.count >= 2, 'keep the newest only, two in the folder');
await shot('keep-one', {
  text: 'Alder & Finch',
  prepare: () => seed(),
  verify: async () => ((await card.locator('#project-backup-keep').inputValue()) === '1' ? '' : 'the newest only is not chosen')
});
await sayBackup(null);
await card.locator('#project-backup-keep').selectOption('14');
await until((a) => a.keep === 14, 'keep 14 again');
await pause(400);

// ---- What can't be made on demand, on top of the real status ----
const cloud = (b, now) =>
  Object.assign(b.automatic, {
    folder: ICLOUD,
    provider: 'iCloud Drive',
    sameDisk: false,
    lastAt: now - 2 * HOUR,
    newestAt: now - 2 * HOUR,
    count: 6
  });
await shot('cloud', { text: 'iCloud Drive', tone: 'ok', prepare: () => seed(cloud) });
await shot('other-disk', {
  text: 'Backup Drive',
  tone: 'ok',
  themes: LIGHT,
  prepare: () =>
    seed((b, now) =>
      Object.assign(b.automatic, {
        folder: DRIVE,
        provider: null,
        sameDisk: false,
        lastAt: now - 5 * HOUR,
        newestAt: now - 5 * HOUR,
        count: 9
      })
    )
});
const failed = (b, now) =>
  Object.assign(b.automatic, {
    folder: DRIVE,
    provider: null,
    sameDisk: null,
    lastAt: now - 26 * HOUR,
    newestAt: now - 26 * HOUR,
    count: 9,
    failure: { message: 'The backup folder can’t be found. If it is on a drive, connect the drive.', at: now - 20 * 60e3 }
  });
await shot('failed', { text: 'connect the drive', tone: 'danger', prepare: () => seed(failed) });
await shot('first-backup', {
  text: 'Dropbox',
  themes: LIGHT,
  prepare: () =>
    seed((b) =>
      Object.assign(b.automatic, {
        folder: '/Users/alex/Dropbox/Alder & Finch backups',
        provider: 'Dropbox',
        sameDisk: false,
        lastAt: null,
        newestAt: null,
        newestFile: null,
        count: 0,
        running: true
      })
    )
});
await shot('waiting', {
  text: 'Wait for the AI',
  tone: 'warn',
  themes: LIGHT,
  prepare: () => seed((b) => (b.automatic.waiting = 'Wait for the AI to finish, then back up again.'))
});
await shot('lacking', {
  text: 'Project health to put',
  tone: 'warn',
  themes: LIGHT,
  prepare: () =>
    seed((b, now) =>
      Object.assign(b.automatic, {
        ...cloud(b, now),
        lacking: 2,
        lastWith: ['Alder & Finch 2026-12-17 09-00.zip'],
        unheld: 0
      })
    )
});
await shot('none-left', {
  text: 'No backup is in the backup folder',
  tone: 'warn',
  themes: LIGHT,
  prepare: () => seed((b) => Object.assign(b.automatic, { count: 0, newestAt: null, newestFile: null }))
});
await shot('keep-unset', { text: 'Choose how many', themes: LIGHT, prepare: () => seed((b) => (b.automatic.keep = null)) });
await shot('unreadable', {
  text: 'couldn’t be read',
  tone: 'danger',
  themes: LIGHT,
  prepare: () =>
    seed(
      (b) =>
        (b.unreadable =
          'This computer’s backup settings couldn’t be read (the file isn’t whole), so no project’s backups are changed until they can be. They are in /Users/alex/Library/Application Support/SiteOrigin Studio/project-backups.json.')
    )
});
await shot('read-only', {
  text: 'open read-only',
  themes: LIGHT,
  prepare: () => seed((b) => (b.unavailable = 'This project is open read-only, so this computer doesn’t back it up.'))
});
// Two conditions at once: the more important one keeps the verdict.
await shot('first-same-disk', {
  text: 'The first backup is being made',
  tone: 'warn',
  themes: LIGHT,
  prepare: () => seed((b) => Object.assign(b.automatic, { lastAt: null, newestAt: null, newestFile: null, count: 0, running: true }))
});
await shot('lacking-running', {
  text: 'Project health to put',
  tone: 'warn',
  themes: LIGHT,
  prepare: () =>
    seed((b, now) =>
      Object.assign(b.automatic, {
        ...cloud(b, now),
        lacking: 2,
        lastWith: ['Alder & Finch 2026-12-17 09-00.zip'],
        unheld: 0,
        running: true
      })
    )
});
await shot('git-none-left', {
  text: 'No backup is in the backup folder',
  tone: 'warn',
  themes: LIGHT,
  prepare: () =>
    seed((b) => {
      Object.assign(b.automatic, { folder: DRIVE, count: 0, newestAt: null, newestFile: null, sameDisk: false });
      b.copies = [{ kind: 'git', host: 'github.com' }];
    })
});
await shot('git-same-disk', {
  text: 'Backups stay on this computer',
  tone: 'warn',
  themes: LIGHT,
  prepare: () => seed((b) => (b.copies = [{ kind: 'git', host: 'github.com' }]))
});
await shot('git-only', {
  text: 'github.com',
  tone: 'ok',
  themes: LIGHT,
  prepare: () =>
    seed((b) => {
      b.automatic = null;
      b.copies = [{ kind: 'git', host: 'github.com' }];
    })
});

// The same status in Project health, as the owner meets it there.
await seed();
await win.locator('.status-bar button.problems').click();
const healthBackup = win.locator('.health-group[data-group="backup"]');
await healthBackup.waitFor({ timeout: 15000 });
await healthBackup.evaluate((el) => el.scrollIntoView({ block: 'center' }));
await pause(400);
for (const theme of LIGHT) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
  if (!(await healthBackup.innerText()).includes('Backups stay on this computer'))
    throw new Error('Project health does not show the backup status');
  const path = join(OUT, `health-row--${theme}.png`);
  await healthBackup.screenshot({ path });
  written.push(path);
  console.log('wrote', path);
}
await win.keyboard.press('Escape');
await win.locator('.modal').first().waitFor({ state: 'detached' });
await pause(300);

// An action that fails: the main process's own reply says why.
await seed();
await holdHandler('project:backUpNow', { ok: false, message: 'The backup folder can’t be written to. Choose another folder.' });
await card.getByRole('button', { name: /Back up now/ }).click();
await card.getByText('can’t be written to').waitFor({ timeout: 10000 });
await shot('action-error', { text: 'can’t be written to', themes: LIGHT });
await releaseHandler('project:backUpNow');

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('debug-')).length;
console.log(`backup settings capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
