/**
 * The settings every import property test runs with (#5558): a fixed seed, so a run checks the same cases every time
 * and a failure replays, and a low count of runs, so the unit suite stays fast. fast-check prints a failure's seed, path
 * and shrunk counterexample; `IMPORT_PROPERTY_SEED` and `IMPORT_PROPERTY_RUNS` replay it, or run many more cases.
 */
import fc from 'fast-check';

export const PROPERTY_SEED = Number(process.env.IMPORT_PROPERTY_SEED ?? 5558);

/** The runs a property gets: `n`, unless IMPORT_PROPERTY_RUNS asks for more. */
export const runs = (n: number) => Math.max(n, Number(process.env.IMPORT_PROPERTY_RUNS ?? 0));

/** Check `property` with the fixed seed and `n` runs. */
export function check<Ts>(property: fc.IProperty<Ts>, n = 50): void {
  fc.assert(property, { seed: PROPERTY_SEED, numRuns: runs(n) });
}

export async function checkAsync<Ts>(property: fc.IAsyncProperty<Ts>, n = 20): Promise<void> {
  await fc.assert(property, { seed: PROPERTY_SEED, numRuns: runs(n) });
}

/** Text a reader might be given: any characters, sometimes ones that mean something to the format. */
export const anyText = (specials: readonly string[], maxLength = 400) =>
  fc.oneof(
    fc.string({ unit: 'binary', maxLength }),
    fc
      .array(fc.oneof(fc.constantFrom(...specials), fc.string({ maxLength: 8 })), { maxLength: maxLength / 4 })
      .map((parts) => parts.join(''))
  );

/** Characters that are each one code point and never half of one, which every encoding round trip keeps. */
export const wellFormed = (o: { minLength?: number; maxLength?: number } = {}) =>
  fc.string({ unit: 'binary', ...o }).filter((s) => !/\p{Cs}/u.test(s));
