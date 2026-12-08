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
    const { url } = await previews.open(file('0123456789'), 'video/mp4', 'intro clip.mp4');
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
    const { url, ticket } = await previews.open(file('abc'), 'image/png', 'a.png');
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
    const { url } = await previews.open(async () => replyOf(403, '<Error>AccessDenied for secret-key</Error>'), 'image/jpeg', 'a.jpg');
    const r = await get(url);
    expect(r.status).toBe(502);
    expect(r.body).toBe('');
    const missing = await previews.open(async () => replyOf(404), 'image/jpeg', 'b.jpg');
    expect((await get(missing.url)).status).toBe(404);
    const broken = await previews.open(async () => Promise.reject(new Error('ENOTFOUND')), 'image/jpeg', 'c.jpg');
    expect((await get(broken.url)).status).toBe(502);
  });

  it('stops a read under way when its preview ends', async () => {
    previews = new MediaHostPreviews();
    const body = new PassThrough();
    let signal: AbortSignal | undefined;
    const { url, ticket } = await previews.open(
      async (_range, s) => {
        signal = s;
        return { status: 200, headers: {}, body } satisfies MediaResponse;
      },
      'video/mp4',
      'long.mp4'
    );
    const got = new Promise<number>((done) => {
      const r = request(url, (res) => {
        res.on('data', () => undefined);
        res.on('close', () => done(res.statusCode ?? 0));
      });
      r.on('error', () => done(-1));
      r.end();
    });
    body.write('first bytes');
    await new Promise((r) => setTimeout(r, 30));
    expect(signal?.aborted).toBe(false);
    previews.release(ticket);
    expect(signal?.aborted).toBe(true);
    body.destroy();
    await got;
  });

  it('lets a preview left unasked for lapse, and stops everything when the project closes', async () => {
    let now = 1_000;
    previews = new MediaHostPreviews({ now: () => now });
    const { url } = await previews.open(file('abc'), 'image/png', 'a.png');
    expect((await get(url)).status).toBe(200);
    now += MEDIA_HOST_PREVIEW_IDLE_MS + 1;
    expect((await get(url)).status).toBe(404);
    const again = await previews.open(file('abc'), 'image/png', 'a.png');
    previews.stop();
    expect(previews.size).toBe(0);
    await expect(get(again.url)).rejects.toThrow();
  });
});
