/**
 * siteorigin:// links on Linux (#4578). The app ships as an AppImage, whose own desktop entry is inside the image: the
 * desktop only learns of it when a tool integrates the image, and Electron's registration names a desktop entry that
 * must already be installed. So an AppImage registers itself: a desktop entry of its own in the person's applications
 * folder, hidden from menus (the image's own entry, or the person's launcher, is the one they see), which starts this
 * AppImage with the link, made the scheme's handler with xdg-mime. It is written again whenever it would change, so a
 * moved AppImage still gets its links; the handler is set when the entry is new or changed, or when none is set, so a
 * handler the person chose since is left alone. Nothing here imports electron.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { DEEP_LINK_SCHEME } from '@shared/deep-link';
import type { SpawnFn } from './runtime/process-tree';

/** The desktop entry's file name, in the applications folder. */
export const LINK_HANDLER_DESKTOP = 'siteorigin-builder-links.desktop';
/** The longest xdg-mime may take. */
const XDG_TIMEOUT_MS = 10_000;

/** One Exec argument quoted as the Desktop Entry specification asks, or null when it can't be written in one. */
export function desktopExecArg(arg: string): string | null {
  if (/[\p{Cc}]/u.test(arg)) return null;
  // Quoted, with ", `, $ and \ escaped; then the backslashes escaped again as a string value's are; % doubled.
  const quoted = `"${arg.replace(/[\\"`$]/g, (c) => `\\${c}`)}"`;
  return quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%');
}

/** The desktop entry that opens siteorigin:// links with the AppImage at `appImage`, or null when its path can't be written in one. */
export function linkHandlerEntry(appImage: string): string | null {
  // The specification allows no "=" in the program's path.
  if (appImage.includes('=')) return null;
  const exec = desktopExecArg(appImage);
  if (!exec) return null;
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=SiteOrigin Builder',
    `Exec=${exec} %U`,
    'Terminal=false',
    'NoDisplay=true',
    `MimeType=x-scheme-handler/${DEEP_LINK_SCHEME};`,
    ''
  ].join('\n');
}

export interface LinuxLinkHandlerOptions {
  /** The running AppImage's own path ($APPIMAGE). */
  appImage: string;
  /** The person's data folder ($XDG_DATA_HOME, or ~/.local/share). */
  dataHome: string;
  spawn?: SpawnFn;
}

/** Make the AppImage at `appImage` the handler of siteorigin:// links. Throws with why it could not. */
export async function registerLinuxLinkHandler(opts: LinuxLinkHandlerOptions): Promise<void> {
  const entry = linkHandlerEntry(opts.appImage);
  if (!entry) throw new Error(`the AppImage’s path can’t be written in a desktop entry: ${opts.appImage}`);
  const dir = join(opts.dataHome, 'applications');
  const file = join(dir, LINK_HANDLER_DESKTOP);
  const now = await fs.readFile(file, 'utf8').catch(() => null);
  const spawn = opts.spawn ?? (nodeSpawn as SpawnFn);
  const kind = `x-scheme-handler/${DEEP_LINK_SCHEME}`;
  if (now !== entry) {
    await fs.mkdir(dir, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, entry, { mode: 0o644 });
    await fs.rename(temp, file);
  } else if ((await run(spawn, 'xdg-mime', ['query', 'default', kind], opts.dataHome)).trim()) return;
  await run(spawn, 'xdg-mime', ['default', LINK_HANDLER_DESKTOP, kind], opts.dataHome);
}

/**
 * Run `command`, without a shell, with the data folder the entry was written in, and give what it printed; throws when
 * it fails or takes too long.
 */
function run(spawn: SpawnFn, command: string, args: string[], dataHome: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<SpawnFn>;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], shell: false, env: { ...process.env, XDG_DATA_HOME: dataHome } });
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    let out = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (out.length < 4096) out += chunk;
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${command} took too long`));
    }, XDG_TIMEOUT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`${command} ended with ${String(code)}`));
    });
  });
}
