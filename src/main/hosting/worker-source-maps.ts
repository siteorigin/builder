/**
 * Whose code a module of a Worker's build is, by its source map (cloudflare-workers.ts): the site's own, or a library's.
 * Imports nothing, so it runs in a task thread (thread-tasks/worker-own-import.ts, #4286) as well as in the main process.
 */

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The first of `specifiers` that the site's own code imports in a module of the build, by the module's source map
 * (`map`), or null when it imports none of them: a module of the site's sources alone is the site's; one of a
 * library's alone is not; one that mixes them is the site's when one of the site's own sources (their text kept in the
 * map) names the module. A module with no readable map is the site's. The map is read once, whatever it is asked.
 */
export function firstOwnImport(map: string | null, specifiers: readonly string[]): string | null {
  if (!specifiers.length) return null;
  if (map === null) return specifiers[0];
  let parsed: unknown;
  try {
    parsed = JSON.parse(map);
  } catch {
    return specifiers[0];
  }
  const sources = isObject(parsed) && Array.isArray(parsed.sources) ? parsed.sources : null;
  if (!sources || !sources.length) return specifiers[0];
  const library = (src: unknown) => typeof src === 'string' && /(^|[/\\])node_modules[/\\]/.test(src);
  if (!sources.some(library)) return specifiers[0];
  if (sources.every(library)) return null;
  const contents = isObject(parsed) && Array.isArray(parsed.sourcesContent) ? parsed.sourcesContent : null;
  if (!contents) return specifiers[0];
  // A type-only import is gone from the built code: it uses nothing.
  const texts = sources.flatMap((src, i) =>
    !library(src) && typeof contents[i] === 'string'
      ? [(contents[i] as string).replace(/\b(?:import|export)\s+type\b[^;'"`]*?\bfrom\s*['"`][^'"`]+['"`]/g, '')]
      : []
  );
  for (const specifier of specifiers) {
    const name = specifier.replace(/^node:/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const named = new RegExp(`['"\`](?:node:)?${name}['"\`]`);
    if (texts.some((text) => named.test(text))) return specifier;
  }
  return null;
}

/** Whether the site's own code imports `specifier` in a module of the build, by its source map (firstOwnImport). */
export const ownImport = (map: string | null, specifier: string): boolean => firstOwnImport(map, [specifier]) !== null;
