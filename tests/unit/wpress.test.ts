/**
 * Reading an All-in-One WP Migration backup (`.wpress`, #3703) in place: its members are walked header by header,
 * their bytes read only when asked for and checked against their CRC-32, and an archive that is damaged or cut short
 * is refused, whichever version of the plugin wrote it.
 */
import { describe, expect, it } from 'vitest';
import { WPRESS_HEADER, WpressError, isWpressHead, readWpressMember, scanWpress, wpressMemberAt, wpressMemberBytes, type WpressMember, type WpressSource } from '../../src/main/wpress';
import { wpress, type WpressFile } from './fixtures/wpress';

const source = (bytes: Buffer): WpressSource & { reads: number } => {
  const s = {
    size: bytes.length,
    reads: 0,
    read: async (buffer: Buffer, position: number) => {
      s.reads++;
      return bytes.copy(buffer, 0, position, Math.min(bytes.length, position + buffer.length));
    }
  };
  return s;
};

const FILES: WpressFile[] = [
  { name: 'package.json', bytes: '{"SiteURL":"https://example.test"}' },
  { name: 'uploads/2019/03/loaf.jpg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) },
  { name: 'uploads/2019/03/empty.txt', bytes: '' },
  { name: 'database.sql', bytes: 'CREATE TABLE `SERVMASK_PREFIX_options` (`option_name` text);\n' }
];

async function members(bytes: Buffer, opts: Parameters<typeof scanWpress>[1] = {}): Promise<WpressMember[]> {
  const out: WpressMember[] = [];
  for await (const m of scanWpress(source(bytes), opts)) out.push(m);
  return out;
}

describe('a .wpress backup, read in place (#3703)', () => {
  it('walks every member in order, by its path, without reading what any member holds', async () => {
    const bytes = wpress(FILES);
    const src = source(bytes);
    const progress: Array<[number, number]> = [];
    const found: WpressMember[] = [];
    for await (const m of scanWpress(src, { onProgress: (done, total) => progress.push([done, total]) })) found.push(m);
    expect(found.map((m) => [m.name, m.size])).toEqual(FILES.map((f) => [f.name, Buffer.byteLength(f.bytes)]));
    // A header read for each member, and one for the end-of-file block: never the members' bytes.
    expect(src.reads).toBe(FILES.length + 1);
    expect(found[0].offset).toBe(0);
    expect(found[1].offset).toBe(WPRESS_HEADER + found[0].size);
    expect(progress.at(-1)).toEqual([bytes.length, bytes.length]);
    expect(progress.every(([d], i) => i === 0 || d >= progress[i - 1][0])).toBe(true);
  });

  it('reads a member’s bytes, checked against the CRC-32 its header gives, in older backups with no CRC too', async () => {
    for (const version of ['v2', 'v1'] as const) {
      const bytes = wpress(FILES, { version });
      const found = await members(bytes);
      expect(found[1].crc === null).toBe(version === 'v1');
      for (const [i, f] of FILES.entries()) expect((await readWpressMember(source(bytes), found[i], { maxBytes: 1024 })).toString('latin1')).toBe(Buffer.from(f.bytes).toString('latin1'));
    }
  });

  it('refuses a member whose bytes are not those its CRC-32 names, only once they have all been read', async () => {
    const bytes = wpress(FILES);
    const [, loaf] = await members(bytes);
    bytes[loaf.offset + WPRESS_HEADER + 2] ^= 0xff;
    await expect(readWpressMember(source(bytes), loaf, { maxBytes: 1024 })).rejects.toThrow(new WpressError('"uploads/2019/03/loaf.jpg" in it is damaged. Download or copy the backup again, then try again.'));
  });

  it('refuses a member larger than the read takes, before reading it', async () => {
    const bytes = wpress(FILES);
    const [, loaf] = await members(bytes);
    const src = source(bytes);
    await expect(readWpressMember(src, loaf, { maxBytes: 3 })).rejects.toThrow(WpressError);
    expect(src.reads).toBe(0);
  });

  it('finds a member again by where its header is, and nothing where there is none', async () => {
    const bytes = wpress(FILES);
    const found = await members(bytes);
    expect(await wpressMemberAt(source(bytes), found[3].offset)).toEqual(found[3]);
    await expect(wpressMemberAt(source(bytes), found[3].offset + 1)).rejects.toThrow(WpressError);
    await expect(wpressMemberAt(source(bytes), bytes.length - WPRESS_HEADER)).rejects.toThrow(WpressError);
  });

  it('refuses a backup cut short, with no end-of-file block, or whose end-of-file block says otherwise', async () => {
    const damaged = 'it is damaged or incomplete. Download or copy it again, then try again.';
    const whole = wpress(FILES);
    await expect(members(wpress(FILES, { noEnd: true }))).rejects.toThrow(damaged);
    await expect(members(whole.subarray(0, whole.length - 10))).rejects.toThrow(damaged);
    // A member running past the end, and a header that is not one.
    await expect(members(whole.subarray(0, WPRESS_HEADER + 5))).rejects.toThrow(damaged);
    const garbage = Buffer.from(whole);
    garbage.write('x', 260, 'latin1');
    await expect(members(garbage)).rejects.toThrow(damaged);
    // The end-of-file block's size names where it is.
    const moved = Buffer.from(whole);
    moved.write(String(whole.length - WPRESS_HEADER + 1), moved.length - WPRESS_HEADER + 255, 'latin1');
    await expect(members(moved)).rejects.toThrow(damaged);
  });

  it('stops walking and reading once aborted', async () => {
    const bytes = wpress(FILES);
    const abort = new AbortController();
    const seen: string[] = [];
    const walked = (async () => {
      for await (const m of scanWpress(source(bytes), { signal: abort.signal })) {
        seen.push(m.name);
        abort.abort();
      }
    })();
    await expect(walked).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
    expect(seen).toEqual(['package.json']);
    const [, loaf] = await members(bytes);
    await expect(
      (async () => {
        for await (const _ of wpressMemberBytes(source(bytes), loaf, { signal: abort.signal })) void _;
      })()
    ).rejects.toBe(abort.signal.reason);
  });

  it('tells a backup by its first header, its package.json, cut short or not, and nothing else for one', () => {
    const bytes = wpress(FILES);
    expect(isWpressHead(bytes.subarray(0, 256 * 1024))).toBe(true);
    expect(isWpressHead(wpress(FILES, { version: 'v1' }))).toBe(true);
    // Its reader says it is cut short.
    expect(isWpressHead(bytes.subarray(0, WPRESS_HEADER))).toBe(true);
    // A first member other than package.json, an end-of-file block alone, and anything that is not a header.
    expect(isWpressHead(wpress(FILES.slice(1)))).toBe(false);
    expect(isWpressHead(wpress([]))).toBe(false);
    expect(isWpressHead(wpress([{ name: 'nested/package.json', bytes: '{}' }]))).toBe(false);
    expect(isWpressHead(bytes.subarray(0, WPRESS_HEADER - 1))).toBe(false);
    expect(isWpressHead(Buffer.from('PK\u0003\u0004'.padEnd(5000, '\0')))).toBe(false);
    expect(isWpressHead(Buffer.alloc(5000, 'a'))).toBe(false);
    expect(isWpressHead(Buffer.alloc(5000))).toBe(false);
  });
});
