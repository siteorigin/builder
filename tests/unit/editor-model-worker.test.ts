import { timingSafeEqual } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The Cloudflare worker runs as a standalone JavaScript module.
import worker from '../../scripts/models/download-worker.mjs';

const key = '1'.repeat(64);
const object = '/v1/blobs/' + 'a'.repeat(64);
const url = 'https://mirror.test';
function mirror() {
  const text = 'example';
  const meta = { size: text.length, httpEtag: '"digest"' };
  const MODELS = {
    get: vi.fn(async (_name: string, options: { range?: { offset: number } }) => ({
      ...meta,
      body: text.slice(options?.range?.offset ?? 0)
    })),
    head: vi.fn(async () => meta)
  };
  const env = { MODELS, MODEL_PREVIEW_KEY: key };
  const call = (path = object, options: { token?: string; method?: string; range?: string } = {}) => {
    const { token = key, method = 'GET', range } = options;
    const headers = new Headers();
    if (token) headers.set('Authorization', 'Bearer ' + token);
    if (range !== undefined) headers.set('Range', range);
    return worker.fetch(new Request(url + path, { headers, method }), env) as Promise<Response>;
  };
  return { call, env, MODELS };
}
describe('the read-only R2 preview', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', { subtle: { timingSafeEqual } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('requires the preview grant and exact keys, and rejects all writes before contacting storage', async () => {
    const { call, env, MODELS } = mirror();
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) expect((await call(object, { method })).status).toBe(405);
    for (const path of [
      '/v1/blobs/',
      '/v1/releases/',
      '/v1/releases/now',
      object + '?x=y',
      object + '/',
      '/v1/tmp',
      '/v1/releases/%2F.json'
    ])
      expect((await call(path)).status).toBe(404);
    for (const token of ['', key.slice(0, -1) + '2', key.slice(0, -1) + 'é']) expect((await call(object, { token })).status).toBe(403);
    env.MODEL_PREVIEW_KEY = '';
    expect((await call()).status).toBe(403);
    expect(MODELS.get).not.toHaveBeenCalled();
    expect(MODELS.head).not.toHaveBeenCalled();
  });
  it('supports full reads, metadata and only the requested range', async () => {
    const { call, MODELS } = mirror();
    const head = await call('/v1/releases/qwen35-test.json', { method: 'HEAD' });
    expect(head.headers.get('content-type')).toBe('application/json');
    expect(head.headers.get('content-length')).toBe('7');
    expect(head.body).toBeNull();
    expect(MODELS.get).not.toHaveBeenCalled();
    const all = await call();
    expect(all.status).toBe(200);
    expect(all.headers.get('cache-control')).toContain('private');
    expect(await all.text()).toBe('example');
    const rest = await call(object, { range: 'bytes=3-' });
    expect(rest.status).toBe(206);
    expect(rest.headers.get('content-range')).toBe('bytes 3-6/7');
    expect(rest.headers.get('content-length')).toBe('4');
    expect(await rest.text()).toBe('mple');
    expect(MODELS.get).toHaveBeenLastCalledWith(object.slice(1), { range: { offset: 3 } });
  });
  it('rejects truncated, overlapping and invalid ranges', async () => {
    const { call, MODELS } = mirror();
    for (const range of ['items=0-', 'bytes=7-', 'bytes=-1', 'bytes=0-8', 'bytes=1-,2-', 'bytes=12345678912345-'])
      expect((await call(object, { range })).status).toBe(416);
    expect((await call(object, { range: 'bytes=0-', method: 'HEAD' })).status).toBe(416);
    expect(MODELS.get).not.toHaveBeenCalled();
  });
});
