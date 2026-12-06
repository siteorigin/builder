import { describe, expect, it } from 'vitest';
import { endpointDiagnostics } from '../../src/main/project/agent-endpoints';

// What the Endpoints editor marks as an endpoint is typed (#3050): its syntax error, or the variables it imports from
// $app/env/private that the project does not declare.
describe('endpointDiagnostics', () => {
  for (const language of ['ts', 'js'] as const) {
    describe(language, () => {
      const typed = language === 'ts' ? ': Response' : '';
      it('marks a syntax error at its line and column', () => {
        const text = `export function GET()${typed} {\n\treturn new Response('ok';\n}\n`;
        const found = endpointDiagnostics(language, text, []);
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ line: 2, severity: 'error' });
        expect(found[0].column).toBeGreaterThan(0);
        expect(found[0].column).toBeLessThanOrEqual("\treturn new Response('ok';".length);
        expect(found[0].message).not.toMatch(/^Line \d/);
      });

      it('marks a syntax error on the first line at the column in the text, not in the script it is parsed in', () => {
        const found = endpointDiagnostics(language, 'export const = 1;\n', []);
        expect(found).toEqual([expect.objectContaining({ line: 1, column: 13 })]);
      });

      it('names each undeclared variable a static named import reads, on its own specifier', () => {
        const text = `import { json } from '@sveltejs/kit';\nimport { SEARCH_KEY, SEARCH_URL as url, TYPO_KEY } from '$app/env/private';\nexport function GET()${typed} {\n\treturn json({ SEARCH_KEY, url, TYPO_KEY });\n}\n`;
        const found = endpointDiagnostics(language, text, ['SEARCH_KEY']);
        expect(found.map((d) => [d.line, d.column, d.severity])).toEqual([
          [2, 21, 'error'],
          [2, 40, 'error']
        ]);
        expect(found[0].message).toMatch(/^SEARCH_URL is not a declared environment variable/);
        expect(found[1].message).toMatch(/^TYPO_KEY is not a declared environment variable/);
        expect(found[0].message).toMatch(/Environment variables/);
      });

      it('names a declared variable imported from the module that doesn’t have it, public or private (#3041)', () => {
        const text =
          "import { PUBLIC_MAP_KEY, CRM_KEY } from '$app/env/private';\nimport { CRM_KEY as k, PUBLIC_FEED_URL, PUBLIC_TYPO } from '$app/env/public';\nexport const GET = () => new Response(PUBLIC_MAP_KEY + CRM_KEY + k + PUBLIC_FEED_URL);\n";
        const found = endpointDiagnostics(language, text, ['PUBLIC_MAP_KEY', 'CRM_KEY', 'PUBLIC_FEED_URL']);
        expect(found.map((d) => [d.line, d.column, d.message.split(':')[0]])).toEqual([
          [1, 9, 'PUBLIC_MAP_KEY is a public variable, which $app/env/private doesn’t have'],
          [2, 9, 'CRM_KEY is a private variable, which $app/env/public doesn’t have'],
          [2, 40, 'PUBLIC_TYPO is not a declared environment variable, so the endpoint can’t read it']
        ]);
        expect(found[0].message).toContain('import it from $app/env/public');
        expect(found[1].message).toContain('import it from $app/env/private');
        // Each stops the build, as SvelteKit refuses the import.
        expect(found.map((d) => d.severity)).toEqual(['error', 'error', 'error']);
      });

      it('names a default import of either module, which has none, and leaves a namespace import alone (#3041)', () => {
        const text =
          "import env from '$app/env/public';\nimport * as all from '$app/env/private';\nimport secrets, { CRM_KEY } from '$app/env/private';\nimport { default as named } from '$app/env/public';\nexport const GET = () => new Response(env.PUBLIC_MAP_KEY + all.CRM_KEY + secrets + CRM_KEY + named);\n";
        const found = endpointDiagnostics(language, text, ['PUBLIC_MAP_KEY', 'CRM_KEY']);
        const said = (d: { line: number; column: number; severity: string; message: string }) => [
          d.line,
          d.column,
          d.severity,
          d.message.split(':')[0]
        ];
        expect(found.map(said)).toEqual([
          [1, 7, 'error', '$app/env/public has no default export'],
          [3, 7, 'error', '$app/env/private has no default export'],
          [4, 9, 'error', '$app/env/public has no default export']
        ]);
        expect(found[0].message).toContain("import { PUBLIC_MAP_KEY } from '$app/env/public'");
        // Whoever declares the variables, SvelteKit makes neither module a default export; a name is theirs to check.
        expect(endpointDiagnostics(language, text, null).map(said)).toEqual(found.map(said));
        expect(endpointDiagnostics(language, "import { ANYTHING } from '$app/env/private';\n", null)).toEqual([]);
      });

      it('clears once every imported name is declared', () => {
        const text = "import { SEARCH_KEY } from '$app/env/private';\nexport const GET = () => new Response(SEARCH_KEY);\n";
        expect(endpointDiagnostics(language, text, [])).toHaveLength(1);
        expect(endpointDiagnostics(language, text, ['SEARCH_KEY'])).toEqual([]);
      });

      it('leaves imports alone when the declarations are not the panel’s, or not known', () => {
        const text = "import { SEARCH_KEY } from '$app/env/private';\nexport const GET = () => new Response(SEARCH_KEY);\n";
        expect(endpointDiagnostics(language, text, null)).toEqual([]);
      });

      it('leaves namespace imports, other modules and dynamic imports alone', () => {
        const text =
          "import * as env from '$app/env/private';\nimport { OTHER } from '$env/static/private';\nexport async function GET() {\n\tconst { LATER } = await import('$app/env/private');\n\treturn new Response(String(env.X ?? OTHER ?? LATER));\n}\n";
        expect(endpointDiagnostics(language, text, [])).toEqual([]);
      });
    });
  }

  it('leaves type-only imports alone in TypeScript', () => {
    const text =
      "import type { SHAPE } from '$app/env/private';\nimport { type OTHER, KEY } from '$app/env/private';\nexport const GET = (): Response => new Response(KEY);\n";
    expect(endpointDiagnostics('ts', text, ['KEY'])).toEqual([]);
  });

  it('reads a closing script tag in a TypeScript string as the text it is, not the end of a script', () => {
    expect(endpointDiagnostics('ts', "export const GET = (): Response => new Response('</script>');\n", [])).toEqual([]);
  });

  it('marks TypeScript a JavaScript endpoint cannot hold', () => {
    const text = 'export const GET = (): Response => new Response();\n';
    expect(endpointDiagnostics('ts', text, [])).toEqual([]);
    expect(endpointDiagnostics('js', text, [])).toEqual([expect.objectContaining({ line: 1, severity: 'error' })]);
  });

  it('marks an error on a later line at its column, with a message that does not repeat the position', () => {
    const found = endpointDiagnostics('ts', 'export const a = 1;\n\nexport const b: number = ;\n', []);
    expect(found).toEqual([{ message: 'Unexpected token', line: 3, column: 25, severity: 'error' }]);
  });
});
