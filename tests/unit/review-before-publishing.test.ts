/**
 * What the status bar sets apart from its warnings as "Review before publishing" (#3763): a brand-new starter or Blank
 * site's own placeholders (its sample content, its sample contact details, and a lone empty Home page) never count as
 * warnings there, while the same findings on a site that has gone out, or that has other pages, still do.
 */
import { describe, expect, it } from 'vitest';
import type { PublishStatus } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { validateState } from '@engine/validate';
import { healthDiagnostics, neverPublished, reviewBeforePublishing } from '../../src/renderer/src/lib/sample-review';

/** The warnings the status bar shows for a project, as it counts them. */
function barWarnings(state: ProjectState, publish?: PublishStatus | null): string[] {
  const unpublished = neverPublished(state, publish);
  return healthDiagnostics(state, validateState(state), [])
    .filter((d) => d.severity === 'warning' && !reviewBeforePublishing(d, state, unpublished))
    .map((d) => d.code);
}

const live = { state: 'live', by: 'host', host: 'Netlify', site: 'example', address: 'https://example.netlify.app' } as PublishStatus;

describe('review before publishing (#3763)', () => {
  it('shows a brand-new Blank site with no warnings, though Project health lists its empty Home page', () => {
    const state = createStarterState('blank', 'Test Studio', false);
    expect(validateState(state).map((d) => d.code)).toContain('PAGE_EMPTY');
    expect(barWarnings(state)).toEqual([]);
    expect(barWarnings(state, { ...live, state: 'never' })).toEqual([]);
  });

  it('shows a brand-new Business site with no warnings, though Project health lists its sample contact details', () => {
    const state = createStarterState('business', 'Test Studio', true);
    const listed = healthDiagnostics(state, validateState(state), []);
    expect(listed.filter((d) => d.code === 'SAMPLE_CONTACT')).toHaveLength(3);
    expect(barWarnings(state)).toEqual([]);
  });

  it('warns of an empty Home page once the site has gone out, or beside other pages', () => {
    const blank = createStarterState('blank', 'Test Studio', false);
    expect(barWarnings(blank, live)).toEqual(['PAGE_EMPTY']);
    expect(barWarnings(blank, { ...live, state: 'never', hostTarget: { bindingId: 'b', host: 'Netlify', site: 'example', provider: 'netlify', state: 'changes' } } as PublishStatus)).toEqual(['PAGE_EMPTY']);
    expect(barWarnings({ ...blank, published: { schemaVersion: 1, pages: {} } } as unknown as ProjectState)).toEqual(['PAGE_EMPTY']);
    // A page of another site's, emptied: the Business starter with its Home page cleared.
    const business = createStarterState('business', 'Test Studio', true);
    const home = business.site.homePageId;
    const emptied: ProjectState = { ...business, pages: { ...business.pages, [home]: { ...business.pages[home], rootIds: [] } } };
    expect(barWarnings(emptied)).toContain('PAGE_EMPTY');
  });

  it('keeps every other warning a warning', () => {
    // Sample images switched off leave empty placeholder boxes on the preview: those are warnings still.
    expect(barWarnings(createStarterState('business', 'Test Studio', false))).toContain('IMAGE_UNFILLED');
  });
});
