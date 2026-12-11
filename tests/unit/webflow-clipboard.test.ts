import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HeldCopy } from '@shared/api';
import { WEBFLOW_LIMITS, WEBFLOW_UNREAD } from '@engine/webflow-paste';
import { AppClipboard } from '../../src/main/app-clipboard';
import { pickledValue, readWebflowClipboard, type ClipboardReader } from '../../src/main/webflow-clipboard';

// A section copied in Webflow's Designer, read from the system clipboard for ⌘V on the canvas (#5387). Designer's
// `application/json` reaches Electron's clipboard only inside Chromium's web custom data entry, a pickle of UTF-16
// strings: the fixture is that entry as Chromium (Electron 45 on macOS) wrote it for a page that copied
// designer-section.json as application/json, beside the plain text "Designer section".
const FIXTURES = join(__dirname, 'fixtures/webflow');
const DESIGNER = readFileSync(join(FIXTURES, 'designer-section.json'), 'utf8');
const PICKLED = new Uint8Array(readFileSync(join(FIXTURES, 'designer-section.web-custom-data.bin')));
const MAC = 'electron application/osclipboard;format="org.chromium.web-custom-data"';
const WINDOWS = 'electron application/osclipboard;format="Chromium Web Custom MIME Data Format"';
const LINUX = 'electron application/osclipboard;format="chromium/x-web-custom-data"';

/** Web custom data as Chromium writes it: the payload's size, how many types, then each type and its value. */
function pickle(entries: Array<[string, string]>, { size }: { size?: number } = {}): Uint8Array {
  const parts: number[] = [];
  const u32 = (n: number) => parts.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  const str = (s: string) => {
    u32(s.length);
    for (let i = 0; i < s.length; i++) parts.push(s.charCodeAt(i) & 255, s.charCodeAt(i) >>> 8);
    while (parts.length % 4) parts.push(0);
  };
  u32(0);
  u32(entries.length);
  for (const [type, value] of entries) {
    str(type);
    str(value);
  }
  const bytes = new Uint8Array(parts);
  new DataView(bytes.buffer).setUint32(0, size ?? bytes.length - 4, true);
  return bytes;
}

/** A clipboard holding one entry of `kinds`, each read as a Blob of its bytes, the way Electron's clipboard answers. */
function board(kinds: Record<string, Uint8Array | string>): ClipboardReader & { reads: number } {
  const b = {
    reads: 0,
    read: async () => {
      b.reads++;
      return [
        {
          types: Object.keys(kinds),
          getType: async (type: string) => new Blob([kinds[type]] as ConstructorParameters<typeof Blob>[0])
        }
      ];
    }
  };
  return b;
}

describe('Webflow’s JSON in Chromium’s web custom data', () => {
  it('reads Designer’s payload from the entry as Chromium wrote it', () => {
    expect(pickledValue(PICKLED, 'application/json')).toEqual({
      length: DESIGNER.length,
      head: DESIGNER.slice(0, 200),
      text: DESIGNER
    });
    expect(pickledValue(PICKLED, 'text/html')).toBeNull();
    // From a view into a larger buffer, as well.
    const within = new Uint8Array(PICKLED.length + 8);
    within.set(PICKLED, 8);
    expect(pickledValue(within.subarray(8), 'application/json')?.text).toBe(DESIGNER);
  });

  it('finds the type among others, whatever its place', () => {
    const bytes = pickle([
      ['text/x-other', 'abc'],
      ['application/json', '{"a":1}']
    ]);
    expect(pickledValue(bytes, 'application/json')?.text).toBe('{"a":1}');
    expect(pickledValue(bytes, 'text/x-other')?.text).toBe('abc');
  });

  it('knows a value from the entry’s start alone by its length and first characters', () => {
    const head = PICKLED.subarray(0, 600);
    const value = pickledValue(head, 'application/json');
    expect(value).toMatchObject({ length: DESIGNER.length, text: null });
    expect(DESIGNER.startsWith(value!.head)).toBe(true);
    expect(value!.head.length).toBeGreaterThan(100);
    // Cut within a character of the first ones (the value starts at byte 48): that character's first byte is left out.
    const odd = pickledValue(PICKLED.subarray(0, 48 + 2 * 50 + 1), 'application/json');
    expect(odd).toMatchObject({ length: DESIGNER.length, text: null, head: DESIGNER.slice(0, 50) });
  });

  it('reads nothing from an entry whose lengths run past its bytes, or are negative, or that is cut short', () => {
    const good = pickle([['application/json', '{"a":1}']]);
    // A type name longer than the entry.
    const long = good.slice();
    new DataView(long.buffer).setInt32(8, 1_000_000, true);
    expect(pickledValue(long, 'application/json')).toBeNull();
    const negative = good.slice();
    new DataView(negative.buffer).setInt32(8, -1, true);
    expect(pickledValue(negative, 'application/json')).toBeNull();
    // A value's length negative (after the type's 4 + 2 × 16 bytes).
    const negativeValue = good.slice();
    new DataView(negativeValue.buffer).setInt32(8 + 4 + 32, -1, true);
    expect(pickledValue(negativeValue, 'application/json')).toBeNull();
    // A payload size smaller than the bytes: nothing past it is read.
    expect(pickledValue(pickle([['application/json', '{"a":1}']], { size: 20 }), 'application/json')).toBeNull();
    // More entries promised than there are.
    const more = good.slice();
    new DataView(more.buffer).setUint32(4, 1_000_000, true);
    expect(pickledValue(more, 'text/plain')).toBeNull();
    expect(pickledValue(good.subarray(0, 6), 'application/json')).toBeNull();
    expect(pickledValue(new Uint8Array(), 'application/json')).toBeNull();
    // A payload size larger than the bytes reads only what is there.
    expect(pickledValue(pickle([['application/json', '{"a":1}']], { size: 1 << 30 }), 'application/json')?.text).toBe('{"a":1}');
  });
});

describe('reading the clipboard for ⌘V', () => {
  it('reads Designer’s payload from the web custom data on macOS, Windows and Linux, with a stamp', async () => {
    for (const name of [MAC, WINDOWS, LINUX]) {
      const read = await readWebflowClipboard(board({ 'text/plain': 'Designer section', [name]: PICKLED }));
      expect(read.text).toBe(DESIGNER);
      expect(read.tooLarge).toBeUndefined();
      expect(read.stamp).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('gives the same payload the same stamp, and another payload another', async () => {
    const a = await readWebflowClipboard(board({ [MAC]: PICKLED }));
    const again = await readWebflowClipboard(board({ [MAC]: PICKLED }));
    // Another payload of the same length.
    const other = DESIGNER.replace('Section', 'Sektion');
    expect(other).toHaveLength(DESIGNER.length);
    const b = await readWebflowClipboard(board({ [MAC]: pickle([['application/json', other]]) }));
    expect(again.stamp).toBe(a.stamp);
    expect(b.stamp).not.toBe(a.stamp);
    // Shared as plain text, the same payload is the same copy.
    expect((await readWebflowClipboard(board({ 'text/plain': DESIGNER }))).stamp).toBe(a.stamp);
  });

  it('reads Designer’s payload shared as plain text', async () => {
    expect(await readWebflowClipboard(board({ 'text/plain': DESIGNER }))).toMatchObject({ text: DESIGNER });
  });

  it('holds nothing for other JSON, other text, a copied picture, or a clipboard it can’t read (stamped unread)', async () => {
    const none = { text: null, stamp: null };
    expect(await readWebflowClipboard(board({ [MAC]: pickle([['application/json', '{"type":"@figma/node"}']]) }))).toEqual(none);
    expect(await readWebflowClipboard(board({ 'text/plain': 'Hello there' }))).toEqual(none);
    // JSON that only mentions Designer's type within it, which Webflow paste refuses.
    expect(await readWebflowClipboard(board({ 'text/plain': '{"example":{"type":"@webflow/XscpData","payload":{}}}' }))).toEqual(none);
    expect(await readWebflowClipboard(board({ 'text/plain': '{"type":"@webflow/XscpData","payload":"nodes"}' }))).toEqual(none);
    expect(await readWebflowClipboard(board({ 'image/png': new Uint8Array([137, 80, 78, 71]) }))).toEqual(none);
    expect(await readWebflowClipboard(board({ [MAC]: new Uint8Array([1, 2, 3]) }))).toEqual(none);
    expect(
      await readWebflowClipboard({
        read: async () => {
          throw new Error('The clipboard is busy.');
        }
      })
    ).toEqual({ text: null, stamp: WEBFLOW_UNREAD });
  });

  it('holds nothing, stamped unread, when the clipboard hasn’t answered in time', async () => {
    const started = Date.now();
    expect(await readWebflowClipboard({ read: () => new Promise(() => {}) }, 20)).toEqual({ text: null, stamp: WEBFLOW_UNREAD });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('reads plain text within what a paste takes whole, however many bytes its characters take', async () => {
    // Each character three bytes as UTF-8: more bytes than the web custom data's UTF-16 would take.
    const wide = `{"type":"@webflow/XscpData","payload":{"nodes":[],"pad":"${'€'.repeat(800_000)}"}}`;
    expect(wide.length).toBeLessThan(WEBFLOW_LIMITS.chars);
    expect(Buffer.byteLength(wide)).toBeGreaterThan(WEBFLOW_LIMITS.chars * 2 + 64 * 1024);
    expect(await readWebflowClipboard(board({ 'text/plain': wide }))).toMatchObject({ text: wide });
  });

  it('says a payload too large to paste is too large, without reading all of it', async () => {
    const big = `{"type":"@webflow/XscpData","payload":{"nodes":[],"pad":"${'x'.repeat(WEBFLOW_LIMITS.chars)}"}}`;
    const json = await readWebflowClipboard(board({ [MAC]: pickle([['application/json', big]]) }));
    expect(json).toMatchObject({ text: null, tooLarge: true });
    expect(json.stamp).toMatch(/^[0-9a-f]{32}$/);
    expect(await readWebflowClipboard(board({ 'text/plain': big }))).toMatchObject({ text: null, tooLarge: true });
    // Far past what a paste takes: only the entry's start is read.
    const huge = big.replace('"pad":"', `"pad":"${'x'.repeat(WEBFLOW_LIMITS.chars)}`);
    expect(await readWebflowClipboard(board({ [MAC]: pickle([['application/json', huge]]) }))).toMatchObject({
      text: null,
      tooLarge: true
    });
    expect(await readWebflowClipboard(board({ 'text/plain': huge.repeat(2) }))).toMatchObject({ text: null, tooLarge: true });
  });
});

describe('an HTML snippet copied as text, for ⌘V (#5512)', () => {
  const SNIPPET = '<section>\n  <h2>Our work</h2>\n  <p>Gardens that grow.</p>\n</section>';

  it('reads markup copied as plain text as HTML, with a stamp, after Webflow’s own copy', async () => {
    const r = await readWebflowClipboard(board({ 'text/plain': SNIPPET }));
    expect(r).toEqual({ text: SNIPPET, kind: 'html', stamp: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect((await readWebflowClipboard(board({ 'text/plain': SNIPPET }))).stamp).toBe(r.stamp);
    // Designer's copy beside it is still Designer's.
    expect(await readWebflowClipboard(board({ [MAC]: PICKLED, 'text/plain': SNIPPET }))).toMatchObject({ text: DESIGNER });
    expect((await readWebflowClipboard(board({ [MAC]: PICKLED, 'text/plain': SNIPPET }))).kind).toBeUndefined();
  });

  it('reads Designer’s copy in a later entry before an HTML snippet in an earlier one', async () => {
    const entry = (kinds: Record<string, Uint8Array | string>) => ({
      types: Object.keys(kinds),
      getType: async (type: string) => new Blob([kinds[type]] as ConstructorParameters<typeof Blob>[0])
    });
    const r = await readWebflowClipboard({ read: async () => [entry({ 'text/plain': SNIPPET }), entry({ [MAC]: PICKLED })] });
    expect(r).toMatchObject({ text: DESIGNER });
    expect(r.kind).toBeUndefined();
  });

  it('leaves ordinary text alone, and what a browser copies of a page it shows', async () => {
    expect(await readWebflowClipboard(board({ 'text/plain': '<div is a generic container' }))).toEqual({ text: null, stamp: null });
    const none = { text: null, stamp: null };
    expect(await readWebflowClipboard(board({ 'text/plain': 'Gardens <b>that</b> grow' }))).toEqual(none);
    expect(await readWebflowClipboard(board({ 'text/plain': 'Our work', 'text/html': '<meta charset="utf-8"><h2>Our work</h2>' }))).toEqual(
      none
    );
  });

  it('says a snippet too large to paste is too large', async () => {
    const big = `<div>${'x'.repeat(WEBFLOW_LIMITS.chars)}</div>`;
    expect(await readWebflowClipboard(board({ 'text/plain': big }))).toMatchObject({ text: null, tooLarge: true, kind: 'html' });
    expect(await readWebflowClipboard(board({ 'text/plain': big.repeat(4) }))).toMatchObject({ text: null, tooLarge: true, kind: 'html' });
  });
});

describe('the app’s clipboard stamps each Copy (#5387)', () => {
  const element: HeldCopy = { kind: 'element', dir: '/sites/a', projectId: 'p1' };
  const pricing: HeldCopy = {
    kind: 'component',
    id: 'cp_pricing',
    dir: '/sites/a',
    projectId: 'p1',
    definitionId: 'pricingCard',
    label: 'Pricing card',
    role: 'section'
  };

  it('with the Webflow copy on the clipboard as the Copy is asked for, not once it is taken', async () => {
    let now: string | null = 'webflow-1';
    const clip = new AppClipboard(async () => now);
    let take!: () => void;
    const taking = clip.copy(
      () => new Promise<{ ok: boolean }>((r) => (take = () => r({ ok: true }))),
      () => pricing
    );
    // A section copied in Webflow while the project is still taking the Copy is newer than it.
    await Promise.resolve();
    now = 'webflow-2';
    take();
    await taking;
    expect(await clip.getStamped()).toEqual({ ...pricing, stamp: 'webflow-1' });
  });

  it('keeps the held copy’s stamp when a later Copy is refused, and none when nothing is held', async () => {
    let now: string | null = null;
    const clip = new AppClipboard(async () => now);
    expect(await clip.getStamped()).toBeNull();
    await clip.copy(
      () => ({ ok: true }),
      () => element
    );
    now = 'webflow-1';
    await clip.copy(
      () => ({ ok: false }),
      () => null
    );
    expect(await clip.getStamped()).toEqual({ ...element, stamp: null });
  });

  it('stamps the copy unread when the clipboard can’t be read, and still holds it', async () => {
    const clip = new AppClipboard(() => Promise.reject(new Error('busy')));
    await clip.copy(
      () => ({ ok: true }),
      () => pricing
    );
    expect(await clip.getStamped()).toEqual({ ...pricing, stamp: WEBFLOW_UNREAD });
  });
});
