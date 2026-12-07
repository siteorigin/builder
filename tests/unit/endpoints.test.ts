/**
 * The project's own API endpoints (#1481): which files are endpoints, the route and handlers each has, where a new one
 * goes, and reading, saving and making them on disk without following a link or overwriting an edit made meanwhile.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  conflictingRoute,
  endpointAnswers,
  endpointProbe,
  exampleAddress,
  endpointFileFor,
  endpointMethods,
  endpointRoute,
  endpointRouteKeys,
  endpointStarter,
  isEndpointFile,
  newEndpointParams,
  newEndpointProblem,
  newEndpointRoute,
  parseHeaderLines,
  shownBody
} from '@shared/endpoints';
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
    for (const f of ['src/routes/api/search/+server.ts', 'src/routes/+server.js', 'src/routes/(admin)/api/[id]/+server.js'])
      expect(isEndpointFile(f), f).toBe(true);
    for (const f of [
      'src/routes/api/search/+page.svelte',
      'src/routes/api/+server.mjs',
      'src/lib/+server.js',
      'src/routes/../+server.js',
      'src/routes/./x/+server.ts',
      'src\\routes\\x\\+server.js',
      '/src/routes/x/+server.js',
      'src/routes/x/+server.ts/'
    ])
      expect(isEndpointFile(f), f).toBe(false);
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
    expect(newEndpointRoute('/api/a b')).toBeNull();
    expect(newEndpointProblem('/contact')).toContain('/api/');
    expect(newEndpointProblem('/api/')).toContain('Name the endpoint');
    expect(newEndpointProblem('/api/..')).toContain('cannot be part');
    expect(newEndpointProblem('/api/a/b/c/d/e/f/g')).toContain('at most 6');
    expect(endpointFileFor('/api/search', 'ts')).toBe('src/routes/api/search/+server.ts');
  });

  it('can have SvelteKit parameters, each a whole part of the address (#3040)', () => {
    expect(newEndpointRoute('/api/appointments/[id]')).toBe('/api/appointments/[id]');
    expect(newEndpointRoute('appointments/[id]/')).toBe('/api/appointments/[id]');
    expect(newEndpointRoute('/api/files/[...path]')).toBe('/api/files/[...path]');
    expect(newEndpointRoute('/api/items/[[lang]]')).toBe('/api/items/[[lang]]');
    expect(newEndpointRoute('/api/[[lang]]/items/[itemId]/[...rest]')).toBe('/api/[[lang]]/items/[itemId]/[...rest]');
    expect(newEndpointRoute('/api/posts/[id=integer]')).toBe('/api/posts/[id=integer]');
    expect(newEndpointParams('/api/[[lang]]/items/[id=integer]/[...rest]')).toEqual([
      { name: 'lang', kind: 'optional' },
      { name: 'id', kind: 'required', matcher: 'integer' },
      { name: 'rest', kind: 'rest' }
    ]);
    expect(endpointFileFor('/api/appointments/[id]', 'ts')).toBe('src/routes/api/appointments/[id]/+server.ts');
    // Names as SvelteKit reads them: letters, digits, underscores and hyphens.
    for (const ok of ['/api/[1d]', '/api/[my-id]', '/api/[id=int-eger]', '/api/[_]']) expect(newEndpointProblem(ok), ok).toBeNull();
    // Brackets that are not one parameter making up the whole part.
    for (const bad of [
      '/api/[]',
      '/api/[id',
      '/api/id]',
      '/api/[[id]',
      '/api/[id]]',
      '/api/post-[id]',
      '/api/[a][b]',
      '/api/[id=]',
      '/api/[=integer]',
      '/api/[...]',
      '/api/[..]',
      '/api/[.]',
      '/api/[../x]',
      '/api/[a b]',
      '/api/[id=a=b]'
    ])
      expect(newEndpointProblem(bad), bad).toContain('a parameter is a whole part in brackets');
    expect(newEndpointProblem('/api/[[...path]]')).toContain('write it in single brackets, as [...path]');
    expect(newEndpointProblem('/api/[...path]/[[lang]]')).toContain('cannot follow a rest parameter');
    // One rest parameter at most: SvelteKit warns that more are slow enough to match to tie up the server.
    expect(newEndpointProblem('/api/[...a]/x/[...b]')).toContain('can have one rest parameter');
    expect(newEndpointProblem('/api/[...a]/x/[id]')).toBeNull();
    expect(newEndpointProblem('/api/[id]/comments/[id]')).toContain('already has a parameter named id');
    // Two optional parameters SvelteKit cannot tell apart when one is left out: it refuses the route as conflicting with itself.
    expect(newEndpointProblem('/api/[[a=integer]]/[[b=integer]]/tail')).toContain('conflicts with itself');
    expect(newEndpointProblem('/api/[[a]]/[[b]]/tail')).toBeNull();
    expect(newEndpointProblem('/api/[[a=integer]]/[[b=slug]]/tail')).toBeNull();
    // Still refused: a part that walks out of the folder, and an address outside /api/.
    for (const bad of ['/api/x/..', '/api/./x', '/api/[id]/..']) expect(newEndpointProblem(bad), bad).toContain('cannot be part');
    expect(newEndpointProblem('/posts/[id]')).toContain('/api/');
    expect(newEndpointRoute('/api/[...path]/[[lang]]')).toBeNull();
    // No longer than the path of a file the editor opens.
    const name = (c: string) => `[${c.repeat(40)}=${c.repeat(40)}]`;
    expect(newEndpointProblem(`/api/${['a', 'b', 'c', 'd', 'e'].map(name).join('/')}`)).toContain('characters long');
    expect(newEndpointProblem(`/api/${['a', 'b', 'c'].map(name).join('/')}`)).toBeNull();
  });

  it('conflict where SvelteKit cannot tell two routes apart (#3040)', () => {
    expect(endpointRouteKeys('/api/posts/[id]')).toEqual(['api/posts/<*>']);
    expect(endpointRouteKeys('/api/posts/[id=integer]')).toEqual(['api/posts/<=integer>']);
    expect(endpointRouteKeys('/api/[[lang]]/posts')).toEqual(['api/posts', 'api/<*>/posts']);
    expect(endpointRouteKeys('/api/items/[[lang]]')).toEqual(['api/items/<?*>']);
    expect(endpointRouteKeys('/(shop)/api/cart/[id]')).toEqual(['api/cart/<*>']);
    const listed = (...routes: string[]) => routes.map((route) => ({ file: `src/routes${route}/+server.ts` }));
    const found = (route: string, leaves: Array<{ file: string; page?: boolean }>) => conflictingRoute(route, leaves)?.file;
    // A parameter by another name, or a group, is the same route.
    expect(found('/api/posts/[id]', listed('/api/search', '/api/posts/[slug]'))).toBe('src/routes/api/posts/[slug]/+server.ts');
    expect(found('/api/posts/[id]', listed('/api/posts/[id]'))).toBe('src/routes/api/posts/[id]/+server.ts');
    expect(found('/api/posts/[id]', listed('/(shop)/api/posts/[slug]'))).toBe('src/routes/(shop)/api/posts/[slug]/+server.ts');
    // An optional part left out, or taken, meets the route without it, or with a parameter there.
    expect(found('/api/[[lang]]/posts', listed('/api/posts'))).toBe('src/routes/api/posts/+server.ts');
    expect(found('/api/[[lang]]/posts', listed('/api/[country]/posts'))).toBe('src/routes/api/[country]/posts/+server.ts');
    // Routes SvelteKit tells apart: a fixed part beside a parameter, another matcher, another kind of parameter.
    expect(
      found(
        '/api/posts/[id]',
        listed('/api/posts/latest', '/api/posts/[id=integer]', '/api/posts/[...rest]', '/api/posts', '/api/posts/[id]/comments')
      )
    ).toBeUndefined();
    expect(found('/api/items/[[lang]]', listed('/api/items', '/api/items/[id]'))).toBeUndefined();
    // A page is a route too: one SvelteKit takes to the same address conflicts, and one in the very folder is refused as well.
    expect(found('/api/posts/[id]', [{ file: 'src/routes/api/posts/[slug]/+page.svelte', page: true }])).toBe(
      'src/routes/api/posts/[slug]/+page.svelte'
    );
    expect(found('/api/posts/[id]', [{ file: 'src/routes/api/posts/[id]/+page.svelte', page: true }])).toBe(
      'src/routes/api/posts/[id]/+page.svelte'
    );
    expect(found('/api/posts/[id]', [{ file: 'src/routes/api/posts/[id]/comments/+page.svelte', page: true }])).toBeUndefined();
    expect(found('/api/posts/[id]', [{ file: 'src/routes/(site)/api/posts/[id]/+page.svelte', page: true }])).toBe(
      'src/routes/(site)/api/posts/[id]/+page.svelte'
    );
  });

  it('are waited for at their route as written, unless something else could answer there (#3040)', () => {
    const at = (...routes: string[]) =>
      routes.map((route) => ({ file: `src/routes${route}/+server.ts`, route, language: 'ts' as const, methods: ['GET'] }));
    expect(endpointProbe('/api/appointments/[id]', at('/api/search', '/api/appointments/today'))).toBe('/api/appointments/[id]');
    expect(endpointProbe('/api/files/[...path]', [])).toBe('/api/files/[...path]');
    // A matcher would refuse the route as written; a route the site has already could answer it.
    expect(endpointProbe('/api/posts/[id=integer]', [])).toBeUndefined();
    expect(endpointProbe('/api/items/[[lang]]', at('/api/items/[id]'))).toBeUndefined();
    expect(endpointProbe('/api/items/[id]', at('/api/[...rest]'))).toBeUndefined();
    expect(endpointProbe('/api/items/[id]', null)).toBeUndefined();
  });

  it('start with a GET and a POST in either language', () => {
    expect(endpointMethods(endpointStarter('/api/search', 'ts'))).toEqual(['GET', 'POST']);
    expect(endpointStarter('/api/search', 'js')).toContain('({ url }) =>');
    // One with parameters answers with them, so a test request shows the values it was sent (#3040).
    expect(endpointStarter('/api/appointments/[id]', 'ts')).toContain('/** GET /api/appointments/42?name=Ana */');
    expect(endpointStarter('/api/appointments/[id]', 'ts')).toContain('({ url, params }) => {\n\treturn json({ params, hello:');
    expect(exampleAddress('/api/[[lang]]/files/[...path]/[slug]')).toBe('/api/en/files/a/b/example');
    expect(endpointStarter('/api/search', 'ts')).toContain("import type { RequestHandler } from './$types';");
    expect(endpointStarter('/api/search', 'js')).not.toContain('RequestHandler');
  });

  it('take a form’s answers as well as JSON, so a contact or signup form can send to a new one (#1879)', async () => {
    const source = endpointStarter('/api/contact', 'js');
    const at = "import { json } from '@sveltejs/kit';";
    expect(source).toContain(at);
    // SvelteKit's json(), as the starter uses it.
    const json =
      'const json = (data, init) => new Response(JSON.stringify(data), { status: init?.status ?? 200, headers: { "content-type": "application/json" } });';
    const { POST } = (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source.replace(at, json))}`)) as {
      POST: (e: { request: Request }) => Promise<Response>;
    };
    const sent = async (request: Request) => {
      const r = await POST({ request });
      return [r.status, await r.json()];
    };
    const answers = new FormData();
    answers.set('name', 'Ada');
    answers.set('email', 'ada@example.com');
    expect(await sent(new Request('http://site.test/api/contact', { method: 'POST', body: answers }))).toEqual([
      201,
      { received: { name: 'Ada', email: 'ada@example.com' } }
    ]);
    expect(await sent(new Request('http://site.test/api/contact', { method: 'POST', body: new URLSearchParams({ name: 'Ada' }) }))).toEqual(
      [201, { received: { name: 'Ada' } }]
    );
    // Every ticked answer of a group of checkboxes, and a file by its name, size and type (issue #1914).
    const brief = new FormData();
    brief.append('rooms', 'Kitchen');
    brief.append('rooms', 'Garden, terrace');
    brief.set('plan', new File(['%PDF-'], 'plan.pdf', { type: 'application/pdf' }));
    // A field may be named anything, an object's own names among them.
    brief.set('__proto__', 'kept');
    expect(await sent(new Request('http://site.test/api/contact', { method: 'POST', body: brief }))).toEqual([
      201,
      {
        received: JSON.parse(
          '{"rooms":["Kitchen","Garden, terrace"],"plan":{"name":"plan.pdf","size":5,"type":"application/pdf"},"__proto__":"kept"}'
        )
      }
    ]);
    // A file chooser nobody used is no answer, a chosen empty file is one (#2159). Built by hand, as a browser sends
    // them: Node's own FormData drops an empty file name, so the part would come back as text.
    const boundary = 'so-2159';
    const part = (head: string, body = '') => [
      `--${boundary}`,
      head,
      ...(head.includes('filename') ? ['Content-Type: application/octet-stream'] : []),
      '',
      body
    ];
    const browser = [
      ...part('Content-Disposition: form-data; name="name"', 'Ada'),
      ...part('Content-Disposition: form-data; name="plan"; filename=""'),
      ...part('Content-Disposition: form-data; name="extra"; filename="blank.txt"'),
      `--${boundary}--`,
      ''
    ].join('\r\n');
    expect(
      await sent(
        new Request('http://site.test/api/contact', {
          method: 'POST',
          headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
          body: browser
        })
      )
    ).toEqual([201, { received: { name: 'Ada', extra: { name: 'blank.txt', size: 0, type: 'application/octet-stream' } } }]);
    expect(
      await sent(
        new Request('http://site.test/api/contact', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' })
      )
    ).toEqual([201, { received: { a: 1 } }]);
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
    expect(shownBody('{"a":[1,2]}', [['content-type', 'application/json; charset=utf-8']])).toEqual({
      text: '{\n  "a": [\n    1,\n    2\n  ]\n}',
      json: true
    });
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
    const saved = await saveEndpoint(
      dir,
      file,
      'export const GET = () => new Response("two");\nexport const POST = () => new Response("ok");\n',
      read.hash,
      open
    );
    expect(saved).toMatchObject({ ok: true, endpoint: { file, route: '/api/search', methods: ['GET', 'POST'] } });
    expect(readFileSync(join(dir, file), 'utf8')).toContain('"two"');
    // Saved again on the hash it was first read with: someone else's change since (here, the save above) is kept.
    const stale = await saveEndpoint(dir, file, 'export const GET = () => new Response("three");\n', read.hash, open);
    expect(stale).toMatchObject({ ok: false, conflict: true });
    expect(readFileSync(join(dir, file), 'utf8')).toContain('"two"');
    rmSync(join(dir, file));
    expect(await saveEndpoint(dir, file, 'x', read.hash, open)).toMatchObject({
      ok: false,
      conflict: true,
      message: expect.stringContaining('removed')
    });
  });

  it.skipIf(process.platform === 'win32')('calls a file changed while its save waited to be tried again a conflict (#4571)', async () => {
    const dir = temp();
    const file = 'src/routes/api/search/+server.ts';
    write(dir, file, 'export const GET = () => new Response("one");\n');
    const read = await readEndpoint(dir, file);
    if (!read.ok) throw new Error(read.message);
    const rename = fsp.rename.bind(fsp);
    let held = 0;
    const spy = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('+server.ts') && held++ === 0) {
        // Changed by another program while the file is held, in a way its text does not show.
        chmodSync(join(dir, file), 0o600);
        throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' });
      }
      return rename(from, to);
    });
    try {
      const saved = await saveEndpoint(dir, file, 'export const GET = () => new Response("two");\n', read.hash, open);
      expect(saved).toMatchObject({ ok: false, conflict: true });
    } finally {
      spy.mockRestore();
    }
    expect(held).toBe(1);
    expect(readFileSync(join(dir, file), 'utf8')).toContain('"one"');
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
    expect(await readEndpoint(dir, 'src/routes/g/+server.js')).toMatchObject({
      ok: false,
      message: expect.stringContaining('SiteOrigin Builder’s own')
    });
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
    expect(made).toMatchObject({
      ok: true,
      endpoint: { file: 'src/routes/api/search/+server.ts', route: '/api/search', language: 'ts', methods: ['GET', 'POST'] }
    });
    if (!made.ok) return;
    expect(readFileSync(join(dir, 'src/routes/api/search/+server.ts'), 'utf8')).toBe(made.text);
    expect(made.hash).toBe(endpointHash(made.text!));
    expect(await createEndpoint(dir, '/api/search', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('already has an endpoint')
    });
    expect(await createEndpoint(dir, '/api/search', 'ts', open)).toMatchObject({ ok: false });
    expect(await createEndpoint(dir, '/contact', 'ts', open)).toMatchObject({ ok: false, message: expect.stringContaining('/api/') });
    // A route an endpoint in a group already answers is the same route to SvelteKit.
    write(dir, 'src/routes/(shop)/api/cart/+server.ts', 'export const GET = () => new Response("");');
    expect(await createEndpoint(dir, '/api/cart', 'js', open)).toMatchObject({ ok: false, message: expect.stringContaining('(shop)') });
  });

  it('makes an endpoint at an address with parameters, never one SvelteKit could not tell from one the site has (#3040)', async () => {
    const dir = temp();
    for (const [route, file] of [
      ['/api/appointments/[id]', 'src/routes/api/appointments/[id]/+server.ts'],
      ['/api/files/[...path]', 'src/routes/api/files/[...path]/+server.ts'],
      ['/api/items/[[lang]]', 'src/routes/api/items/[[lang]]/+server.ts']
    ]) {
      const made = await createEndpoint(dir, route, 'ts', open);
      expect(made, route).toMatchObject({ ok: true, endpoint: { file, route, language: 'ts', methods: ['GET', 'POST'] } });
      expect(existsSync(join(dir, file)), file).toBe(true);
    }
    expect((await listEndpoints(dir)).map((e) => e.route)).toEqual([
      '/api/appointments/[id]',
      '/api/files/[...path]',
      '/api/items/[[lang]]'
    ]);
    // The same route by another parameter name, or in another language.
    expect(await createEndpoint(dir, '/api/appointments/[appointment]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('would conflict with /api/appointments/[id]')
    });
    expect(await createEndpoint(dir, '/api/appointments/[id]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('already has an endpoint')
    });
    // An optional part before the end answers both with and without it: /api/[[lang]]/news is also /api/news.
    expect(await createEndpoint(dir, '/api/[[lang]]/news', 'ts', open)).toMatchObject({ ok: true });
    expect(await createEndpoint(dir, '/api/news', 'ts', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('would conflict with /api/[[lang]]/news')
    });
    expect(existsSync(join(dir, 'src/routes/api/appointments/[appointment]'))).toBe(false);
    expect(existsSync(join(dir, 'src/routes/api/news'))).toBe(false);
    // One at the end does not: SvelteKit takes /api/items itself before /api/items/[[lang]].
    expect(await createEndpoint(dir, '/api/items', 'ts', open)).toMatchObject({ ok: true });
    // Invalid brackets and a part that walks out of the folder make nothing.
    expect(await createEndpoint(dir, '/api/[id', 'ts', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('a parameter is a whole part')
    });
    expect(await createEndpoint(dir, '/api/[id]/..', 'ts', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('cannot be part')
    });
    expect(existsSync(join(dir, 'src/routes/api/[id'))).toBe(false);
    // A fixed part beside a parameter is another route to SvelteKit.
    expect(await createEndpoint(dir, '/api/appointments/today', 'ts', open)).toMatchObject({ ok: true });
    // A matcher only once the site's params module appears to define it (SvelteKit refuses the site otherwise).
    expect(await createEndpoint(dir, '/api/posts/[id=integer]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('no params module')
    });
    // A plain function is no matcher SvelteKit can call: defineParams makes one.
    write(dir, 'src/params/index.js', "export const params = { 'integer': (p) => /^\\d+$/.test(p) };\n");
    expect(await createEndpoint(dir, '/api/posts/[id=integer]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('is not one SvelteKit can run: define it with defineParams')
    });
    write(
      dir,
      'src/params/index.js',
      "import { defineParams } from '@sveltejs/kit/params';\nexport const params = defineParams({ 'integer': (p) => (/^\\d+$/.test(p) ? Number(p) : undefined), word: (p) => p });\n"
    );
    expect(await createEndpoint(dir, '/api/posts/[id=integer]/[[v=version]]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('version, which src/params/index.js does not define')
    });
    expect(await createEndpoint(dir, '/api/posts/[id=integer]', 'js', open)).toMatchObject({
      ok: true,
      endpoint: { file: 'src/routes/api/posts/[id=integer]/+server.js' }
    });
    // Only src/params is looked in: a params module a Vite config puts elsewhere is not followed.
    write(dir, 'vite.config.js', "export default { plugins: [sveltekit({ files: { params: 'src/lib/matchers' } })] };\n");
    expect(await createEndpoint(dir, '/api/tags/[v=version]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('does not define')
    });
    // Another matcher is another route; the same one by another name is not.
    expect(await createEndpoint(dir, '/api/posts/[slug=word]', 'js', open)).toMatchObject({ ok: true });
    expect(await createEndpoint(dir, '/api/posts/[n=integer]', 'ts', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('would conflict with /api/posts/[id=integer]')
    });
    expect(existsSync(join(dir, 'src/routes/api/posts/[n=integer]'))).toBe(false);
    // A page written in the Code workspace is a route SvelteKit tells apart from no endpoint at the same address.
    write(dir, 'src/routes/api/notes/[slug]/+page.svelte', '<h1>Note</h1>');
    expect(await createEndpoint(dir, '/api/notes/[id]', 'ts', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('would conflict with the page at /api/notes/[slug]')
    });
    // One in the very folder too: SvelteKit refuses the pair when either is prerendered, which is the author's to set up.
    expect(await createEndpoint(dir, '/api/notes/[slug]', 'ts', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('already has a page: src/routes/api/notes/[slug]/+page.svelte')
    });
    // A test of a page is no page.
    write(dir, 'src/routes/api/tests/[slug]/+page@notes.test.svelte', '');
    expect(await createEndpoint(dir, '/api/tests/[id]', 'ts', open)).toMatchObject({ ok: true });
    // So is one whose name points at a layout in a group with a dot in its name.
    write(dir, 'src/routes/(outer.group)/api/drafts/[slug]/+page@(outer.group).svelte', '<h1>Draft</h1>');
    expect(await createEndpoint(dir, '/api/drafts/[id]', 'ts', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('the page at /api/drafts/[slug]')
    });
    expect(existsSync(join(dir, 'src/routes/api/notes/[id]'))).toBe(false);
  });

  it('finds the route a new one conflicts with past the endpoints the panel lists (#3040)', async () => {
    const dir = temp();
    for (let i = 0; i <= 500; i++) write(dir, `src/routes/api/a${String(i).padStart(3, '0')}/+server.js`, 'export function GET() {}');
    write(dir, 'src/routes/api/posts/[slug]/+server.js', 'export function GET() {}');
    expect((await listEndpoints(dir)).some((e) => e.route === '/api/posts/[slug]')).toBe(false);
    expect(await createEndpoint(dir, '/api/posts/[id]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('would conflict with /api/posts/[slug]')
    });
    // And past the length of path the panel opens, in groups with long names.
    const long = `src/routes/(${'a'.repeat(190)})/(${'b'.repeat(190)})/api/notes/[slug]/+server.js`;
    write(dir, long, 'export function GET() {}');
    expect(await createEndpoint(dir, '/api/notes/[id]', 'js', open)).toMatchObject({ ok: false, message: expect.stringContaining(long) });
    // A link SvelteKit would follow is not looked in, so nothing is made beside what it may hold.
    const elsewhere = temp();
    write(elsewhere, 'api/files/[name]/+server.js', 'export function GET() {}');
    // A link to any other file holds no route, and a route file that is a link is a route where it is.
    symlinkSync(join(elsewhere, 'api/files/[name]/+server.js'), join(dir, 'src/routes/README.md'));
    expect(await createEndpoint(dir, '/api/readme/[id]', 'js', open)).toMatchObject({ ok: true });
    mkdirSync(join(dir, 'src/routes/api/linked-page/[slug]'), { recursive: true });
    symlinkSync(join(elsewhere, 'api/files/[name]/+server.js'), join(dir, 'src/routes/api/linked-page/[slug]/+page.server.js'));
    expect(await createEndpoint(dir, '/api/linked-page/[id]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('the page at /api/linked-page/[slug]')
    });
    expect(await createEndpoint(dir, '/api/elsewhere/[id]', 'js', open)).toMatchObject({ ok: true });
    symlinkSync(elsewhere, join(dir, 'src/routes/(linked)'));
    expect(await createEndpoint(dir, '/api/files/[id]', 'js', open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('src/routes/(linked) could not be looked in')
    });
    expect(existsSync(join(dir, 'src/routes/api/files'))).toBe(false);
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
    expect(await deleteEndpoint(dir, file, endpointHash('one'), open)).toEqual({
      ok: true,
      removed: ['src/routes/api/posts/latest', 'src/routes/api/posts']
    });
    // api still holds another endpoint, so it stays.
    expect(existsSync(join(dir, 'src/routes/api/posts'))).toBe(false);
    expect(existsSync(join(dir, 'src/routes/api/search/+server.js'))).toBe(true);
    expect(await deleteEndpoint(dir, file, endpointHash('one'), open)).toMatchObject({
      ok: false,
      conflict: true,
      message: expect.stringContaining('removed')
    });
    // The last endpoint takes its now-empty folder with it, never src/routes/api.
    expect(await deleteEndpoint(dir, 'src/routes/api/search/+server.js', endpointHash('two'), open)).toEqual({
      ok: true,
      removed: ['src/routes/api/search']
    });
    expect(existsSync(join(dir, 'src/routes/api'))).toBe(true);
    // One outside src/routes/api (in a group of its own) leaves its folders as they are.
    write(dir, 'src/routes/(shop)/api/cart/+server.ts', 'cart');
    expect(await deleteEndpoint(dir, 'src/routes/(shop)/api/cart/+server.ts', endpointHash('cart'), open)).toEqual({
      ok: true,
      removed: []
    });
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
    expect(await deleteEndpoint(dir, 'src/routes/api/linked/+server.js', endpointHash('secret'), open)).toMatchObject({
      ok: false,
      message: expect.stringContaining('link')
    });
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
