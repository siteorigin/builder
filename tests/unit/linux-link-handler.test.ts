/**
 * siteorigin:// links on Linux (#4578): an AppImage puts a hidden desktop entry of its own in the person's applications
 * folder, starting it with the link, and makes it the scheme's handler with xdg-mime, leaving a handler the person
 * chose since alone.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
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

const KIND = 'x-scheme-handler/siteorigin';

/**
 * xdg-mime as a stand-in: `query` prints the handler set (`handler`), `default` sets it; each records whether the
 * entry was on disk when it ran. Ends with `code`, or fails to start with `startError`.
 */
function fakeXdg({ handler = '', code = 0, startError = null as NodeJS.ErrnoException | null, entry = '' } = {}) {
  const calls: Array<{ args: string[]; entryThere: boolean }> = [];
  const commands = new Set<string>();
  const dataHomes = new Set<string | undefined>();
  const spawn = (command: string, args: string[], opts: { env?: NodeJS.ProcessEnv }) => {
    commands.add(command);
    dataHomes.add(opts.env?.XDG_DATA_HOME);
    calls.push({ args, entryThere: entry !== '' && existsSync(entry) });
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdout, kill: () => true });
    setImmediate(() => {
      if (startError) return child.emit('error', startError);
      if (args[0] === 'query') stdout.write(handler ? `${handler}\n` : '');
      stdout.end();
      setImmediate(() => child.emit('close', code));
    });
    return child as unknown as ChildProcess;
  };
  return { spawn, calls, commands, dataHomes };
}

describe('the Exec line of the desktop entry', () => {
  it('quotes the AppImage’s path as the Desktop Entry specification asks', () => {
    expect(desktopExecArg('/home/sam/Apps/SiteOrigin Builder.AppImage')).toBe('"/home/sam/Apps/SiteOrigin Builder.AppImage"');
    // ", `, $ and \ escaped in the quotes, the backslashes escaped again for the string, % doubled.
    expect(desktopExecArg('/home/sam/a"b`c$d\\e%f')).toBe('"/home/sam/a\\\\"b\\\\`c\\\\$d\\\\\\\\e%%f"');
    for (const bad of ['/home/sam/new\nline', '/home/sam/carriage\rreturn', '/home/sam/tab\tbed', '/home/sam/del\u007fete'])
      expect(desktopExecArg(bad), JSON.stringify(bad)).toBeNull();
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
    // A path the specification can't name, or one that can't be written in one line, has no entry.
    expect(linkHandlerEntry('/opt/a=b/SiteOrigin.AppImage')).toBeNull();
    expect(linkHandlerEntry('/opt/new\nline.AppImage')).toBeNull();
  });
});

describe('registering an AppImage for siteorigin:// links', () => {
  it('writes its desktop entry, then makes it the handler', async () => {
    const dataHome = tmp();
    const file = join(dataHome, 'applications', LINK_HANDLER_DESKTOP);
    const xdg = fakeXdg({ entry: file });
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: xdg.spawn });
    expect(readFileSync(file, 'utf8')).toBe(linkHandlerEntry('/opt/SiteOrigin.AppImage'));
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(xdg.calls).toEqual([{ args: ['default', LINK_HANDLER_DESKTOP, KIND], entryThere: true }]);
    // xdg-mime, told the data folder the entry was written in.
    expect([...xdg.commands]).toEqual(['xdg-mime']);
    expect([...xdg.dataHomes]).toEqual([dataHome]);
  });

  it('leaves a handler set since alone while its entry is unchanged, and sets one when none is set', async () => {
    const dataHome = tmp();
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: fakeXdg().spawn });
    const chosen = fakeXdg({ handler: 'other-builder.desktop' });
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: chosen.spawn });
    expect(chosen.calls.map((c) => c.args)).toEqual([['query', 'default', KIND]]);
    expect([...chosen.dataHomes]).toEqual([dataHome]);
    // None set (an earlier registration failed, say): set now.
    const none = fakeXdg();
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: none.spawn });
    expect(none.calls.map((c) => c.args)).toEqual([
      ['query', 'default', KIND],
      ['default', LINK_HANDLER_DESKTOP, KIND]
    ]);
  });

  it('writes the entry again, and sets the handler, only when it would change, as when the AppImage moved', async () => {
    const dataHome = tmp();
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: fakeXdg().spawn });
    const file = join(dataHome, 'applications', LINK_HANDLER_DESKTOP);
    const first = statSync(file).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await registerLinuxLinkHandler({
      appImage: '/opt/SiteOrigin.AppImage',
      dataHome,
      spawn: fakeXdg({ handler: LINK_HANDLER_DESKTOP }).spawn
    });
    expect(statSync(file).mtimeMs).toBe(first);
    writeFileSync(file, 'stale');
    const moved = fakeXdg({ handler: 'other-builder.desktop' });
    await registerLinuxLinkHandler({ appImage: '/home/sam/Apps/SiteOrigin.AppImage', dataHome, spawn: moved.spawn });
    expect(readFileSync(file, 'utf8')).toContain('Exec="/home/sam/Apps/SiteOrigin.AppImage" %U');
    expect(moved.calls.map((c) => c.args)).toEqual([['default', LINK_HANDLER_DESKTOP, KIND]]);
  });

  it('sets no handler when it can’t tell which one is set', async () => {
    const dataHome = tmp();
    await registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: fakeXdg().spawn });
    const failing = fakeXdg({ code: 4 });
    await expect(registerLinuxLinkHandler({ appImage: '/opt/SiteOrigin.AppImage', dataHome, spawn: failing.spawn })).rejects.toThrow(
      'xdg-mime ended with 4'
    );
    expect(failing.calls.map((c) => c.args)).toEqual([['query', 'default', KIND]]);
  });

  it('says so when xdg-mime fails or is missing, and when the path can’t be written', async () => {
    await expect(
      registerLinuxLinkHandler({ appImage: '/opt/a.AppImage', dataHome: tmp(), spawn: fakeXdg({ code: 2 }).spawn })
    ).rejects.toThrow('xdg-mime ended with 2');
    const enoent = Object.assign(new Error('spawn xdg-mime ENOENT'), { code: 'ENOENT' });
    await expect(
      registerLinuxLinkHandler({ appImage: '/opt/a.AppImage', dataHome: tmp(), spawn: fakeXdg({ startError: enoent }).spawn })
    ).rejects.toThrow('ENOENT');
    const thrown = () => {
      throw enoent;
    };
    await expect(registerLinuxLinkHandler({ appImage: '/opt/a.AppImage', dataHome: tmp(), spawn: thrown })).rejects.toThrow('ENOENT');
    const dataHome = tmp();
    await expect(registerLinuxLinkHandler({ appImage: '/opt/a=b.AppImage', dataHome, spawn: fakeXdg().spawn })).rejects.toThrow(
      'can’t be written in a desktop entry'
    );
    expect(existsSync(join(dataHome, 'applications'))).toBe(false);
  });
});
