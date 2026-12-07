/**
 * Project health's findings about what the project's own code components render (#4555): videos that start by
 * themselves without `muted` or a way to stop them, and links to another website that open a new tab without
 * `noopener` (media-codecheck.ts). Each is said where the website shows it (a page, the shared header or footer, a
 * collection's layout), names the element placed there, and leads to the line of the code.
 */
import { posix } from 'node:path';
import { codePlacements } from '@generator/checks';
import { publishedState } from '@engine/published-state';
import { websiteTrees, type Diagnostic } from '@pipeline/validate';
import { defFile } from '@shared/component-paths';
import { publicUrl } from '@shared/public-url';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { markupReport, type MarkupProblem, type MarkupReport } from '../media-codecheck';

export const VIDEO_AUTOPLAY_CODE = 'VIDEO_AUTOPLAY_UNSAFE';
export const NOOPENER_CODE = 'LINK_NOOPENER_MISSING';

/** What each code definition's markup says, worked out once per definition. */
const reports = new WeakMap<ComponentDefinition, MarkupReport>();

function reportOf(def: ComponentDefinition): MarkupReport {
  let report = reports.get(def);
  if (!report) reports.set(def, (report = markupReport(def.source ?? '')));
  return report;
}

const hostOf = (address: string): string | null => {
  try {
    return new URL(address.startsWith('//') ? `https:${address}` : address).host.replace(/^www\./, '');
  } catch {
    return null;
  }
};

function sentence(p: MarkupProblem, host: string | null): { lead: string; fix: string } {
  if (p.kind === 'link')
    return {
      lead: `opens ${host} in a new tab without rel="noopener"`,
      fix: 'Add rel="noopener", so that website cannot reach back into yours.'
    };
  const both = p.missing.length === 2;
  const lead = `starts a video by itself without ${p.missing.join(' or ')}`;
  if (both)
    return { lead, fix: 'Browsers refuse to start a video with sound, and visitors need a way to stop it. Add muted and controls.' };
  return p.missing[0] === 'muted'
    ? { lead, fix: 'Browsers refuse to start a video with sound. Add muted.' }
    : { lead, fix: 'Visitors have no way to stop it. Add controls, or a button that pauses it.' };
}

/** Worked out once for a state, which the session never changes: its snapshots ask again as the other advice settles. */
const known = new WeakMap<ProjectState, Diagnostic[]>();

export function codeMarkupDiagnostics(state: ProjectState): Diagnostic[] {
  let out = known.get(state);
  if (!out) known.set(state, (out = find(state)));
  return out;
}

function find(state: ProjectState): Diagnostic[] {
  const code = Object.values(state.components).filter((d) => d.kind === 'code' && typeof d.source === 'string');
  // Most projects have nothing to say: their trees are not walked at all. A theme's components are the theme's to keep.
  if (!code.some((d) => d.owner === 'project' && reportOf(d).problems.length)) return [];
  const files = new Map(code.map((d) => [defFile(d), d]));
  /** A component and every one its markup renders, through the files they import. */
  const rendered = (root: ComponentDefinition) => {
    const out = new Set([root]);
    for (const def of out)
      for (const from of reportOf(def).renders) {
        const spec = from.split('?')[0];
        const path = spec.startsWith('#lib/') ? `src/lib/${spec.slice(5)}` : posix.join(posix.dirname(defFile(def)), spec);
        const found = files.get(path);
        if (found) out.add(found);
      }
    return [...out];
  };
  const live = publishedState(state);
  const address = publicUrl(live.site);
  const own = address ? hostOf(address) : null;
  const out: Diagnostic[] = [];
  const said = new Set<string>();
  for (const { owner, tree, label } of websiteTrees(live)) {
    for (const placed of codePlacements(live, tree, owner)) {
      for (const def of rendered(placed.def)) {
        if (def.owner !== 'project') continue;
        const counts = { video: 0, link: 0 };
        for (const p of reportOf(def).problems) {
          const nth = counts[p.kind]++;
          const host = p.kind === 'link' ? hostOf(p.href) : null;
          // A link to this website is not external, and a link no visitor is shown opens nothing; a hidden video still plays.
          if (p.kind === 'link' && (!host || host === own || placed.hidden)) continue;
          const site = JSON.stringify(['code', placed.nodeId, def.id, p.kind, nth]);
          const key = JSON.stringify([owner.kind, owner.id, site]);
          if (said.has(key)) continue;
          said.add(key);
          const { lead, fix } = sentence(p, host);
          out.push({
            severity: 'warning',
            code: p.kind === 'video' ? VIDEO_AUTOPLAY_CODE : NOOPENER_CODE,
            message: `${label}: the ${placed.name} ${lead}, on line ${p.line} of ${def.name}’s code. ${fix}`,
            owner,
            nodeId: placed.nodeId,
            site,
            codeLocation: { definitionId: def.id, line: p.line, column: p.column }
          });
        }
      }
    }
  }
  return out;
}
