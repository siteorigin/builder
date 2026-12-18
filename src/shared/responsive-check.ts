/**
 * Project health's responsive layout check (#5307): one page measured at phone, tablet and desktop widths by the same
 * hidden-window inspection the AI's checks use (main/layout-inspection), run only when the author asks, never as the
 * site is edited. What it measured is said as findings an author can act on, each found again at every width it
 * appeared at, and naming the element to show where the inspection could name one.
 */
import { VIEWPORT_PRESETS, VIEWPORT_PRESET_NAMES } from './styles';
import type { ElementRef } from './types';
import type { InspectionChecks, InspectionIssue, InspectionRef } from './inspection';

/** The widths a check measures, narrowest first. */
export const RESPONSIVE_VIEWPORTS = ['phone', 'tablet', 'desktop'] as const;
export type ResponsiveViewport = (typeof RESPONSIVE_VIEWPORTS)[number];

export const responsiveWidth = (v: ResponsiveViewport): number => VIEWPORT_PRESETS[v];
export const responsiveName = (v: ResponsiveViewport): string => VIEWPORT_PRESET_NAMES[v];

/**
 * The preview size a finding is shown at as if the author had chosen it (#6975): one found at Phone alone or Tablet
 * alone, on an element the author can style, opens with that size styled alone, as the toolbar's preset does (a
 * container width being edited stays). A finding at several widths, or with nothing to style, only changes the width.
 */
export function findingPreset(row: { viewports: readonly ResponsiveViewport[] }, editable: boolean): 'phone' | 'tablet' | null {
  if (!editable || row.viewports.length !== 1) return null;
  const [only] = row.viewports;
  return only === 'phone' || only === 'tablet' ? only : null;
}

/**
 * The kinds of finding the check lists, and how a row leads with each. Others the inspection reports (an image with no
 * alt attribute, the page's headings) Project health already lists from the project itself.
 */
export const RESPONSIVE_KINDS = {
  'horizontal-overflow': 'The page scrolls sideways',
  'element-overflow': 'Goes past the edge of the screen',
  'text-overflow': 'Text is wider than its box',
  'clipped-text': 'Text is cut off',
  overlap: 'Overlaps another element',
  'small-tap-target': 'Too small to tap',
  'low-contrast': 'Text too close to its background',
  'broken-image': 'Picture didn’t load',
  // Not a fault found: text over a picture or an effect, whose contrast only the author can judge.
  'contrast-unverified': 'Check this text’s contrast by eye'
} as const;
export type ResponsiveKind = keyof typeof RESPONSIVE_KINDS;

export const isResponsiveKind = (kind: unknown): kind is ResponsiveKind =>
  typeof kind === 'string' && Object.hasOwn(RESPONSIVE_KINDS, kind);

/** One thing the check found at one width. */
export interface ResponsiveFinding {
  kind: ResponsiveKind;
  /** What it measured, in the inspection's words. */
  message: string;
  /** Text the element shows, cut short. */
  text?: string;
  /** The element to show, as operations address it, when the inspection could name one. */
  ref?: InspectionRef;
  /** How many repeated elements (list items) it stands for, when more than one. */
  count?: number;
  /** For an overlap: the element it overlaps, when the inspection could name it. */
  withRef?: InspectionRef;
}

/** One width's measurement: its findings, or why it could not be measured. */
export interface ResponsiveWidthResult {
  viewport: ResponsiveViewport;
  width: number;
  findings: ResponsiveFinding[];
  /** The readability checks' totals; a check skipped at this width says why (tap targets above phone width). */
  checks?: InspectionChecks;
  /** Set when the page could not be measured at this width. */
  error?: string;
  /** The project revision the preview served for this width's measurement. */
  previewRevision?: number;
}

export type ResponsiveCheckResult =
  /** `pageId`: the page's ID, or the ID of the entry whose page was measured. */
  | { ok: true; pageId: string; widths: ResponsiveWidthResult[] }
  /** Not run, or stopped: the project closed, another check took its place, or the author called it off. */
  | { ok: false; message: string; stopped?: true };

/** A check that measured its page, as the opening it was made in keeps it (#6983): what was asked for, and what it found. */
export interface CompletedResponsiveCheck {
  workspaceKey: string;
  /** The page's ID, or the entry's whose page was measured. */
  pageId: string;
  /** The page as it was named then, for once it has gone: “the “Home” page”. */
  name: string;
  noun: string;
  /** The project's revision the check was asked at. */
  revision: number;
  result: Extract<ResponsiveCheckResult, { ok: true }>;
  /** The element each row (by its key) was found on, as the editor selected it then: one that no longer resolves so has gone. */
  targets: Record<string, ElementRef>;
}

/** One width's report from the inspection, as the check lists it. */
export function responsiveWidthResult(viewport: ResponsiveViewport, report: unknown): ResponsiveWidthResult {
  const width = responsiveWidth(viewport);
  if (!report || typeof report !== 'object') return { viewport, width, findings: [], error: 'The page could not be measured.' };
  const r = report as { error?: unknown; issues?: unknown; checks?: unknown; previewRevision?: unknown };
  if (r.error) return { viewport, width, findings: [], error: typeof r.error === 'string' ? r.error : 'The page could not be measured.' };
  const findings: ResponsiveFinding[] = [];
  for (const i of Array.isArray(r.issues) ? (r.issues as InspectionIssue[]) : []) {
    if (!i || typeof i !== 'object' || !isResponsiveKind(i.kind)) continue;
    findings.push({
      kind: i.kind,
      message: typeof i.message === 'string' ? i.message : '',
      ...(typeof i.text === 'string' && i.text.trim() ? { text: i.text } : {}),
      ...(i.ref && typeof i.ref === 'object' ? { ref: i.ref } : {}),
      ...(typeof i.count === 'number' && i.count > 1 ? { count: i.count } : {}),
      ...(i.with?.ref && typeof i.with.ref === 'object' ? { withRef: i.with.ref } : {})
    });
  }
  return {
    viewport,
    width,
    findings,
    ...(r.checks && typeof r.checks === 'object' ? { checks: r.checks as InspectionChecks } : {}),
    ...(typeof r.previewRevision === 'number' ? { previewRevision: r.previewRevision } : {})
  };
}

/** Whether a finding is something to look at, not a problem measured. */
export const needsLook = (kind: ResponsiveKind): boolean => kind === 'contrast-unverified';

/**
 * The text whose contrast a width couldn't measure beyond what its findings stand for: an inspection lists only so
 * many findings, while its counts take in everything.
 */
export function unlistedContrast(w: ResponsiveWidthResult): number {
  const listed = w.findings.reduce((n, f) => (f.kind === 'contrast-unverified' ? n + (f.count ?? 1) : n), 0);
  return Math.max(0, (w.checks?.contrast?.unverified ?? 0) - listed);
}

/** A finding as it is listed: found once, at each width it appeared at, with what each width measured. */
export interface ResponsiveRow extends ResponsiveFinding {
  key: string;
  viewports: ResponsiveViewport[];
  /** What each width measured, in the order of the widths: the same finding can measure differently at each. */
  measures: Array<{ viewport: ResponsiveViewport; message: string; count?: number }>;
}

/** What makes one finding another, beyond its kind and element: a picture's own file, the element an overlap meets. */
function identity(f: ResponsiveFinding): string {
  if (f.kind === 'horizontal-overflow') return '';
  const about = f.ref ? JSON.stringify(f.ref) : `${f.text ?? ''}`;
  if (f.kind === 'broken-image') return `${about}\u0000${f.message}`;
  if (f.kind === 'overlap') return `${about}\u0000${f.withRef ? JSON.stringify(f.withRef) : ''}`;
  // Unmeasured text is something to read, so other words of one element (a component's phone and wide copy) are another.
  if (f.kind === 'contrast-unverified') return `${about}\u0000${f.text ?? ''}`;
  // With no element named, its words tell it apart.
  return f.ref ? about : `${about}\u0000${f.message}`;
}

/**
 * The findings of every width, each listed once: the same kind on the same element (or, with no element named, the
 * same words) at several widths is one row that names them all, with each width's measurement kept. The page scrolling
 * sideways is one row whatever it measured; two pictures of one element that failed are two.
 */
export function responsiveRows(widths: readonly ResponsiveWidthResult[]): ResponsiveRow[] {
  const rows = new Map<string, ResponsiveRow>();
  for (const w of widths)
    for (const f of w.findings) {
      const key = `${f.kind}\u0000${identity(f)}`;
      const measure = { viewport: w.viewport, message: f.message, ...(f.count ? { count: f.count } : {}) };
      const row = rows.get(key);
      if (!row) rows.set(key, { ...f, key, viewports: [w.viewport], measures: [measure] });
      else if (!row.viewports.includes(w.viewport)) {
        row.viewports.push(w.viewport);
        row.measures.push(measure);
      } else if (needsLook(f.kind)) {
        // Another place with the same words at this width: one row still, which counts both.
        const at = row.measures.find((m) => m.viewport === w.viewport)!;
        at.count = (at.count ?? 1) + (f.count ?? 1);
      }
    }
  // A row stands for the most places any width found: the first width may have had fewer.
  return [...rows.values()].map((row) => {
    const most = Math.max(...row.measures.map((m) => m.count ?? 1));
    return most > 1 ? { ...row, count: most } : row;
  });
}
