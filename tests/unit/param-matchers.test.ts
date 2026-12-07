/**
 * The matchers a site's params module defines (#3040), read from its text without running it, so a new endpoint is
 * made at an address naming one (`/api/posts/[id=integer]`) only once SvelteKit would find it and could run it.
 */
import { describe, expect, it } from 'vitest';
import { paramsModuleMatchers } from '../../src/main/project/param-matchers';

const DEFINE = "import { defineParams } from '@sveltejs/kit/params';\n";
const found = (text: string, language: 'js' | 'ts' = 'js') => {
  const m = paramsModuleMatchers(text, language);
  return m && Object.fromEntries([...m].sort());
};

describe('a params module’s matchers', () => {
  it('are the keys of the params defineParams makes, however it is exported', () => {
    expect(
      found(`${DEFINE}export const params = defineParams({ integer: (p) => Number(p), 'two-word': (p) => p, slug(p) { return p; } });`)
    ).toEqual({ integer: true, slug: true, 'two-word': true });
    expect(found(`${DEFINE}const params = defineParams({ integer: (p) => Number(p) });\nexport { params };`)).toEqual({ integer: true });
    expect(
      found(
        "import { defineParams as define } from '@sveltejs/kit/params';\nconst matchers = define({ integer: (p) => Number(p) });\nexport { matchers as params };"
      )
    ).toEqual({ integer: true });
    expect(found(`${DEFINE}export const params = defineParams({ integer: (p: string) => Number(p) }) satisfies object;`, 'ts')).toEqual({
      integer: true
    });
    // A schema or a function: a number, text or list is no matcher defineParams can make.
    expect(found(`${DEFINE}export const params = defineParams({ integer: z.coerce.number(), year: 123, word: 'w', list: [] });`)).toEqual({
      integer: true,
      list: false,
      word: false,
      year: false
    });
  });

  it('take a plain object’s Standard Schemas as matchers, and none of its plain functions', () => {
    expect(
      found(
        "import { z } from 'zod';\nexport const params = { integer: z.coerce.number(), slug: (p) => p, word(p) { return p; }, name: function (p) { return p; }, get year() { return z.coerce.number(); } };"
      )
    ).toEqual({ integer: true, name: false, slug: false, word: false, year: true });
    // defineParams from anywhere else is not SvelteKit's.
    expect(found("import { defineParams } from './mine.js';\nexport const params = defineParams({ integer: () => 1 });")).toBeNull();
  });

  it('never count a name used inside a matcher, a prototype, a type, or anything a module without params has', () => {
    expect(found(`${DEFINE}export const params = defineParams({ slug: (s) => ({ integer: !!s }).integer });`)).toEqual({ slug: true });
    expect(found(`${DEFINE}export const params = defineParams({ __proto__: null, slug: (s) => s });`)).toEqual({ slug: true });
    expect(found(`${DEFINE}const params = defineParams({ integer: (p: string) => Number(p) });\nexport type { params };`, 'ts')).toEqual(
      {}
    );
    expect(found(`${DEFINE}const params = defineParams({ integer: (p: string) => Number(p) });\nexport { type params };`, 'ts')).toEqual(
      {}
    );
    expect(found('export const integer = () => true;')).toEqual({});
    expect(found('')).toEqual({});
  });

  it('are not known when only running the module would tell', () => {
    for (const text of [
      "export { params } from './matchers.js';",
      "import { params } from './matchers.js';\nexport { params };",
      "export * from './matchers.js';",
      `${DEFINE}export const params = defineParams({ ...base, integer: () => 1 });`,
      'export const params = { ...base, integer: schema };',
      `${DEFINE}export const params = defineParams({ [name]: () => 1 });`,
      'export const params = build();',
      'export const params = {'
    ])
      expect(paramsModuleMatchers(text, 'js'), text).toBeNull();
  });
});
