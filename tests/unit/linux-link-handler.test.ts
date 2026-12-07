/**
 * siteorigin:// links on Linux (#4578): an AppImage puts a hidden desktop entry of its own in the person's applications
 * folder, starting it with the link, and makes it the scheme's handler with xdg-mime.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { desktopExecArg, LINK_HANDLER_DESKTOP, linkHandlerEntry, registerLinuxLinkHandler } from '../../src/main/linux-link-handler';

const dirs: string[] = [];
const tmp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-linux-links-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** xdg-mime as a stand-in: records what it was asked and ends with `code`. */
function fakeXdg(code = 0) {
  const calls: Array<[string, string[]]> = [];
  const spawn = (command: string, args: string[]) => {
    calls.push([command, args]);
    const child = Object.assign(new EventEmitter(), { kill: () => true });
    setImmediate(() => child.emit('exit', code));
    return child as unknown as ChildProcess;
  };
  return { spawn, calls };
}

describe('the Exec line of the desktop entry', () => {
  it('quotes the AppImage’s path as the Desktop Entry specification asks', () => {
    expect(desktopExecArg('/home/sam/Apps/SiteOrigin Builder.AppImage')).toBe('"/home/sam/Apps/SiteOrigin Builder.AppImage"');
    // ", `, $ and \ escaped in the quotes, the backslashes escaped again for the string, % doubled.
    expect(desktopExecArg('/home/sam/a"b`c$d\\e%f')).toBe('"/home/sam/a\\\\"b\\\\`c\\\\$d\\\\\\\\e%%f"');
    expect(desktopExecArg('/home/sam/new\nline')).toBeNull();
  });

  it('starts the AppImage with the link, hidden from menus, for siteorigin:// only', () => {
    expect(linkHandlerEntry('/opt/SiteOrigin.AppImage')).toBe(
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=SiteOrigin Builder',
        'Exec="/opt/SiteOrigin.AppImage" %U',
        'Terminal=false',
        'NoDisplay=true',
        'MimeType=x-scheme-handler/siteorigin;',
        ''
      ].join('\n')
    );
  });
});

describe('registering an AppImage for siteorigin:// links', () => {
  it('writes its desktop entry and makes it the handler', async () => {
    const dataHome = tmp();
    const xdg = fakeXdg();
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: xdg.spawn });
    const file = join(dataHome, 'applications', LINK_HANDLER_DESKTOP);
    expect(readFileSync(file, 'utf8')).toBe(linkHandlerEntry('/opt/SiteOrigin.AppImage'));
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(xdg.calls).toEqual([['xdg-mime', ['default', LINK_HANDLER_DESKTOP, 'x-scheme-handler/siteorigin']]]);
  });

  it('writes the entry again only when it would change, as when the AppImage moved', async () => {
    const dataHome = tmp();
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: fakeXdg().spawn });
    const file = join(dataHome, 'applications', LINK_HANDLER_DESKTOP);
    const first = statSync(file).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: fakeXdg().spawn });
    expect(statSync(file).mtimeMs).toBe(first);
    writeFileSync(file, 'stale');
    await registerLinuxLinkHandler({ appImage: '/home/sam/Apps/SiteOrigin.AppImage', dataHome, spawn: fakeXdg().spawn });
    expect(readFileSync(file, 'utf8')).toContain('Exec="/home/sam/Apps/SiteOrigin.AppImage" %U');
  });

  it('says so when xdg-mime fails or is missing', async () => {
    await expect(registerLinuxLinkHandler({ appImage: '/opt/a.AppImage', dataHome: tmp(), spawn: fakeXdg(2).spawn })).rejects.toThrow(
      'xdg-mime ended with 2'
    );
    const missing = () => {
      throw Object.assign(new Error('spawn xdg-mime ENOENT'), { code: 'ENOENT' });
    };
    await expect(registerLinuxLinkHandler({ appImage: '/opt/a.AppImage', dataHome: tmp(), spawn: missing })).rejects.toThrow('ENOENT');
  });
});
