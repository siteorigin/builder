import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newId } from '../../src/shared/editorial/bytes';
import { imageInfo } from '../../src/main/project/media';
import type { SubmissionRecord } from '../../relay/writer/db';
import { attachmentName, pictureHeader } from '../../relay/writer/photos';
import { convertBlock, insertText, linkAt, normalizeBlocks, normalizeRun, setLink, splitRun, toggleMark } from '../../relay/writer/runs';
import { DOWNLOAD_WARNING_MS, packageFileName, submissionStatus } from '../../relay/writer/status';

/**
 * The browser writer's pure parts (relay/writer/): the rich text model its editor keeps, the header checks its photos
 * pass before anything decodes them, and what it tells the writer about each submission. The page itself runs in
 * relay-writer-browser.test.ts.
 */

describe('runs of text', () => {
  const run = [{ text: 'Hello ' }, { text: 'bold', strong: true as const }, { text: ' world' }];

  it('joins neighbours of the same formatting and drops empty spans, as the protocol’s strict spans want', () => {
    expect(normalizeRun([{ text: 'a' }, { text: '' }, { text: 'b', strong: false }, { text: 'c', em: true }])).toEqual([
      { text: 'ab' },
      { text: 'c', em: true }
    ]);
  });

  it('splits at an offset inside a span, keeping each side’s formatting', () => {
    expect(splitRun(run, 8)).toEqual([
      [{ text: 'Hello ' }, { text: 'bo', strong: true }],
      [{ text: 'ld', strong: true }, { text: ' world' }]
    ]);
  });

  it('turns a mark on for a selection, and off when all of it has the mark', () => {
    const on = toggleMark(run, 0, 10, 'strong');
    expect(on).toEqual([{ text: 'Hello bold', strong: true }, { text: ' world' }]);
    expect(toggleMark(on, 6, 10, 'strong')).toEqual([{ text: 'Hello ', strong: true }, { text: 'bold world' }]);
  });

  it('links a selection, finds the link at the caret, and unlinks it', () => {
    const link = { type: 'url' as const, target: 'https://example.com' };
    const linked = setLink(run, 0, 5, link);
    expect(linked[0]).toEqual({ text: 'Hello', link });
    expect(linkAt(linked, 2, 2)).toEqual(link);
    expect(linkAt(linked, 5, 5)).toEqual(link);
    expect(linkAt(linked, 7, 7)).toBeNull();
    expect(setLink(linked, 0, 5, null)).toEqual(run);
  });

  it('types over a selection in the formatting of what it replaces', () => {
    expect(insertText(run, 6, 10, 'BIG')).toEqual([[{ text: 'Hello ' }, { text: 'BIG', strong: true }, { text: ' world' }], 9]);
    expect(insertText([], 0, 0, 'x')).toEqual([[{ text: 'x' }], 1]);
  });
});

describe('blocks', () => {
  it('turn into other kinds keeping their words, and code keeps only the text', () => {
    const p = { type: 'p' as const, spans: [{ text: 'One', em: true as const }] };
    expect(convertBlock(p, 'ul')).toEqual([{ type: 'ul', items: [[{ text: 'One', em: true }]] }]);
    expect(convertBlock({ type: 'ol', items: [[{ text: 'a' }], [{ text: 'b' }]], depth: 2 }, 'h2')).toEqual([
      { type: 'h2', spans: [{ text: 'a' }] },
      { type: 'h2', spans: [{ text: 'b' }] }
    ]);
    expect(convertBlock({ type: 'ul', items: [[{ text: 'a', strong: true }], [{ text: 'b' }]] }, 'pre')).toEqual([
      { type: 'pre', spans: [{ text: 'a\nb' }] }
    ]);
    expect(convertBlock({ type: 'pre', spans: [{ text: 'x\ny' }] }, 'check')).toEqual([
      { type: 'check', items: [[{ text: 'x' }], [{ text: 'y' }]] }
    ]);
  });

  it('join neighbouring lists of the same kind and depth, and no others', () => {
    const blocks = normalizeBlocks([
      { type: 'ul', items: [[{ text: 'a' }]] },
      { type: 'ul', items: [[{ text: 'b' }]] },
      { type: 'ul', items: [[{ text: 'c' }]], depth: 2 },
      { type: 'ol', items: [[{ text: 'd' }]] }
    ]);
    expect(blocks).toEqual([
      { type: 'ul', items: [[{ text: 'a' }], [{ text: 'b' }]] },
      { type: 'ul', items: [[{ text: 'c' }]], depth: 2 },
      { type: 'ol', items: [[{ text: 'd' }]] }
    ]);
  });
});

/** A PNG's signature and header, then `chunks` (type and data) and an image data chunk. */
function png(width: number, height: number, chunks: string[] = []): Uint8Array {
  const chunk = (type: string, data: number[]) => {
    const length = [24, 16, 8, 0].map((s) => (data.length >>> s) & 0xff);
    return [...length, ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  };
  const be = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 0xff);
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk('IHDR', [...be(width), ...be(height), 8, 6, 0, 0, 0]),
    ...chunks.flatMap((type) => chunk(type, [0, 0, 0, 1, 0, 0, 0, 0])),
    ...chunk('IDAT', [0])
  ]);
}

/** An extended WebP of `width` by `height` with `frames` animation frames. */
function webp(width: number, height: number, frames: number): Uint8Array {
  const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * i)) & 0xff);
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const vp8x = [...ascii('VP8X'), ...le(10, 4), frames > 1 ? 0x02 : 0, 0, 0, 0, ...le(width - 1, 3), ...le(height - 1, 3)];
  const anmf = Array.from({ length: frames > 1 ? frames : 0 }, () => [...ascii('ANMF'), ...le(2, 4), 0, 0]).flat();
  const body = [...ascii('WEBP'), ...vp8x, ...anmf];
  return Uint8Array.from([...ascii('RIFF'), ...le(body.length, 4), ...body]);
}

describe('a photo’s header', () => {
  it('gives a JPEG’s size as Builder reads it', () => {
    const bytes = readFileSync('tests/fixtures/sample-photos/dining.jpg');
    const info = imageInfo(bytes, 'image/jpeg')!;
    expect(pictureHeader(new Uint8Array(bytes), 'image/jpeg')).toEqual({ width: info.width, height: info.height, frames: 1 });
  });

  it('gives a PNG’s size, and calls an animated one animated', () => {
    expect(pictureHeader(png(1200, 800), 'image/png')).toEqual({ width: 1200, height: 800, frames: 1 });
    expect(pictureHeader(png(10, 10, ['acTL']), 'image/png')).toBe('animated');
    expect(pictureHeader(png(10, 10, ['tEXt', 'acTL']), 'image/png')).toBe('animated');
  });

  it('counts every frame of an animated WebP against its canvas', () => {
    expect(pictureHeader(webp(4000, 3000, 1), 'image/webp')).toEqual({ width: 4000, height: 3000, frames: 1 });
    expect(pictureHeader(webp(2000, 2000, 7), 'image/webp')).toEqual({ width: 2000, height: 2000, frames: 7 });
  });

  it('reads nothing from a damaged header', () => {
    expect(pictureHeader(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2]), 'image/jpeg')).toBeNull();
    expect(pictureHeader(png(0, 10), 'image/png')).toBeNull();
    expect(pictureHeader(Uint8Array.from([0x52, 0x49, 0x46, 0x46]), 'image/webp')).toBeNull();
  });

  it('names a file as a submission may carry it', () => {
    expect(attachmentName('a/b\\c\u0001.jpg', 'image/jpeg')).toBe('a_b_c_.jpg');
    expect(attachmentName('   ', 'image/webp')).toBe('photo.webp');
    expect(attachmentName('x'.repeat(300), 'image/png')).toHaveLength(200);
  });
});

describe('what the writer is told about a submission', () => {
  const NOW = Date.UTC(2026, 11, 7);
  const DAY = 24 * 60 * 60 * 1000;
  const record = (extra: Partial<SubmissionRecord> = {}): SubmissionRecord =>
    ({
      submissionId: newId(),
      grantKey: 'g',
      assignmentId: newId(),
      envelope: {},
      body: [],
      attachments: [],
      title: 'Spring: open day!',
      draft: {},
      note: '',
      revision: 1,
      sealedAt: NOW,
      state: 'sealed',
      ...extra
    }) as unknown as SubmissionRecord;
  const receipt = (expiresAt: number) => ({
    kind: 'submission' as const,
    messageId: newId(),
    digest: 'd',
    seq: 1,
    acceptedAt: NOW,
    expiresAt
  });

  it('claims queued only with a receipt, received only once collected, and a decision over both', () => {
    expect(submissionStatus(record(), NOW)).toMatchObject({ label: 'Waiting to send', urgeDownload: false });
    expect(submissionStatus(record({ refused: true, problem: 'Refused.' }), NOW)).toMatchObject({ label: 'Not sent', detail: 'Refused.' });
    expect(submissionStatus(record({ state: 'queued', receipt: receipt(NOW + 30 * DAY) }), NOW)).toMatchObject({
      label: 'Queued for owner',
      urgeDownload: false
    });
    expect(submissionStatus(record({ state: 'received', receipt: receipt(NOW + 30 * DAY), receivedAt: NOW }), NOW).label).toBe(
      'Received in Builder'
    );
    const decided = (decision: 'accept' | 'reject' | 'request-changes') =>
      submissionStatus(record({ state: 'received', decision: { decision, feedback: 'Why.', decidedAt: NOW, by: 'owner' } }), NOW);
    expect(decided('request-changes')).toMatchObject({ label: 'Changes requested', feedback: 'Why.' });
    expect(decided('accept')).toMatchObject({ label: 'Approved' });
    expect(decided('accept').detail).toContain('goes live when the site owner publishes');
    expect(decided('reject').label).toBe('Declined');
  });

  it('urges keeping a copy in the mailbox’s last week, and once it has let the submission go', () => {
    const queued = (left: number) => submissionStatus(record({ state: 'queued', receipt: receipt(NOW + left) }), NOW);
    expect(queued(DOWNLOAD_WARNING_MS + DAY).urgeDownload).toBe(false);
    expect(queued(DOWNLOAD_WARNING_MS).urgeDownload).toBe(true);
    expect(queued(0)).toMatchObject({ label: 'Left the mailbox', urgeDownload: true });
  });

  it('names an encrypted copy after its title and day', () => {
    expect(packageFileName(record())).toBe('spring-open-day-2026-12-07.siteorigin-submission.json');
  });
});
