/**
 * The project's own API endpoints (#1481): which files are endpoints, the route and handlers each has, where a new one
 * goes, and reading, saving and making them on disk without following a link or overwriting an edit made meanwhile.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { endpointAnswers, endpointFileFor, endpointMethods, endpointRoute, endpointStarter, isEndpointFile, newEndpointProblem, newEndpointRoute, parseHeaderLines, shownBody } from '@shared/endpoints';
import { createEndpoint, deleteEndpoint, endpointHash, listEndpoints, readEndpoint, saveEndpoint } from '../../src/main/project/endpoints';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-endpoints-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const write = (dir: string, rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
/** A write fence that always writes, as the controller's does for a project this app owns. */
const open = async (w: () => Promise<void>) => (await w(), true);

describe('endpoint files', () => {
  it('are +server.js and +server.ts files under src/routes, through plain folders', () => {
    for (const f of ['src/routes/api/search/+server.ts', 'src/routes/+server.js', 'src/routes/(admin)/api/[id]/+server.js']) expect(isEndpointFile(f), f).toBe(true);
    for (const f of ['src/routes/api/search/+page.svelte', 'src/routes/api/+server.mjs', 'src/lib/+server.js', 'src/routes/../+server.js', 'src/routes/./x/+server.ts', 'src\\routes\\x\\+server.js', '/src/routes/x/+server.js', 'src/routes/x/+server.ts/']) expect(isEndpointFile(f), f).toBe(false);
  });

  it('are known by their route, groups left out as they are from the address', () => {
    expect(endpointRoute('src/routes/api/search/+server.ts')).toBe('/api/search');
    expect(endpointRoute('src/routes/(admin)/api/posts/[id]/+server.js')).toBe('/api/posts/[id]');
    expect(endpointRoute('src/routes/+server.js')).toBe('/');
  });

  it('say which handlers they export, however they export them', () => {
    const source = `export async function GET() {}\nexport const POST = async () => {};\nfunction remove() {}\nexport { remove as DELETE, helper };\nexport function fallback() {}\nexport const GETTER = 1;\nconst PUT = 1;`;
    expect(endpointMethods(source)).toEqual(['GET', 'POST', 'DELETE', 'fallback']);
    expect(endpointMethods('')).toEqual([]);
  });

  it('are made at an address under /api/, in plain lower-case parts', () => {
    expect(newEndpointRoute('search')).toBe('/api/search');
    expect(newEndpointRoute('/api/search/')).toBe('/api/search');
    expect(newEndpointRoute('/posts/latest')).toBe('/api/posts/latest');
    expect(newEndpointRoute('')).toBeNull();
    expect(newEndpointRoute('/api/Search')).toBeNull();
    expect(newEndpointRoute('/api/[id]')).toBeNull();
    expect(newEndpointRoute('/api/a b')).toBeNull();
    expect(newEndpointProblem('/contact')).toContain('/api/');
    expect(newEndpointProblem('/api/')).toContain('Name the endpoint');
    expect(newEndpointProblem('/api/..')).toContain('cannot be part');
    expect(newEndpointProblem('/api/a/b/c/d/e/f/g')).toContain('at most 6');
    expect(endpointFileFor('/api/search', 'ts')).toBe('src/routes/api/search/+server.ts');
  });

  it('start with a GET and a POST in either language', () => {
    expect(endpointMethods(endpointStarter('/api/search', 'ts'))).toEqual(['GET', 'POST']);
    expect(endpointStarter('/api/search', 'ts')).toContain("import type { RequestHandler } from './$types';");
    expect(endpointStarter('/api/search', 'js')).not.toContain('RequestHandler');
  });

  it('take a form’s answers as well as JSON, so a contact or signup form can send to a new one (#1879)', async () => {
    const source = endpointStarter('/api/contact', 'js');
    const at = "import { json } from '@sveltejs/kit';";
    expect(source).toContain(at);
    // SvelteKit's json(), as the starter uses it.
    const json = 'const json = (data, init) => new Response(JSON.stringify(data), { status: init?.status ?? 200, headers: { "content-type": "application/json" } });';
    const { POST } = (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source.replace(at, json))}`)) as { POST: (e: { request: Request }) => Promise<Response> };
    const sent = async (request: Request) => {
      const r = await POST({ request });
      return [r.status, await r.json()];
    };
    const answers = new FormData();
    answers.set('name', 'Ada');
    answers.set('email', 'ada@example.com');
    expect(await sent(new Request('http://site.test/api/contact', { method: 'POST', body: answers }))).toEqual([201, { received: { name: 'Ada', email: 'ada@example.com' } }]);
    expect(await sent(new Request('http://site.test/api/contact', { method: 'POST', body: new URLSearchParams({ name: 'Ada' }) }))).toEqual([201, { received: { name: 'Ada' } }]);
    // Every ticked answer of a group of checkboxes, and a file by its name, size and type (issue #1914).
    const brief = new FormData();
    brief.append('rooms', 'Kitchen');
    brief.append('rooms', 'Garden, terrace');
    brief.set('plan', new File(['%PDF-'], 'plan.pdf', { type: 'application/pdf' }));
    // A field may be named anything, an object's own names among them.
    brief.set('__proto__', 'kept');
    expect(await sent(new Request('http://site.test/api/contact', { method: 'POST', body: brief }))).toEqual([201, { received: JSON.parse('{"rooms":["Kitchen","Garden, terrace"],"plan":{"name":"plan.pdf","size":5,"type":"application/pdf"},"__proto__":"kept"}') }]);
    // A file chooser nobody used is no answer, a chosen empty file is one (#2159). Built by hand, as a browser sends
    // them: Node's own FormData drops an empty file name, so the part would come back as text.
    const boundary = 'so-2159';
    const part = (head: string, body = '') => [`--${boundary}`, head, ...(head.includes('filename') ? ['Content-Type: application/octet-stream'] : []), '', body];
    const browser = [...part('Content-Disposition: form-data; name="name"', 'Ada'), ...part('Content-Disposition: form-data; name="plan"; filename=""'), ...part('Content-Disposition: form-data; name="extra"; filename="blank.txt"'), `--${boundary}--`, ''].join('\r\n');
    expect(await sent(new Request('http://site.test/api/contact', { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body: browser }))).toEqual([
      201,
      { received: { name: 'Ada', extra: { name: 'blank.txt', size: 0, type: 'application/octet-stream' } } }
    ]);
    expect(await sent(new Request('http://site.test/api/contact', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' }))).toEqual([201, { received: { a: 1 } }]);
    expect((await sent(new Request('http://site.test/api/contact', { method: 'POST', body: 'not json' })))[0]).toBe(400);
  });
});

describe('which addresses an endpoint answers', () => {
  it('matches a route as SvelteKit does, parameters, rest and optional parts included', () => {
    expect(endpointAnswers('/staff', '/staff/')).toBe(true);
    expect(endpointAnswers('/staff', '/staff/team/')).toBe(false);
    expect(endpointAnswers('/[slug]', '/staff/')).toBe(true);
    expect(endpointAnswers('/[slug]', '/a/b/')).toBe(false);
    expect(endpointAnswers('/blog/[id=integer]', '/blog/hello/')).toBe(true);
    expect(endpointAnswers('/[...rest]', '/any/where/at/all/')).toBe(true);
    expect(endpointAnswers('/docs/[...rest]', '/docs/')).toBe(true);
    expect(endpointAnswers('/[[lang]]/about', '/about/')).toBe(true);
    expect(endpointAnswers('/[[lang]]/about', '/fr/about/')).toBe(true);
    expect(endpointAnswers('/[[lang]]/about', '/fr/de/about/')).toBe(false);
    expect(endpointAnswers('/report-[year]', '/report-2026/')).toBe(true);
    expect(endpointAnswers('/report-[year]', '/summary-2026/')).toBe(false);
    expect(endpointAnswers('/api/search', '/staff/')).toBe(false);
    expect(endpointAnswers('/', '/')).toBe(true);
    // An escaped character is that character, not any text.
    expect(endpointAnswers('/offer[x+2d]details', '/offer-details/')).toBe(true);
    expect(endpointAnswers('/offer[x+2d]details', '/offer-special-details/')).toBe(false);
  });
});

describe('the tester’s request and answer', () => {
  it('reads headers typed one per line, leaving out lines that are not one', () => {
    expect(parseHeaderLines('content-type: application/json\n\nAuthorization:  Bearer a:b \nnot a header\n: empty name')).toEqual([
      ['content-type', 'application/json'],
      ['Authorization', 'Bearer a:b']
    ]);
  });

  it('lays out a JSON answer, and shows anything else as it came', () => {
    expect(shownBody('{"a":[1,2]}', [['content-type', 'application/json; charset=utf-8']])).toEqual({ text: '{\n  "a": [\n    1,\n    2\n  ]\n}', json: true });
    expect(shownBody('[1]', [])).toEqual({ text: '[\n  1\n]', json: true });
    expect(shownBody('{not json', [['content-type', 'application/json']])).toEqual({ text: '{not json', json: false });
    expect(shownBody('<p>hi</p>', [['content-type', 'text/html']])).toEqual({ text: '<p>hi</p>', json: false });
  });
});

describe('endpoints on disk', () => {
  it('lists the developer’s endpoints by route, never one the generator lists as its own, nor one in a hidden folder or through a link', async () => {
    const dir = temp();
    write(dir, 'src/routes/api/search/+server.ts', 'export const GET = () => new Response("x");');
    write(dir, 'src/routes/(shop)/api/cart/[id]/+server.js', 'export function GET() {}\nexport function POST() {}');
    write(dir, 'src/routes/about/+page.svelte', '<h1>About</h1>');
    write(dir, 'src/routes/.hidden/+server.js', 'export function GET() {}');
    write(dir, 'src/routes/generated/+server.js', 'export function GET() {}');
    write(dir, 'siteorigin/generated-manifest.json', JSON.stringify({ files: { 'src/routes/generated/+server.js': 'abc' } }));
    const elsewhere = temp();
    write(elsewhere, 'api/+server.js', 'export function GET() {}');
    symlinkSync(elsewhere, join(dir, 'src/routes/linked'));
    expect(await listEndpoints(dir)).toEqual([
      { file: 'src/routes/(shop)/api/cart/[id]/+server.js', route: '/api/cart/[id]', language: 'js', methods: ['GET', 'POST'] },
      { file: 'src/routes/api/search/+server.ts', route: '/api/search', language: 'ts', methods: ['GET'] }
    ]);
    expect(await listEndpoints(temp())).toEqual([]);
    // Routes that are a link to somewhere else are not the project's.
    const linked = temp();
    mkdirSync(join(linked, 'src'));
    symlinkSync(join(elsewhere), join(linked, 'src/routes'));
    expect(await listEndpoints(linked)).toEqual([]);
  });

  it('reads and saves an endpoint while it holds what was read, and calls a change made meanwhile a conflict', async () => {
    const dir = temp();
    const file = 'src/routes/api/search/+server.ts';
    write(dir, file, 'export const GET = () => new Response("one");\n');
    const read = await readEndpoint(dir, file);
    if (!read.ok) throw new Error(read.message);
    expect(read.hash).toBe(endpointHash(read.text));
    const saved = await saveEndpoint(dir, file, 'export const GET = () => new Response("two");\nexport const POST = () => new Response("ok");\n', read.hash, open);
    expect(saved).toMatchObject({ ok: true, endpoint: { file, route: '/api/search', methods: ['GET', 'POST'] } });
    expect(readFileSync(join(dir, file), 'utf8')).toContain('"two"');
    // Saved again on the hash it was first read with: someone else's change since (here, the save above) is kept.
    const stale = await saveEndpoint(dir, file, 'export const GET = () => new Response("three");\n', read.hash, open);
    expect(stale).toMatchObject({ ok: false, conflict: true });
    expect(readFileSync(join(dir, file), 'utf8')).toContain('"two"');
    rmSync(join(dir, file));
    expect(await saveEndpoint(dir, file, 'x', read.hash, open)).toMatchObject({ ok: false, conflict: true, message: expect.stringContaining('removed') });
  });

  it('writes nothing when the project is no longer this app’s to write', async () => {
    const dir = temp();
    const file = 'src/routes/api/a/+server.js';
    write(dir, file, 'one');
    const shut = async () => false;
    expect(await saveEndpoint(dir, file, 'two', endpointHash('one'), shut)).toMatchObject({ ok: false });
    expect(readFileSync(join(dir, file), 'utf8')).toBe('one');
    expect(await createEndpoint(dir, '/api/b', 'js', shut)).toMatchObject({ ok: false });
  });

  it('refuses what is not an endpoint of the developer’s, and anything reached through a link', async () => {
    const dir = temp();
    write(dir, 'src/routes/+page.svelte', '<h1>Home</h1>');
    expect(await readEndpoint(dir, 'src/routes/+page.svelte')).toMatchObject({ ok: false });
    expect(await readEndpoint(dir, '../outside/+server.js')).toMatchObject({ ok: false });
    write(dir, 'siteorigin/generated-manifest.json', JSON.stringify({ files: { 'src/routes/g/+server.js': 'x' } }));
    write(dir, 'src/routes/g/+server.js', 'x');
    expect(await readEndpoint(dir, 'src/routes/g/+server.js')).toMatchObject({ ok: false, message: expect.stringContaining('SiteOrigin Builder’s own') });
    const elsewhere = temp();
    write(elsewhere, '+server.js', 'secret');
    mkdirSync(join(dir, 'src/routes/api'), { recursive: true });
    symlinkSync(join(elsewhere, '+server.js'), join(dir, 'src/routes/api/+server.js'));
    expect(await readEndpoint(dir, 'src/routes/api/+server.js')).toMatchObject({ ok: false, message: expect.stringContaining('link') });
    expect(await saveEndpoint(dir, 'src/routes/api/+server.js', 'changed', endpointHash('secret'), open)).toMatchObject({ ok: false });
    expect(readFileSync(join(elsewhere, '+server.js'), 'utf8')).toBe('secret');
    symlinkSync(elsewhere, join(dir, 'src/routes/api/linked'));
    expect(await createEndpoint(dir, '/api/linked/x', 'js', open)).toMatchObject({ ok: false });
  });

  it('makes a new endpoint with a starter, and never one where the route already has one in either language', async () => {
    const dir = temp();
    const made = await createEndpoint(dir, '/api/search', 'ts', open);
    expect(made).toMatchObject({ ok: true, endpoint: { file: 'src/routes/api/search/+server.ts', route: '/api/search', language: 'ts', methods: ['GET', 'POST'] } });
    if (!made.ok) return;
    expect(readFileSync(join(dir, 'src/routes/api/search/+server.ts'), 'utf8')).toBe(made.text);
    expect(made.hash).toBe(endpointHash(made.text!));
    expect(await createEndpoint(dir, '/api/search', 'js', open)).toMatchObject({ ok: false, message: expect.stringContaining('already has an endpoint') });
    expect(await createEndpoint(dir, '/api/search', 'ts', open)).toMatchObject({ ok: false });
    expect(await createEndpoint(dir, '/contact', 'ts', open)).toMatchObject({ ok: false, message: expect.stringContaining('/api/') });
    // A route an endpoint in a group already answers is the same route to SvelteKit.
    write(dir, 'src/routes/(shop)/api/cart/+server.ts', 'export const GET = () => new Response("");');
    expect(await createEndpoint(dir, '/api/cart', 'js', open)).toMatchObject({ ok: false, message: expect.stringContaining('(shop)') });
  });

  it('deletes an endpoint while it holds what was read, with the folders it leaves empty below src/routes/api (#2141)', async () => {
    const dir = temp();
    const file = 'src/routes/api/posts/latest/+server.ts';
    write(dir, file, 'one');
    write(dir, 'src/routes/api/search/+server.js', 'two');
    // Changed since it was opened: kept, and said as a conflict.
    expect(await deleteEndpoint(dir, file, endpointHash('other'), open)).toMatchObject({ ok: false, conflict: true });
    expect(existsSync(join(dir, file))).toBe(true);
    // Not this app's to write now: nothing goes.
    expect(await deleteEndpoint(dir, file, endpointHash('one'), async () => false)).toMatchObject({ ok: false });
    expect(existsSync(join(dir, file))).toBe(true);
    expect(await deleteEndpoint(dir, file, endpointHash('one'), open)).toEqual({ ok: true, removed: ['src/routes/api/posts/latest', 'src/routes/api/posts'] });
    // api still holds another endpoint, so it stays.
    expect(existsSync(join(dir, 'src/routes/api/posts'))).toBe(false);
    expect(existsSync(join(dir, 'src/routes/api/search/+server.js'))).toBe(true);
    expect(await deleteEndpoint(dir, file, endpointHash('one'), open)).toMatchObject({ ok: false, conflict: true, message: expect.stringContaining('removed') });
    // The last endpoint takes its now-empty folder with it, never src/routes/api.
    expect(await deleteEndpoint(dir, 'src/routes/api/search/+server.js', endpointHash('two'), open)).toEqual({ ok: true, removed: ['src/routes/api/search'] });
    expect(existsSync(join(dir, 'src/routes/api'))).toBe(true);
    // One outside src/routes/api (in a group of its own) leaves its folders as they are.
    write(dir, 'src/routes/(shop)/api/cart/+server.ts', 'cart');
    expect(await deleteEndpoint(dir, 'src/routes/(shop)/api/cart/+server.ts', endpointHash('cart'), open)).toEqual({ ok: true, removed: [] });
    expect(existsSync(join(dir, 'src/routes/(shop)/api/cart'))).toBe(true);
    // A folder whose name only starts with api is not below it.
    write(dir, 'src/routes/apiary/+server.js', 'bees');
    expect(await deleteEndpoint(dir, 'src/routes/apiary/+server.js', endpointHash('bees'), open)).toEqual({ ok: true, removed: [] });
    expect(existsSync(join(dir, 'src/routes/apiary'))).toBe(true);
  });

  it('keeps a folder that holds anything else, and deletes nothing that is not the developer’s endpoint or is reached through a link', async () => {
    const dir = temp();
    write(dir, 'src/routes/api/feed/+server.js', 'feed');
    write(dir, 'src/routes/api/feed/helpers.js', 'export {}');
    expect(await deleteEndpoint(dir, 'src/routes/api/feed/+server.js', endpointHash('feed'), open)).toEqual({ ok: true, removed: [] });
    expect(existsSync(join(dir, 'src/routes/api/feed/helpers.js'))).toBe(true);
    write(dir, 'src/routes/+page.svelte', '<h1>Home</h1>');
    expect(await deleteEndpoint(dir, 'src/routes/+page.svelte', endpointHash('<h1>Home</h1>'), open)).toMatchObject({ ok: false });
    write(dir, 'siteorigin/generated-manifest.json', JSON.stringify({ files: { 'src/routes/g/+server.js': 'x' } }));
    write(dir, 'src/routes/g/+server.js', 'x');
    expect(await deleteEndpoint(dir, 'src/routes/g/+server.js', endpointHash('x'), open)).toMatchObject({ ok: false });
    expect(existsSync(join(dir, 'src/routes/g/+server.js'))).toBe(true);
    const elsewhere = temp();
    write(elsewhere, 'x/+server.js', 'secret');
    symlinkSync(join(elsewhere, 'x'), join(dir, 'src/routes/api/linked'));
    expect(await deleteEndpoint(dir, 'src/routes/api/linked/+server.js', endpointHash('secret'), open)).toMatchObject({ ok: false, message: expect.stringContaining('link') });
    expect(existsSync(join(elsewhere, 'x/+server.js'))).toBe(true);
  });

  it.skipIf(process.platform !== 'darwin')('knows a generated file by any spelling of its path on a disk that ignores case', async () => {
    const dir = temp();
    write(dir, 'src/routes/Gen/+server.js', 'x');
    write(dir, 'siteorigin/generated-manifest.json', JSON.stringify({ files: { 'src/routes/gen/+server.js': 'x' } }));
    expect(await listEndpoints(dir)).toEqual([]);
    expect(await readEndpoint(dir, 'src/routes/Gen/+server.js')).toMatchObject({ ok: false });
  });
});
