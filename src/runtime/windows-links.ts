import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type LinkFs = Pick<typeof fs, 'symlinkSync' | 'statSync' | 'copyFileSync'>;

/**
 * Windows lets a process make a symbolic link only with Developer Mode on or as an administrator: otherwise
 * `fs.symlinkSync` fails with EPERM. A build's adapter makes them (adapter-vercel links every server-rendered route to
 * the function that runs it), so a server build for Vercel failed on an ordinary Windows account. From here a refused
 * link to a folder becomes a directory junction, which needs no privilege and reads back as a link
 * (hosting/server-build.ts's vercelAliases turns those into routes or copies), and a refused link to a file becomes a
 * copy of it. A link to nothing, or one refused for another reason, still fails as it did.
 */
export function linkWithoutPrivilege(target: fs.PathLike, path: fs.PathLike, type: fs.symlink.Type | null | undefined, real: LinkFs): void {
  try {
    real.symlinkSync(target, path, type);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM' || type === 'junction') throw e;
    const asPath = (p: fs.PathLike) => (p instanceof URL ? fileURLToPath(p) : String(p));
    const to = resolve(dirname(asPath(path)), asPath(target));
    const st = (() => {
      try {
        return real.statSync(to);
      } catch {
        return null;
      }
    })();
    if (!st) throw e;
    if (st.isDirectory()) real.symlinkSync(to, path, 'junction');
    else real.copyFileSync(to, path);
  }
}

/** On Windows, have this process's synchronous links fall back as linkWithoutPrivilege says. Once is enough. */
export function allowLinksWithoutPrivilege(platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'win32' || (fs.symlinkSync as { withoutPrivilege?: true }).withoutPrivilege) return;
  const real: LinkFs = { symlinkSync: fs.symlinkSync.bind(fs), statSync: fs.statSync.bind(fs), copyFileSync: fs.copyFileSync.bind(fs) };
  const patched = (target: fs.PathLike, path: fs.PathLike, type?: fs.symlink.Type | null) => linkWithoutPrivilege(target, path, type, real);
  fs.symlinkSync = Object.assign(patched, { withoutPrivilege: true as const });
  // ESM's named imports of node:fs read the module object as it was: bring them up to date.
  syncBuiltinESMExports();
}
