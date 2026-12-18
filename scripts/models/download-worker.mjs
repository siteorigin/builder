// R2 stays private. Only the release tool writes to it. Clients can read an
// exact release manifest or a content-addressed part, never a prefix listing.
const part = /^\/v1\/blobs\/[a-f0-9]{64}$/u;
const manifest = /^\/v1\/releases\/[a-z0-9][a-z0-9-]{0,63}\.json$/u;
const fail = (status) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

function allowed(request, env) {
  const token = env.MODEL_PREVIEW_KEY;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/u.test(token)) return false;
  const value = request.headers.get('Authorization') ?? '';
  const expected = 'Bearer ' + token;
  if (value.length !== expected.length) return false;
  const bytes = new TextEncoder();
  const supplied = bytes.encode(value);
  return supplied.length === expected.length && crypto.subtle.timingSafeEqual(supplied, bytes.encode(expected));
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return fail(405);
    const { pathname, search } = new URL(request.url);
    if (search || !(part.test(pathname) || manifest.test(pathname))) return fail(404);
    if (!allowed(request, env)) return fail(403);

    const key = pathname.slice(1);
    const range = request.headers.get('Range');
    // Studio resumes from a known byte offset. No multi-range or suffix reads.
    let offset = 0;
    if (range !== null) {
      if (!/^bytes=\d{1,9}-$/u.test(range) || request.method !== 'GET') return fail(416);
      offset = Number(range.slice(6, -1));
      const meta = await env.MODELS.head(key);
      if (!meta) return fail(404);
      if (offset >= meta.size) return fail(416);
    }
    const file = request.method === 'HEAD' ? await env.MODELS.head(key) : await env.MODELS.get(key, offset ? { range: { offset } } : {});
    if (!file) return fail(404);
    const headers = new Headers({
      'Content-Type': part.test(pathname) ? 'application/octet-stream' : 'application/json',
      'Content-Length': String(file.size - offset),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Content-Type-Options': 'nosniff',
      ETag: file.httpEtag
    });
    if (range !== null) headers.set('Content-Range', 'bytes ' + offset + '-' + (file.size - 1) + '/' + file.size);
    return new Response(file.body ?? null, { status: range === null ? 200 : 206, headers });
  }
};
