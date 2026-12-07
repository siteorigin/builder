/**
 * Recording a canvas region for the AI (#4539), what main does of it: each frame taken as the window shows it, as a
 * JPEG no larger than a frame is taken at and kept nowhere; the frames picked kept as screenshots, all of them or none,
 * each saying which frame of the recording it is and when it was taken; and what the model is told of them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_RECORDING_FRAMES,
  MAX_RECORDING_MS,
  RECORDING_FRAME_MAX_BYTES,
  RECORDING_MAX_EDGE,
  readFrameFacts,
  readScreenshot,
  screenshotCaption,
  screenshotFacts,
  type ChatScreenshot,
  type FrameKeepRequest
} from '@shared/chat-screenshots';
import {
  captureRecordingFrame,
  jpegSize,
  keepRecordingFrames,
  readFrameKeepRequest,
  type CapturedImage
} from '../../src/main/chat-screenshots';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const project = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-rec-'));
  dirs.push(d);
  return { dir: d, local: (...parts: string[]) => join(d, '.siteorigin', ...parts) };
};

/** The start of a JPEG that says it is `width` × `height`: its start, an APP0 segment, and a baseline frame header. */
function jpeg(width: number, height: number, pad = 0): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const sof = [
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1
  ];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, ...new Array(pad).fill(0), 0xff, 0xd9]);
}

function image(size: { width: number; height: number }, jpegs: Buffer[] = [Buffer.from(jpeg(size.width, size.height))]) {
  const resized: Array<{ width: number; height: number }> = [];
  let next = 0;
  const img = (s: { width: number; height: number }): CapturedImage => ({
    isEmpty: () => s.width === 0,
    getSize: () => s,
    resize: (o) => (resized.push({ width: o.width, height: o.height }), img(o)),
    toPNG: () => Buffer.alloc(0),
    toJPEG: () => jpegs[Math.min(next++, jpegs.length - 1)]
  });
  return { image: img(size), resized };
}

const keep = (over: Partial<FrameKeepRequest> = {}): FrameKeepRequest => ({
  recording: 'r_abcdefgh',
  count: 40,
  duration: 4900,
  page: { id: 'p_home', title: 'Home', route: '/' },
  viewport: { width: 1280, height: 800 },
  frames: [
    { index: 3, at: 250, region: { x: 0, y: 0, width: 600, height: 300 }, data: jpeg(600, 300) },
    { index: 20, at: 2400, region: { x: 0, y: 120, width: 600, height: 300 }, data: jpeg(640, 320) }
  ],
  ...over
});

describe('a frame of a recording', () => {
  it('is the region at the window’s zoom, no larger than a frame is taken at, with a small one for the timeline', async () => {
    const asked: unknown[] = [];
    const { image: img, resized } = image({ width: 2400, height: 1200 });
    const r = await captureRecordingFrame(
      { zoomFactor: 2, size: { width: 3000, height: 2000 }, capture: async (rect) => (asked.push(rect), img) },
      { x: 100, y: 50, width: 1200, height: 600 }
    );
    expect(asked).toEqual([{ x: 200, y: 100, width: 2400, height: 1200 }]);
    expect(r).toMatchObject({ ok: true, width: RECORDING_MAX_EDGE, height: 640 });
    // The frame at 1280 wide, and the timeline's at 240.
    expect(resized).toEqual([
      { width: 1280, height: 640 },
      { width: 240, height: 120 }
    ]);
  });

  it('is taken smaller until it fits, and not at all outside the window', async () => {
    const big = Buffer.alloc(RECORDING_FRAME_MAX_BYTES + 1);
    const small = Buffer.from(jpeg(960, 480));
    const { image: img, resized } = image({ width: 1280, height: 640 }, [big, big, small]);
    const r = await captureRecordingFrame(
      { zoomFactor: 1, size: { width: 2000, height: 2000 }, capture: async () => img },
      { x: 0, y: 0, width: 1280, height: 640 }
    );
    // Quality 80 then 65 at its own size, then three quarters of it.
    expect(r).toMatchObject({ ok: true, width: 960, height: 480 });
    expect(resized[0]).toEqual({ width: 960, height: 480 });
    const outside = await captureRecordingFrame(
      { zoomFactor: 1, size: { width: 100, height: 100 }, capture: async () => img },
      { x: 200, y: 200, width: 50, height: 50 }
    );
    expect(outside.ok).toBe(false);
  });

  it('is nothing when the picture can’t be encoded, or the opening ended while it was taken', async () => {
    const win = (img: CapturedImage) => ({ zoomFactor: 1, size: { width: 2000, height: 2000 }, capture: async () => img });
    const rect = { x: 0, y: 0, width: 400, height: 200 };
    expect((await captureRecordingFrame(win(image({ width: 400, height: 200 }, [Buffer.alloc(0)]).image), rect)).ok).toBe(false);
    expect((await captureRecordingFrame(win(image({ width: 400, height: 200 }).image), rect, () => false)).ok).toBe(false);
    // The frame encodes, its small one for the timeline doesn't.
    const good = Buffer.from(jpeg(400, 200));
    expect((await captureRecordingFrame(win(image({ width: 400, height: 200 }, [good, Buffer.alloc(0)]).image), rect)).ok).toBe(false);
  });
});

describe('a JPEG’s size read from its header', () => {
  it('reads the frame header past other segments, and nothing from what is not a JPEG', () => {
    expect(jpegSize(jpeg(1280, 720))).toEqual({ width: 1280, height: 720 });
    expect(jpegSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(jpegSize(jpeg(1280, 720).subarray(0, 24))).toBeNull();
    expect(jpegSize(jpeg(0, 720))).toBeNull();
    // A progressive frame header says its size too.
    const progressive = jpeg(800, 600);
    progressive[21] = 0xc2;
    expect(jpegSize(progressive)).toEqual({ width: 800, height: 600 });
    // A header shorter than its components, or the image data before any header, says nothing.
    const short = jpeg(800, 600);
    short[23] = 0x02;
    expect(jpegSize(short)).toBeNull();
    const data = jpeg(800, 600);
    data[21] = 0xda;
    expect(jpegSize(data)).toBeNull();
    // Nor does one that ends before its frame header.
    const ended = new Uint8Array([0xff, 0xd8, 0xff, 0xd9, ...jpeg(800, 600).subarray(2)]);
    expect(jpegSize(ended)).toBeNull();
  });
});

describe('the frames picked, as the editor asks for them to be kept', () => {
  it('reads a request of frames in the recording’s order', () => {
    const r = readFrameKeepRequest(keep());
    expect(r?.frames.map((f) => f.index)).toEqual([3, 20]);
    expect(r?.recording).toBe('r_abcdefgh');
  });

  it('refuses frames out of order or repeated, past the recording, too many, or not JPEGs of a frame’s size', () => {
    const [a, b] = keep().frames;
    expect(readFrameKeepRequest(keep({ frames: [b, a] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [a, a] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [{ ...a, index: 41 }] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [{ ...a, at: 5000 }] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [1, 2, 3, 4, 5].map((index) => ({ ...a, index })) }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [{ ...a, data: jpeg(RECORDING_MAX_EDGE + 1, 300) }] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [{ ...a, data: jpeg(300, RECORDING_MAX_EDGE + 1) }] }))).toBeNull();
    // Taken in order: a later frame is never taken earlier.
    expect(readFrameKeepRequest(keep({ frames: [a, { ...b, at: 100 }] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ duration: MAX_RECORDING_MS + 1 }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [{ ...a, data: new Uint8Array([1, 2, 3]) }] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ frames: [{ ...a, data: jpeg(600, 300, RECORDING_FRAME_MAX_BYTES) }] }))).toBeNull();
    expect(readFrameKeepRequest(keep({ recording: '../x' }))).toBeNull();
    expect(readFrameKeepRequest(keep({ count: MAX_RECORDING_FRAMES + 1 }))).toBeNull();
  });
});

describe('the frames picked, kept in the project’s private chat folder', () => {
  const decode = (bytes: Uint8Array) => ({ isEmpty: () => false, getSize: () => jpegSize(bytes) ?? { width: 0, height: 0 } });

  it('keeps each as a screenshot saying which frame it is and when it was taken, under .siteorigin only', async () => {
    const { dir, local } = project();
    const r = await keepRecordingFrames(decode, keep(), local, { now: new Date('2026-12-08T00:00:00.000Z') });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.screenshots.map((s) => s.frame)).toEqual([
      { recording: 'r_abcdefgh', index: 3, count: 40, at: 250, duration: 4900 },
      { recording: 'r_abcdefgh', index: 20, count: 40, at: 2400, duration: 4900 }
    ]);
    expect(r.screenshots[1]).toMatchObject({
      mediaType: 'image/jpeg',
      width: 640,
      height: 320,
      region: { x: 0, y: 120, width: 600, height: 300 },
      viewport: { width: 1280, height: 800, breakpoint: 'desktop' }
    });
    const folder = local('sessions', 'chat', 'screenshots');
    expect(readdirSync(folder).sort()).toEqual(r.screenshots.map((s) => `${s.id}.jpg`).sort());
    expect(new Uint8Array(readFileSync(join(folder, `${r.screenshots[0].id}.jpg`)))).toEqual(jpeg(600, 300));
    expect(new Uint8Array(readFileSync(join(folder, `${r.screenshots[1].id}.jpg`)))).toEqual(jpeg(640, 320));
    expect(readdirSync(dir)).toEqual(['.siteorigin']);
    // What it reads back as from the message: the same, frame and all.
    expect(readScreenshot(JSON.parse(JSON.stringify(r.screenshots[0])))).toEqual(r.screenshots[0]);
  });

  it('keeps none when one frame isn’t the picture it says, or the opening ends part way', async () => {
    const { local } = project();
    const req = keep();
    // The second decodes as a picture of another size than its header says.
    const lying = await keepRecordingFrames(
      (b) => (b === req.frames[1].data ? { isEmpty: () => false, getSize: () => ({ width: 640, height: 319 }) } : decode(b)),
      req,
      local
    );
    expect(lying.ok).toBe(false);
    expect(existsSync(local('sessions', 'chat', 'screenshots'))).toBe(false);

    const folder = local('sessions', 'chat', 'screenshots');
    const written = () => (existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.jpg')).length : 0);
    // The opening ends once the first file is written: it is taken away again.
    const cut = await keepRecordingFrames(decode, keep(), local, { still: () => written() < 1 });
    expect(cut.ok).toBe(false);
    expect(readdirSync(folder)).toEqual([]);
    // Or once the last is: none stay either.
    const late = await keepRecordingFrames(decode, keep(), local, { still: () => written() < 2 });
    expect(late.ok).toBe(false);
    expect(readdirSync(folder)).toEqual([]);

    const notOwned = await keepRecordingFrames(decode, keep(), local, { own: async () => false });
    expect(notOwned.ok).toBe(false);
  });
});

describe('a frame as the model and the chip name it', () => {
  const frame: ChatScreenshot = {
    id: 's_abcdefgh',
    mediaType: 'image/jpeg',
    width: 600,
    height: 300,
    page: { id: 'p_home', title: 'Home', route: '/' },
    viewport: { width: 1280, height: 800, breakpoint: 'desktop' },
    region: { x: 0, y: 120, width: 600, height: 300 },
    capturedAt: '2026-12-08T00:00:00.000Z',
    frame: { recording: 'r_abcdefgh', index: 20, count: 40, at: 2400, duration: 4900 }
  };

  it('says which frame of which recording it is, and when in it it was taken', () => {
    expect(screenshotFacts(frame, 2, 2)).toBe(
      'Screenshot 2: page "Home" ("p_home", "/") at 1280 px wide (the desktop breakpoint), the region 600 × 300 px at x 0, y 120 of the page, ' +
        'frame 20 of 40 of the 4.9 s recording "r_abcdefgh" of that region, taken 2.4 s in, shown as image 2 (600 × 300 px).'
    );
    expect(screenshotCaption(frame)).toBe('Home, Desktop (1280 px), frame 20 of 40 at 2.4 s');
    // A screenshot that is not a frame reads as it always did.
    const { frame: _f, ...still } = frame;
    expect(screenshotFacts(still, 1, 1)).not.toMatch(/frame|recording/);
  });

  it('drops frame facts that can’t be a recording’s', () => {
    expect(readFrameFacts(frame.frame)).toEqual(frame.frame);
    expect(readFrameFacts({ ...frame.frame, index: 0 })).toBeNull();
    expect(readFrameFacts({ ...frame.frame, index: 41 })).toBeNull();
    expect(readFrameFacts({ ...frame.frame, at: 5000 })).toBeNull();
    expect(readFrameFacts({ ...frame.frame!, duration: MAX_RECORDING_MS + 1 })).toBeNull();
    expect(readFrameFacts({ ...frame.frame!, at: -1 })).toBeNull();
    expect(readFrameFacts({ ...frame.frame, recording: 'x' })).toBeNull();
    expect(readScreenshot({ ...frame, frame: { index: 'two' } })).toEqual((({ frame: _f, ...rest }) => rest)(frame));
  });
});
