/**
 * What the status bar sets apart from its warnings as "Review before publishing" (#3763): a brand-new starter or Blank
 * site's own placeholders (its sample content, its sample contact details, and a lone empty Home page) never count as
 * warnings there, while the same findings on a site that has gone out, or beside another page, still do.
 */
import { describe, expect, it } from 'vitest';
import type { Diagnostic, ProjectSnapshot, PublishStatus } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { validateState } from '@pipeline/validate';
import { isSampleFinding } from '@pipeline/sample-content';
import {
  healthDiagnostics,
  neverPublished,
  reviewBeforePublishing,
  splitWarnings,
  statusTallies,
  visitorsWouldSee
} from '../../src/renderer/src/lib/sample-review';

type Shown = Pick<ProjectSnapshot, 'state' | 'publishStatus' | 'unexported'>;

/** The status bar's tallies for a project: its warnings by code, and whether it asks for a review. */
function bar(state: ProjectState, extra: Partial<Shown> = {}): { warnings: string[]; review: boolean } {
  const snap: Shown = { state, ...extra };
  const listed = healthDiagnostics(state, validateState(state), []);
  const unpublished = neverPublished(snap);
  const tallies = statusTallies(listed, snap);
  const warnings = listed.filter((d) => d.severity === 'warning' && !reviewBeforePublishing(d, state, unpublished)).map((d) => d.code);
  expect(tallies.warnings).toBe(warnings.length);
  return { warnings, review: tallies.review };
}

const live = { state: 'live', by: 'host', host: 'Netlify', site: 'example', address: 'https://example.netlify.app' } as PublishStatus;

/** A Blank site with a second empty page, About: published, or a draft. */
function withAbout(blank: ProjectState, draft: boolean): ProjectState {
  const home = blank.pages[blank.site.homePageId];
  const about = { ...home, id: 'pg_about', title: 'About', route: '/about', rootIds: [], ...(draft ? { draft: true as const } : {}) };
  return {
    ...blank,
    pages: { ...blank.pages, [about.id]: about },
    site: { ...blank.site, pageOrder: [...blank.site.pageOrder, about.id] }
  };
}

describe('review before publishing (#3763)', () => {
  it('shows a brand-new Blank site with no warnings, its empty Home page to review', () => {
    const state = createStarterState('blank', 'Test Studio', false);
    expect(validateState(state).map((d) => d.code)).toContain('PAGE_EMPTY');
    expect(bar(state)).toEqual({ warnings: [], review: true });
    expect(bar(state, { publishStatus: { ...live, state: 'never' } })).toEqual({ warnings: [], review: true });
    expect(bar(state, { publishStatus: null })).toEqual({ warnings: [], review: true });
  });

  it('says what visitors would meet from what was found: a Blank site’s empty Home page is no placeholder', () => {
    const said = (state: ProjectState) => {
      const listed = healthDiagnostics(state, validateState(state), []);
      return visitorsWouldSee(splitWarnings(listed, { state }).review, listed.filter(isSampleFinding).length);
    };
    expect(said(createStarterState('blank', 'Test Studio', false))).toBe('Your home page is still empty.');
    expect(said(createStarterState('business', 'Test Studio', true))).toBe(
      'The website would still include some of the starter’s placeholders.'
    );
    expect(visitorsWouldSee([], 0)).toBe('');
  });

  it('shows a brand-new Business site with no warnings, its sample content and contact details to review', () => {
    const state = createStarterState('business', 'Test Studio', true);
    const listed = healthDiagnostics(state, validateState(state), []);
    expect(listed.filter((d) => d.code === 'SAMPLE_CONTACT')).toHaveLength(3);
    expect(bar(state)).toEqual({ warnings: [], review: true });
  });

  it('warns of the sample contact details once the website has gone out', () => {
    const state = createStarterState('business', 'Test Studio', true);
    expect(bar(state, { publishStatus: live }).warnings).toEqual(['SAMPLE_CONTACT', 'SAMPLE_CONTACT', 'SAMPLE_CONTACT']);
    expect(bar(state, { publishStatus: { ...live, state: 'changes' } }).warnings).toHaveLength(3);
    expect(bar(state, { unexported: null }).warnings).toHaveLength(3);
    // Its sample copy and photos stay to review, as they always have.
    expect(bar(state, { publishStatus: live }).review).toBe(true);
  });

  it('warns of an empty Home page once the website has gone out: published, or exported from this computer', () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const empty = { warnings: ['PAGE_EMPTY'], review: false };
    expect(bar(blank, { publishStatus: live })).toEqual(empty);
    expect(bar(blank, { publishStatus: { ...live, state: 'changes' } })).toEqual(empty);
    expect(
      bar(blank, {
        publishStatus: {
          ...live,
          state: 'never',
          hostTarget: { bindingId: 'b', host: 'Netlify', site: 'example', provider: 'netlify', state: 'live' }
        } as PublishStatus
      })
    ).toEqual(empty);
    // Exported with nothing changed since (a Coming soon export records no page addresses), or with changes since.
    expect(bar(blank, { unexported: null })).toEqual(empty);
    expect(bar(blank, { unexported: { at: '2026-12-01T00:00:00Z' } as unknown as ProjectSnapshot['unexported'] })).toEqual(empty);
    expect(bar({ ...blank, published: { schemaVersion: 1, pages: {} } } as unknown as ProjectState)).toEqual(empty);
  });

  it('warns of an empty Home page beside another page visitors can open, but not beside a draft', () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const both = withAbout(blank, false);
    expect(
      validateState(both)
        .filter((d) => d.code === 'PAGE_EMPTY')
        .map((d) => d.owner?.id)
    ).toEqual([blank.site.homePageId, 'pg_about']);
    expect(bar(both)).toEqual({ warnings: ['PAGE_EMPTY', 'PAGE_EMPTY'], review: false });
    expect(bar(withAbout(blank, true))).toEqual({ warnings: [], review: true });
  });

  it('keeps every other warning a warning, on the sole Home page too', () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    const other: Diagnostic = {
      severity: 'warning',
      code: 'IMAGE_UNFILLED',
      message: 'Home: an image with no picture chosen.',
      owner: { kind: 'page', id: blank.site.homePageId }
    };
    expect(reviewBeforePublishing(other, blank, true)).toBe(false);
    expect(reviewBeforePublishing({ ...other, code: 'PAGE_EMPTY', severity: 'info' }, blank, true)).toBe(false);
    expect(statusTallies([other], { state: blank })).toEqual({ warnings: 1, review: false });
    // A sample contact detail alone is to review, never "No problems".
    const contact: Diagnostic = { severity: 'warning', code: 'SAMPLE_CONTACT', message: 'Sample email address', site: 'sample:email' };
    expect(statusTallies([contact], { state: blank })).toEqual({ warnings: 0, review: true });
    expect(statusTallies([contact], { state: blank, unexported: null })).toEqual({ warnings: 1, review: false });
    // Sample images switched off leave empty placeholder boxes on the preview: those are warnings still.
    expect(bar(createStarterState('business', 'Test Studio', false)).warnings).toContain('IMAGE_UNFILLED');
  });

  it('has Project health count the same warnings as the status bar, its review items a group of their own (#4080)', () => {
    const state = createStarterState('business', 'Test Studio', true);
    const listed = healthDiagnostics(state, validateState(state), []).filter((d) => d.code !== 'CONFLICT' && !isSampleFinding(d));
    // Never published: the sample contact details are review, not warnings, and the two places agree.
    const fresh = { state } as Shown;
    const split = splitWarnings(listed, fresh);
    expect(split.warnings).toHaveLength(statusTallies(listed, fresh).warnings);
    expect(split.review.map((d) => d.code)).toEqual(['SAMPLE_CONTACT', 'SAMPLE_CONTACT', 'SAMPLE_CONTACT']);
    // Published: they are warnings in both.
    const out = { state, publishStatus: live } as Shown;
    const after = splitWarnings(listed, out);
    expect(after.review).toHaveLength(0);
    expect(after.warnings).toHaveLength(statusTallies(listed, out).warnings);
    expect(after.warnings.length).toBe(split.warnings.length + 3);
  });
});
