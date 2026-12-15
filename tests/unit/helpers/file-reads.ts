import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';

/** Observe whole-file and positional reads by path. An open just for a stat is not a read.
 * Track the handle itself because its descriptor can be reused after close. */
export async function watchFileReads(dir: string, note: (path: string) => void): Promise<() => void> {
  const opened = new WeakMap<object, string>();
  const open = fs.open.bind(fs);
  const readFile = fs.readFile.bind(fs);
  const probe = await open(join(dir, 'siteorigin', 'site.json'), 'r');
  const proto = Object.getPrototypeOf(probe) as Record<'read' | 'readFile', (...a: unknown[]) => Promise<unknown>>;
  await probe.close();

  const openSpy = vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
    const handle = await open(path, flags, mode);
    opened.set(handle, String(path));
    return handle;
  });
  const fileSpy = vi.spyOn(fs, 'readFile').mockImplementation(((path: Parameters<typeof fs.readFile>[0], ...rest: unknown[]) => {
    note((typeof path === 'object' && opened.get(path)) || String(path));
    return (readFile as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as typeof fs.readFile);
  const handleSpies = (['read', 'readFile'] as const).map((method) => {
    const read = proto[method];
    return vi.spyOn(proto, method).mockImplementation(function (this: object, ...args: unknown[]) {
      const path = opened.get(this);
      if (path !== undefined) note(path);
      return read.apply(this, args);
    });
  });
  return () => {
    for (const spy of [openSpy, fileSpy, ...handleSpies]) spy.mockRestore();
  };
}
