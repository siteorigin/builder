/**
 * What an install or removal of a theme leaves while it runs (install-file.ts), and putting it right at startup when
 * the app stopped in the middle of one. Apart from the installer, so loading the themes at startup (installed.ts)
 * reads no archive code and none of the export and engine modules behind it.
 */
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

/** Where an installed release is moved while another takes its place: found again at startup if the app stopped. */
export const asideName = (id: string) => `.old-${id}-${randomBytes(6).toString('hex')}`;

/**
 * Put right what an install or removal the app stopped in the middle of left: a release moved aside whose
 * replacement never arrived goes back, and staging and moved-aside folders are cleared. Run before loading.
 */
export async function recoverInstalls(userDir: string): Promise<void> {
  const names = await fs.readdir(userDir).catch(() => [] as string[]);
  for (const name of names) {
    const aside = /^\.old-([a-z][a-z0-9-]{0,39})-[0-9a-f]{12}$/.exec(name);
    const dir = join(userDir, name);
    if (aside && !names.includes(aside[1]) && !(await fs.lstat(join(userDir, aside[1])).catch(() => null)))
      await fs.rename(dir, join(userDir, aside[1])).catch(() => undefined);
    else if (aside || name.startsWith('.staging-') || name.startsWith('.gone-'))
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
