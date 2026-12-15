/**
 * What Make it my own (#3478) will do with each section of a theme release, from the release alone: what
 * `npm run check:rebuild` prints for a theme's author (scripts/check-rebuild.ts), and what stops a release whose reviews
 * no longer hold from being committed here or signed (docs/themes.md, "Make it my own").
 */
import type { ComponentDefinition } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import { declaredVerdict, rebuildImplementation } from '@engine/rebuild-review';
import { rebuildApplies, rebuildExclusion } from '@engine/theme-rebuild';

export interface RebuildRow {
  componentId: string;
  name: string;
  /**
   * `offered` and `refused` are the section's own declaration, of the code beside it; `stale` is one of other code;
   * `unreviewed` has none; `excluded` is refused for what its definition says it is, whatever it declares.
   */
  state: 'offered' | 'refused' | 'stale' | 'unreviewed' | 'excluded';
  /** What a person is told, for a section that is not offered for a reason of its own. */
  reason?: string;
  /** The hash a declaration of the code as it is now names. */
  implementation: string;
  /** Whether the section declares a review, whatever it is worth. */
  declared: boolean;
  /** Whether it depends on other components, whose code its hash doesn't read: it can't declare a review. */
  depends: boolean;
  /** Why it says no design can reproduce it, when it does: kept in the declaration to paste. */
  refused?: string;
}

const rowOf = (def: ComponentDefinition): RebuildRow => {
  const row = {
    componentId: def.componentId,
    name: def.name,
    implementation: rebuildImplementation(def),
    declared: def.rebuildReview !== undefined,
    depends: !!def.dependencies?.length,
    refused: def.rebuildReview?.refused
  };
  const excluded = rebuildExclusion(def);
  if (excluded) return { ...row, state: 'excluded', reason: excluded };
  const verdict = declaredVerdict(def);
  return verdict.state === 'refused'
    ? { ...row, state: 'refused', reason: `“${def.name}” ${verdict.reason}` }
    : { ...row, state: verdict.state };
};

/** Each code section of a release, in its order. A managed design is duplicated instead, so it has no row. */
export const rebuildRows = (pack: Pick<ThemePack, 'components'>): RebuildRow[] => pack.components.filter(rebuildApplies).map(rowOf);

/**
 * Why a release's reviews don't hold, one line for each: a section that changed since someone read it, or one declared
 * reproducible that no design can be. The app offers neither, so a person is never misled, but the release says
 * something that is not so, and its author is told before it goes out.
 */
export function rebuildReviewStops(pack: Pick<ThemePack, 'id' | 'components'>): string[] {
  const out: string[] = [];
  for (const def of pack.components.filter(rebuildApplies)) {
    const row = rowOf(def);
    if (row.state === 'excluded' && row.declared && def.rebuildReview?.refused === undefined)
      out.push(`${pack.id}'s ${row.componentId} declares a rebuildReview that can't apply: ${row.reason}`);
    else if (declaredVerdict(def).state === 'stale')
      out.push(`${pack.id}'s ${row.componentId} changed since its rebuildReview: read it again, then declare ${row.implementation}.`);
  }
  return out;
}

const SAYS: Record<RebuildRow['state'], string> = {
  offered: 'offered',
  refused: 'refused',
  stale: 'changed since it was reviewed',
  unreviewed: 'not reviewed',
  excluded: 'never offered'
};

/**
 * What `npm run check:rebuild` prints for a release (`lines`), and why it ends with an error, if it does (`errors`).
 * `named`: the component IDs to show, each with the declaration for the code it has now; every section without one.
 */
export function rebuildReport(
  pack: Pick<ThemePack, 'id' | 'name' | 'version' | 'components'>,
  named: readonly string[] = []
): { lines: string[]; errors: string[] } {
  const rows = rebuildRows(pack);
  const unknown = named.filter((id) => !rows.some((r) => r.componentId === id));
  if (unknown.length) return { lines: [], errors: [`${pack.name} ${pack.version} has no code section ${unknown.join(', ')}.`] };
  const lines = [`${pack.name} ${pack.version}`];
  for (const row of rows) {
    if (named.length && !named.includes(row.componentId)) continue;
    lines.push(`  ${row.componentId}: ${SAYS[row.state]}${row.reason ? `. ${row.reason}` : ''}`);
    const refused = row.refused === undefined ? '' : `, "refused": ${JSON.stringify(row.refused)}`;
    if (named.length && row.state !== 'excluded')
      lines.push(
        row.depends
          ? '    It depends on other components, so it can’t declare a review.'
          : `    "rebuildReview": { "implementation": "${row.implementation}"${refused} }`
      );
  }
  return { lines, errors: rebuildReviewStops(pack) };
}
