/** Checks shared by Project health, the export review and the assistant's read-only site audit. */
import type { Diagnostic } from '@engine/diagnostics';
import type { ProjectState } from '@shared/types';
import { isRuleOff } from '@shared/health-rules';
import { todayDate } from '@shared/dates';
import type { SampleContactKind } from '@shared/sample-contact';
import { expiredHeaderNotices } from '@generator/checks';
import { sameSurroundings, sampleContactMatches, sampleScan, type ContentField, type SampleContactGroup } from '@shared/find-content';
import { walkTimed } from '@shared/perf-walks';
import { eachStateDay } from '@generator/collection-query';

/**
 * "Contact", "Contact and the shared footer": where a sample detail is, by page or shared part, in reading order.
 * `brief` counts more than two pages ("3 pages and the shared footer"), for a place that lists them itself.
 */
export function placesOf(fields: ContentField[], brief = false): string {
  const names = [...new Set(fields.map((f) => (f.owner.kind === 'shell' ? `the shared ${f.owner.id}` : f.where)))];
  // Pages are counted by which they are, not their titles: two may share one.
  const pages = new Set(fields.filter((f) => f.owner.kind !== 'shell').map((f) => `${f.owner.kind}:${'id' in f.owner ? f.owner.id : ''}`));
  const shared = names.filter((n) => n.startsWith('the shared '));
  // Counted, too, when two pages share a title, which naming them would say as one.
  const pageNames = names.filter((n) => !n.startsWith('the shared '));
  const said = (brief && pages.size > 2) || pages.size > pageNames.length ? [`${pages.size} pages`, ...shared] : names;
  return said.length < 2 ? (said[0] ?? '') : `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}`;
}

/**
 * "2 places on Contact and the shared footer", "Site settings", or both: where a sample detail is on the website.
 * `brief` counts more than two pages, for the Publish dialog, which lists them as it opens (#5946).
 */
export function sampleWhere(g: SampleContactGroup, brief = false): string {
  const shown = g.matches.length
    ? `${g.matches.length === 1 ? '1 place' : `${g.matches.length} places`} on ${placesOf(
        g.matches.map((m) => m.field),
        brief
      )}`
    : '';
  const site = g.identity ? 'Site settings, under Published by' : '';
  return shown && site ? `${shown}, and in ${site}` : shown || `in ${site}`;
}

/**
 * The sample detail a Project health warning is about, by its group's key (SampleContactGroup.key), from its place:
 * `sample:email` for the catalogue's sample address, `sample:email:hello@harbourplumbing.example` for the kit's own.
 */
export function sampleKeyOf(d: Diagnostic): string | null {
  const key = d.code === 'SAMPLE_CONTACT' && d.site?.startsWith('sample:') ? d.site.slice('sample:'.length) : '';
  const kind = key.split(':')[0] as SampleContactKind;
  return kind === 'email' || kind === 'phone' || kind === 'address' ? key : null;
}

/** One Project health warning for each sample detail the website shows that is not kept on purpose. */
export function sampleDiagnostics(groups: readonly SampleContactGroup[], kept: readonly string[]): Diagnostic[] {
  return groups
    .filter((g) => !kept.includes(g.value))
    .map((g) => ({
      severity: 'warning',
      code: 'SAMPLE_CONTACT',
      message: g.starter
        ? `${g.label}: links still send visitors to ${g.value}, which came with the starter (${sampleWhere(g)}), so they reach no one. Point them at your own, or keep it if it is meant to be there.`
        : `${g.label}: ${g.value} came with the starter and is still on the website (${sampleWhere(g)}), so visitors who use it reach no one. Replace it with your own, or keep it if it is meant to be there.`,
      site: `sample:${g.key}`
    }));
}

const groupsByState = eachStateDay<SampleContactGroup[]>();
/** The scan carried from each state to the next, so an edit reads again only the pages it changed. */
const scan = sampleScan();

/**
 * The sample contact details still to replace, as an export's result lists them: none kept on purpose, and
 * none at all once the project turned the check off in Project health (#4553), as the export dialog leaves them out.
 */
export function unkeptSamples(state: ProjectState, kept: readonly string[]): SampleContactGroup[] {
  if (isRuleOff(state.manifest, 'SAMPLE_CONTACT')) return [];
  return sampleGroups(state).filter((g) => !kept.includes(g.value));
}

/**
 * The sample details the website shows, worked out once for each state (states are never changed once made). A
 * project the scan cannot read (a page edited by hand into a shape it does not have, which Project health reports, or
 * a read-only project of a newer version) has none listed: the review is advice, and never takes the editor down.
 */
export function sampleGroups(state: ProjectState): SampleContactGroup[] {
  return groupsByState(state, () => {
    try {
      return walkTimed('sampleContacts', () => sampleContactMatches(state, scan));
    } catch {
      return [];
    }
  });
}

const NONE: Diagnostic[] = [];

/**
 * The header notices shown past their end date, as last worked out: the state and the day they were worked out for. They
 * read the shared header, the components, the collections and which pages are published in which language, never a
 * page's own content, so a state that differs from that one only in the content of pages (sameSurroundings), on the
 * same day, has the very same notices. The state is held weakly, so a project closed is not kept for them.
 */
let ended: { state?: WeakRef<ProjectState>; today?: string; out: Diagnostic[] } = { out: NONE };
function endedNotices(state: ProjectState, today: string): Diagnostic[] {
  const prev = ended.state?.deref();
  const same = !!prev && ended.today === today && sameSurroundings(prev, state);
  ended = {
    state: new WeakRef(state),
    today,
    out: same ? ended.out : walkTimed('headerNotices', () => expiredHeaderNotices(state, today))
  };
  return ended.out;
}

export function launchDiagnostics(state: ProjectState, kept: readonly string[], today = todayDate()): Diagnostic[] {
  const notices = endedNotices(state, today);
  const samples = sampleDiagnostics(sampleGroups(state), kept);
  return samples.length ? [...notices, ...samples] : notices;
}
