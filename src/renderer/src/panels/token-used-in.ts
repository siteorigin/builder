import type { TokenUsage } from '../lib/project-worker/queries/token-uses';

/** The most places named before the rest are counted. */
const NAMED = 4;

/**
 * Where the project uses one of its styles, as a sentence that stands beside it: every page, shared part, component,
 * preset and other style that would change with it, the first few by name.
 */
export function usedIn(usage: Pick<TokenUsage, 'places' | 'written'>, id: string): string {
  const u = usage.places.get(id);
  const named = (m: Map<string, string> | undefined, as = (n: string) => n) => [...(m?.values() ?? [])].map(as);
  const places = [
    ...named(u?.pages),
    ...named(u?.shared),
    ...named(u?.components),
    ...named(u?.presets),
    ...named(u?.elements, (n) => `${n} (site default)`),
    ...new Set([...named(u?.styles, (n) => `${n} (style)`), ...named(u?.dark, (n) => `${n} (dark color)`)]),
    ...(usage.written[id] ?? [])
  ];
  if (!places.length) return 'Not used anywhere yet.';
  const rest = places.length - NAMED;
  // One more place takes no more room named than counted.
  const shown = rest > 1 ? [...places.slice(0, NAMED), `${rest} more places`] : places;
  return `Used in ${shown.length < 2 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`}.`;
}
