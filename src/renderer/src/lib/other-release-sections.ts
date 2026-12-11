/**
 * A project's sections from another release of a first-party theme than the one installed now, one no longer on this
 * computer (#4997): a theme updated in App settings › Themes replaces the release they came from, which is kept for the
 * projects that use it (#5350), and while it is, they keep their features (#5352). Once it is gone they no longer
 * match a first-party release exactly, so they offer no copy editing or outlines (otherReleaseDefinitions). Project
 * health says so beside the theme update that brings them onto the release installed, and names those it can't, so a
 * section never loses those features without a word.
 *
 * No React and no store, so a test drives it.
 */
import { findTheme } from '@catalogue/index';
import { otherReleaseDefinitions } from '@engine/shipped-copy';
import type { ThemeUpdates } from '@engine/theme-updates';
import type { ProjectState } from '@shared/types';

export interface OtherReleaseSections {
  /** Those the project's theme update brings onto the release installed now. */
  updatable: Array<{ id: string; name: string }>;
  /** Those it leaves as they are, and why: the update's own reason, or that the release installed has no such section. */
  held: Array<{ id: string; name: string; reason: string }>;
}

/** The project's sections from another release of their first-party theme, by what its theme updates (`updates`) can do. */
export function otherReleaseSections(state: Pick<ProjectState, 'components' | 'themeLock'>, updates: ThemeUpdates): OtherReleaseSections {
  const out: OtherReleaseSections = { updatable: [], held: [] };
  for (const def of otherReleaseDefinitions(state)) {
    // A section of the site's own theme updates with the newer release offered whole (#5353), or stays, as it says.
    if (updates.available.some((u) => u.id === def.id) || updates.release?.available.some((u) => u.id === def.id)) {
      out.updatable.push({ id: def.id, name: def.name });
      continue;
    }
    const kept = updates.kept.find((k) => k.id === def.id) ?? updates.release?.kept.find((k) => k.id === def.id);
    // otherReleaseDefinitions found it from a first-party theme loaded now.
    const theme = findTheme(def.provenance?.pack ?? '');
    const release = theme ? `${theme.name} ${theme.version}` : 'The release installed';
    out.held.push({ id: def.id, name: def.name, reason: kept?.reason ?? `${release} has no section to update it to.` });
  }
  return out;
}
