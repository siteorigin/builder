/**
 * The website tools set up while New project is open (#4393) never outlive the app, nor the window that held them: the
 * quit waits for them to stop and remove what they staged, with or without a project open, and no project is begun
 * meanwhile. Read from the main process's own wiring, which no unit test drives.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mainSource } from './helpers/main-source';

const index = mainSource();
const quitting = readFileSync('src/main/app/quit.ts', 'utf8');
const quit = quitting.slice(quitting.indexOf("app.on('before-quit'"));

describe('quitting with website tools set up ahead of Create (#4393)', () => {
  it('waits for them to stop on a quit with no project open, beginning no project meanwhile', () => {
    expect(quit).toMatch(
      /if \(quitState === 'idle' && \(writesLeft\(\) \|\| toolsSeeding\(\)\)\) \{\s*e\.preventDefault\(\);\s*setQuitState\('closing'\);\s*(?:\/\/.*\n\s*)*controller\.quitting = true;\s*void Promise\.all\(\[drainWrites\(\), endToolsSeeds\(TOOLS_SEED_QUIT_MS\)\]\)\.finally\(\(\) => \{\s*setQuitState\('done'\);\s*app\.quit\(\);\s*\}\);/
    );
    // A quit with nothing left to wait for starts none either.
    expect(quit).toMatch(/setQuitAccepted\(true\);\s*void endToolsSeeds\(0\);/);
  });

  it('waits for them once the open project has closed, only after the author chose to leave', () => {
    const asked = quit.indexOf('void controller.mayLeave().then(');
    const drained = quit.indexOf('await Promise.all([drainWrites(), endToolsSeeds(TOOLS_SEED_QUIT_MS)]);');
    expect(asked).toBeGreaterThan(-1);
    expect(drained).toBeGreaterThan(asked);
    expect(quit.slice(asked, drained)).toMatch(/if \(!ok\) \{[^}]*return;\s*\}/);
    // Only once every project being made has gone and the open one has closed.
    expect(quit.slice(asked, drained)).toMatch(
      /await controller\.stopCreating\(\);[^]*await controller\.close\(\);\s*\} finally \{\s*(?:\/\/.*\n\s*)*$/
    );
  });

  it('lets them start again when the quit did not go ahead, and lets go of the form’s hold when its window goes', () => {
    // Projects may be begun again too.
    expect(index).toMatch(/function updateInstallFailed\(\) \{[^}]*controller\.quitting = false;[^}]*resumeToolsSeeds\(\);/);
    expect(index).toMatch(
      /self\.webContents\.on\('render-process-gone', \(_e, details\) => \{[^]*?controller\.releaseWebsiteTools\(\);[^]*?\n {2}\}\);/
    );
    expect(index).toMatch(/self\.on\('closed', \(\) => \{[^]*?controller\.releaseWebsiteTools\(\);[^]*?\n {2}\}\);/);
    // A reload (Developer Mode) replaces the form without closing it.
    expect(index).toMatch(/self\.webContents\.on\('did-navigate', \(\) => \{[^]*?controller\.releaseWebsiteTools\(\);[^]*?\n {2}\}\);/);
    // The quit waits a while for them, never not at all.
    expect(Number(/const TOOLS_SEED_QUIT_MS = ([\d_]+);/.exec(index)?.[1].replace(/_/g, ''))).toBeGreaterThanOrEqual(1000);
  });
});
