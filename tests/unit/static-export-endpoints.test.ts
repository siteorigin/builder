/**
 * The endpoints a static website's build would stop at (#2141): every +server file of the developer's that does not
 * export `const prerender = true` itself, read by parsing rather than by matching text.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { staticExportEndpoints } from '../../src/main/project/agent-endpoints';
import { endpointPrerenders } from '../../src/main/project/endpoint-parse';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-static-endpoints-')));
  dirs.push(d);
  return d;
};
const write = (dir: string, rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

describe('whether an endpoint is always prerendered', () => {
  it('is only by its own top-level `export const prerender = true`, in either language', () => {
    for (const language of ['js', 'ts'] as const) {
      expect(
        endpointPrerenders(language, 'export const prerender = true;\nexport function GET() { return new Response("x"); }'),
        language
      ).toBe(true);
      expect(endpointPrerenders(language, 'export const prerender = false;'), language).toBe(false);
      expect(endpointPrerenders(language, "export const prerender = 'auto';"), language).toBe(false);
      expect(endpointPrerenders(language, 'export function GET() {}'), language).toBe(false);
      // Said in a comment or a string, or set on something else, it is not set.
      expect(endpointPrerenders(language, '// export const prerender = true;\nexport function GET() {}'), language).toBe(false);
      expect(endpointPrerenders(language, 'const note = "export const prerender = true";\nexport function GET() {}'), language).toBe(false);
      expect(endpointPrerenders(language, 'export let prerender = true;'), language).toBe(false);
      expect(endpointPrerenders(language, 'const prerender = true;\nexport { prerender };'), language).toBe(false);
      // Text that does not parse can't be shown to prerender.
      expect(endpointPrerenders(language, 'export const prerender = true;\nexport function GET( {'), language).toBe(false);
    }
    expect(endpointPrerenders('ts', 'export const prerender = true as const;\nexport const GET = (): Response => new Response("x");')).toBe(
      true
    );
    expect(endpointPrerenders('ts', 'export const prerender: boolean = true;')).toBe(true);
    expect(endpointPrerenders('ts', 'export const prerender = true satisfies boolean;')).toBe(true);
    expect(endpointPrerenders('ts', 'export const prerender = false as boolean;')).toBe(false);
  });
});

describe('the endpoints a static website cannot build', () => {
  it('are the developer’s endpoints that are not always prerendered, by route', async () => {
    const dir = temp();
    write(dir, 'src/routes/api/search/+server.ts', 'export const GET = () => new Response("x");');
    write(dir, 'src/routes/api/feed/+server.js', 'export const prerender = true;\nexport function GET() { return new Response("x"); }');
    write(dir, 'src/routes/(shop)/api/cart/+server.js', "export const prerender = 'auto';\nexport function GET() {}");
    write(dir, 'src/routes/generated/+server.js', 'export function GET() {}');
    write(dir, 'siteorigin/generated-manifest.json', JSON.stringify({ files: { 'src/routes/generated/+server.js': 'abc' } }));
    expect(await staticExportEndpoints(dir)).toEqual({ routes: ['/api/cart', '/api/search'], complete: true });
    expect(await staticExportEndpoints(temp())).toEqual({ routes: [], complete: true });
  });
});
