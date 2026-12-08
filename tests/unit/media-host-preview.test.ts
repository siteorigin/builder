/**
 * Previews of a media host's files (#4644): a loopback address per preview that streams the file from its host, served
 * as the type its name says, with the byte ranges a player asks for passed through, and nothing once the preview ends.
 */
import { request } from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { MediaHostPreviews, MEDIA_HOST_PREVIEW_IDLE_MS, type PreviewRead } from '../../src/main/media-hosts/preview';
import { replyOf, type MediaResponse } from '../../src/main/media-hosts/net';

let previews: MediaHostPreviews;
afterEach(() => previews?.stop());

/** One request to `url`, with the headers given: its status, headers and body. */
function get(url: string, opts: { method?: string; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((done, fail) => {
    const r = request(url, { method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      res.on('error', fail);
    });
    r.on('error', fail);
    r.end();
  });
}

const file =
  (text: string): PreviewRead =>
  async (range): Promise<MediaResponse> => {
    const m = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
    if (!m)
      return { status: 200, headers: { 'content-length': String(text.length), 'content-type': 'text/html' }, body: Readable.from([text]) };
    const end = m[2] ? Number(m[2]) : text.length - 1;
    const part = text.slice(Number(m[1]), end + 1);
    return {
      status: 206,
      headers: { 'content-length': String(part.length), 'content-range': `bytes ${m[1]}-${end}/${text.length}` },
      body: Readable.from([part])
    };
  };

describe('media host previews', () => {
  it('serves the file as the type its name says, never the host’s, and passes a range through', async () => {
    previews = new MediaHostPreviews();
    const { url } = await previews.open(file('0123456789'), 'video/mp4', 'intro clip.mp4', 'mh_1');
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\/intro%20clip\.mp4$/);
    const whole = await get(url);
    expect(whole).toMatchObject({ status: 200, body: '0123456789' });
    expect(whole.headers['content-type']).toBe('video/mp4');
    expect(whole.headers['x-content-type-options']).toBe('nosniff');
    expect(whole.headers['content-security-policy']).toContain('sandbox');
    const part = await get(url, { headers: { range: 'bytes=3-6' } });
    expect(part).toMatchObject({ status: 206, body: '3456' });
    expect(part.headers['content-range']).toBe('bytes 3-6/10');
    // A range that is not one range of numbers is not passed on: the whole file comes back.
    const odd = await get(url, { headers: { range: 'bytes=0-1,4-5' } });
    expect(odd).toMatchObject({ status: 200, body: '0123456789' });
    const head = await get(url, { method: 'HEAD' });
    expect(head).toMatchObject({ status: 200, body: '' });
  });

  it('answers only its own tickets, by this computer’s address, and only reads', async () => {
    previews = new MediaHostPreviews();
    const { url, ticket } = await previews.open(file('abc'), 'image/png', 'a.png', 'mh_1');
    const port = new URL(url).port;
    expect((await get(`http://127.0.0.1:${port}/${'0'.repeat(48)}/a.png`)).status).toBe(404);
    expect((await get(url, { method: 'POST' })).status).toBe(405);
    // A web name resolved to this computer (DNS rebinding) is not the editor's.
    expect((await get(url, { headers: { host: `evil.example:${port}` } })).status).toBe(421);
    previews.release(ticket);
    expect((await get(url)).status).toBe(404);
    expect(previews.size).toBe(0);
  });

  it('says the host failed, without its words, when it refuses the read', async () => {
    previews = new MediaHostPreviews();
    const { url } = await previews.open(
      async () => replyOf(403, '<Error>AccessDenied for secret-key</Error>'),
      'image/jpeg',
      'a.jpg',
      'mh_1'
    );
    const r = await get(url);
    expect(r.status).toBe(502);
    expect(r.body).toBe('');
    const missing = await previews.open(async () => replyOf(404), 'image/jpeg', 'b.jpg', 'mh_1');
    expect((await get(missing.url)).status).toBe(404);
    const broken = await previews.open(async () => Promise.reject(new Error('ENOTFOUND')), 'image/jpeg', 'c.jpg', 'mh_1');
    expect((await get(broken.url)).status).toBe(502);
  });

  /** A preview of a file whose host sends a little and then holds the rest, and what its read was given. */
  async function held(connection = 'mh_1') {
    const body = new PassThrough();
    const seen: { signal?: AbortSignal } = {};
    const opened = await previews.open(
      async (_range, s) => {
        seen.signal = s;
        return { status: 200, headers: {}, body } satisfies MediaResponse;
      },
      'video/mp4',
      'long.mp4',
      connection
    );
    let response: import('node:http').IncomingMessage | undefined;
    let req: import('node:http').ClientRequest | undefined;
    const closed = new Promise<boolean>((done) => {
      req = request(opened.url, (res) => {
        response = res;
        res.on('data', () => undefined);
        res.on('close', () => done(!res.complete));
      });
      req.on('error', () => done(true));
      req.end();
    });
    body.write('first bytes');
    await new Promise((r) => setTimeout(r, 30));
    return { ...opened, seen, closed, body, response: () => response, req: () => req! };
  }

  it('stops a read under way, and its response, when its preview ends', async () => {
    previews = new MediaHostPreviews();
    const h = await held();
    expect(h.seen.signal?.aborted).toBe(false);
    previews.release(h.ticket);
    expect(h.seen.signal?.aborted).toBe(true);
    // The response ends cut short, though the host's reply never ended.
    expect(await h.closed).toBe(true);
  });

  it('stops the read when the player lets go', async () => {
    previews = new MediaHostPreviews();
    const h = await held();
    h.req().destroy();
    await expect.poll(() => h.seen.signal?.aborted).toBe(true);
    expect(previews.size).toBe(1);
  });

  it('ends the previews of a connection that was removed, and only those', async () => {
    previews = new MediaHostPreviews();
    const gone = await held('mh_gone');
    const kept = await previews.open(file('abc'), 'image/png', 'a.png', 'mh_kept');
    previews.releaseConnection('mh_gone');
    expect(gone.seen.signal?.aborted).toBe(true);
    expect((await get(gone.url)).status).toBe(404);
    expect((await get(kept.url)).status).toBe(200);
    // A preview of it that was on its way as it went is refused.
    await expect(previews.open(file('abc'), 'image/png', 'b.png', 'mh_gone')).rejects.toThrow();
  });

  it('says a refused range holds nothing, and reads none of a file for HEAD', async () => {
    previews = new MediaHostPreviews();
    const refused = await previews.open(
      async () => ({
        status: 416,
        headers: { 'content-length': '120', 'content-range': 'bytes */10' },
        body: Readable.from(['<Error>InvalidRange</Error>'])
      }),
      'video/mp4',
      'a.mp4',
      'mh_1'
    );
    const r = await get(refused.url, { headers: { range: 'bytes=50-' } });
    expect(r).toMatchObject({ status: 416, body: '' });
    expect(r.headers['content-length']).toBe('0');
    expect(r.headers['content-range']).toBe('bytes */10');
    let pulled = 0;
    const big = new Readable({
      read() {
        pulled++;
        this.push(Buffer.alloc(64 * 1024));
      }
    });
    const head = await previews.open(
      async () => ({ status: 200, headers: { 'content-length': '999999999' }, body: big }),
      'video/mp4',
      'b.mp4',
      'mh_1'
    );
    expect((await get(head.url, { method: 'HEAD' })).status).toBe(200);
    expect(big.destroyed).toBe(true);
    expect(pulled).toBeLessThan(5);
  });

  it('hands out no preview opened as the project closed', async () => {
    previews = new MediaHostPreviews();
    const opening = previews.open(file('abc'), 'image/png', 'a.png', 'mh_1');
    previews.stop();
    await expect(opening).rejects.toThrow();
    expect(previews.size).toBe(0);
  });

  it('lets a preview left unasked for lapse, and stops everything when the project closes', async () => {
    let now = 1_000;
    previews = new MediaHostPreviews({ now: () => now });
    const { url } = await previews.open(file('abc'), 'image/png', 'a.png', 'mh_1');
    expect((await get(url)).status).toBe(200);
    now += MEDIA_HOST_PREVIEW_IDLE_MS + 1;
    expect((await get(url)).status).toBe(404);
    const again = await previews.open(file('abc'), 'image/png', 'a.png', 'mh_1');
    previews.stop();
    expect(previews.size).toBe(0);
    await expect(get(again.url)).rejects.toThrow();
  });
});
