/**
 * #4563: a folder named when the app is started (Windows and Linux, or the app started again while it runs) is opened
 * as one dropped on its window is. Only a folder named on its own counts: never a switch, the app's own folder in
 * development, a siteorigin: link, or a name that is no folder.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { folderInArgs } from '../../src/main/folder-handoff';

const dirs: string[] = [];
const tmp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-handoff-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('folderInArgs', () => {
  it('takes the folder a packaged app is started with, a relative one in the folder it was started from', () => {
    const root = tmp();
    const cafe = join(root, 'cafe');
    mkdirSync(cafe);
    expect(folderInArgs({ argv: ['/Apps/SiteOrigin Studio', cafe], defaultApp: false, cwd: '/' })).toBe(cafe);
    expect(folderInArgs({ argv: ['C:\\Apps\\SiteOrigin Studio.exe', 'cafe'], defaultApp: false, cwd: root })).toBe(cafe);
    // Chromium's switches around it, as a second instance's arguments can carry them.
    expect(
      folderInArgs({
        argv: ['/app', '--allow-file-access-from-files', cafe, '--original-process-start-time=1'],
        defaultApp: false,
        cwd: '/'
      })
    ).toBe(cafe);
  });

  it('passes over the app’s own folder in development, and a test run’s switches', () => {
    const root = tmp();
    const cafe = join(root, 'cafe');
    mkdirSync(cafe);
    // `electron .`, as development and Playwright start it: the app's folder is no folder to open.
    expect(
      folderInArgs({
        argv: ['/electron', '--inspect=0', '--remote-debugging-port=0', '.', '--siteorigin-launch=ab12'],
        defaultApp: true,
        cwd: root
      })
    ).toBeNull();
    expect(folderInArgs({ argv: ['/electron', '.', cafe], defaultApp: true, cwd: root })).toBe(cafe);
  });

  it.each(['-r', '--require'])('skips a preload after %s before finding the development app folder', (flag) => {
    const cwd = tmp();
    const cafe = join(cwd, 'cafe');
    mkdirSync(cafe);
    const argv = ['/electron', '--inspect=0', flag, 'load.cjs', '.', '--siteorigin-launch=ab12'];
    expect(folderInArgs({ argv, defaultApp: true, cwd })).toBeNull();
    expect(folderInArgs({ argv: [...argv, cafe], defaultApp: true, cwd })).toBe(cafe);
  });

  it('takes nothing for a link, a file, a missing folder, several folders or none', () => {
    const root = tmp();
    const a = join(root, 'a');
    const b = join(root, 'b');
    mkdirSync(a);
    mkdirSync(b);
    writeFileSync(join(root, 'notes.txt'), 'x');
    const app = '/Apps/SiteOrigin Studio';
    expect(folderInArgs({ argv: [app, 'siteorigin://open?repo=x'], defaultApp: false, cwd: root })).toBeNull();
    expect(folderInArgs({ argv: [app, join(root, 'notes.txt')], defaultApp: false, cwd: root })).toBeNull();
    expect(folderInArgs({ argv: [app, join(root, 'gone')], defaultApp: false, cwd: root })).toBeNull();
    expect(folderInArgs({ argv: [app, a, b], defaultApp: false, cwd: root })).toBeNull();
    expect(folderInArgs({ argv: [app], defaultApp: false, cwd: root })).toBeNull();
  });

  it('takes a folder whose name starts with a dash after `--`', () => {
    const root = tmp();
    const dashed = join(root, '-drafts');
    mkdirSync(dashed);
    expect(folderInArgs({ argv: ['/app', '-drafts'], defaultApp: false, cwd: root })).toBeNull();
    expect(folderInArgs({ argv: ['/app', '--', '-drafts'], defaultApp: false, cwd: root })).toBe(dashed);
  });
});
