/**
 * The project as a live session's guests are given it (#765): the documents, with nothing of the host's computer in
 * them and nothing the author keeps to themselves.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import type { Diagnostic } from '@shared/api';
import {
  HOST_PATH_PLACEHOLDER as P,
  liveSnapshot,
  scrubHostPaths,
  smallerSnapshots,
  withFontNotices,
  withoutDiagnostics
} from '../../src/shared/live/snapshot';

const DIR = '/Users/ann/Sites/acme';
const HOME = '/Users/ann';
const PUBLIC = 'Visit /about/ or https://example.com/Users/ann-co/ or https://example.org/Users/ann/profile';

/** A project holding a sentinel in every place a guest must not see, and ordinary content that must survive. */
function project(): ProjectState {
  const state = createStarterState('blank', 'Acme', false);
  const home = state.pages[state.site.homePageId];
  home.title = `Notes in ${DIR}/notes.txt and ${HOME}/Desktop, by /Users/anna`;
  home.navLabel = PUBLIC;
  state.manifest.workingCopyName = 'SECRET-working-copy';
  state.brief = { schemaVersion: 1, purpose: 'SECRET-brief' } as never;
  state.sources = {
    crm: {
      schemaVersion: 1,
      id: 'crm',
      name: 'CRM',
      adapter: 'rest',
      collectionId: 'leads',
      config: { url: 'https://crm.internal/SECRET-source', token: { $secret: 'SECRET-name' } } as never
    }
  };
  state.collections = {
    leads: {
      settings: { schemaVersion: 1, id: 'leads', name: 'Leads', sourceId: 'crm' } as never,
      entries: {
        e1: {
          id: 'e1',
          title: 'Lead 17',
          draft: false,
          terms: {},
          values: { files: [`${DIR}/static/a.pdf`, 'plain'] },
          body: [],
          source: { externalId: 'file:///Volumes/ClientIntake/SECRET-lead-17.json' },
          imported: { kind: 'markdown', folder: '0123456789abcdef01234567', file: 'content/posts/SECRET-draft-plans.md' }
        } as never
      }
    }
  };
  const authored = {
    id: 'cmp_mine',
    name: 'Mine',
    kind: 'code',
    owner: 'project',
    source: '<p>SECRET-authored-code</p>',
    sourcePath: 'src/lib/components/custom/Mine.svelte',
    properties: {}
  } as unknown as ComponentDefinition;
  // A theme's component, whose code in the project the author may have changed.
  const themed = {
    id: 'theme_form',
    name: 'Form',
    kind: 'code',
    owner: 'theme',
    source: '<form><!-- SECRET-edited --></form>',
    sourcePath: 'theme/Form.svelte',
    properties: {}
  } as unknown as ComponentDefinition;
  state.components[authored.id] = authored;
  state.components[themed.id] = themed;
  const photo: AssetRecord = {
    id: 'a1',
    name: 'Shop front',
    file: 'static/assets/a1.jpg',
    mime: 'image/jpeg',
    bytes: 1,
    hash: 'h',
    kind: 'image',
    originalName: 'SECRET-IMG_4821.HEIC',
    createdAt: '2026-01-01T00:00:00.000Z'
  };
  state.assets.assets[photo.id] = photo;
  // A host path as a key, which no document should have but one edited by hand might.
  (state.site as unknown as Record<string, unknown>)[`${DIR}/note`] = 'x';
  return state;
}

/** Project health as the host found it: findings guests may see, and ones about what stays the author's. */
const FINDINGS: Diagnostic[] = [
  {
    severity: 'warning',
    code: 'IMAGE_UNFILLED',
    message: 'Home: Split hero shows an image with no picture chosen.',
    owner: { kind: 'page', id: 'pg_home' },
    nodeId: 'n_hero',
    site: 'n_hero|code|image'
  },
  {
    severity: 'warning',
    code: 'LINK_BROKEN',
    message: `Home: the link to ${DIR}/drafts/plan.pdf goes nowhere.`,
    owner: { kind: 'page', id: 'pg_home' },
    nodeId: 'n_link',
    site: `link:${DIR}/drafts/plan.pdf`
  },
  { severity: 'error', code: 'SOURCE_INVALID', message: 'The source crm: SECRET-source-settings', owner: { kind: 'source', id: 'crm' } },
  {
    severity: 'warning',
    code: 'SOURCE_MAPPING',
    message: 'The source “CRM” reads a field SECRET-field.',
    owner: { kind: 'source', id: 'crm' },
    site: 'mapping:x'
  },
  {
    severity: 'warning',
    code: 'ENTRY_SOURCE_INVALID',
    message: 'Lead 17: file:///Volumes/ClientIntake/SECRET-lead-17.json is not a source.',
    owner: { kind: 'entry', id: 'e1' },
    site: 'source'
  },
  {
    severity: 'warning',
    code: 'ENTRY_SOURCE_INVALID',
    message: 'Lead 17: where it was imported from is damaged.',
    owner: { kind: 'entry', id: 'e1' },
    site: 'imported'
  },
  {
    severity: 'error',
    code: 'SOURCE_ATTACHMENT',
    message: 'The Leads collection is synced from a source the project has no settings for.',
    owner: { kind: 'collection', id: 'leads' },
    site: 'attached:crm'
  },
  // An ID a code component writes out, which guests are never sent.
  {
    severity: 'warning',
    code: 'HTML_ID_DUPLICATE',
    message: 'Home: 2 elements on the page have the ID “SECRET-code-id”, so a link to #SECRET-code-id reaches only the first.',
    owner: { kind: 'page', id: 'pg_home' },
    nodeId: 'n_a',
    site: 'id:SECRET-code-id'
  },
  {
    severity: 'warning',
    code: 'HTML_ID_DUPLICATE',
    message: 'Home: 2 elements on the page have the ID “contact”.',
    owner: { kind: 'page', id: 'pg_home' },
    nodeId: 'n_b',
    site: 'id:contact'
  }
];

const share = (state = project(), hostPaths = [DIR, HOME]) =>
  liveSnapshot(
    {
      state,
      revision: 7,
      readOnly: true,
      aiBusy: true,
      runtime: 'starting',
      copyEditable: { theme_form: ['heading'] },
      shipped: { 'foundation.layout.section': 'sha256:abc' },
      diagnostics: FINDINGS
    },
    hostPaths
  );

describe('the project as guests are given it', () => {
  it('holds only the documents and whether they can be edited now', () => {
    const snap = share();
    expect(Object.keys(snap).sort()).toEqual([
      'aiBusy',
      'copyEditable',
      'diagnostics',
      'readOnly',
      'revision',
      'runtime',
      'shipped',
      'state'
    ]);
    expect(snap).toMatchObject({
      revision: 7,
      readOnly: true,
      aiBusy: true,
      runtime: { state: 'starting' },
      copyEditable: { theme_form: ['heading'] },
      shipped: { 'foundation.layout.section': 'sha256:abc' }
    });
    expect(Object.keys(snap.state).sort()).toEqual(
      ['assets', 'collections', 'components', 'manifest', 'pages', 'site', 'themeLock', 'tokens'].sort()
    );
  });

  it('leaves out what stays the author’s: the brief, sources, their working copy’s name, code, file names and where entries came from', () => {
    const snap = share();
    expect(JSON.stringify(snap)).not.toMatch(/SECRET/);
    for (const id of ['cmp_mine', 'theme_form']) {
      expect(snap.state.components[id]).not.toHaveProperty('source');
      expect(snap.state.components[id]).not.toHaveProperty('sourcePath');
    }
    expect(snap.state.assets.assets.a1).toMatchObject({ name: 'Shop front', file: 'static/assets/a1.jpg' });
    expect(snap.state.assets.assets.a1).not.toHaveProperty('originalName');
    expect(snap.state.collections.leads.entries.e1).toMatchObject({ title: 'Lead 17' });
    expect(snap.state.collections.leads.entries.e1).not.toHaveProperty('source');
    expect(snap.state.manifest).not.toHaveProperty('workingCopyName');
  });

  it('replaces the host’s folders wherever text names them, keys and lists included', () => {
    const snap = share();
    expect(snap.state.pages[snap.state.site.homePageId].title).toBe(`Notes in ${P}/notes.txt and ${P}/Desktop, by /Users/anna`);
    expect((snap.state.collections.leads.entries.e1 as unknown as { values: { files: string[] } }).values.files).toEqual([
      `${P}/static/a.pdf`,
      'plain'
    ]);
    expect(Object.keys(snap.state.site)).toContain(`${P}/note`);
    expect(JSON.stringify(snap).toLowerCase()).not.toContain(`${DIR}`.toLowerCase());
    // What a copy editor may change names properties as the shared designs do (#1318).
    const named = liveSnapshot(
      {
        state: project(),
        revision: 7,
        readOnly: false,
        aiBusy: false,
        runtime: 'ready',
        copyEditable: { theme_form: [`${DIR}/heading`] },
        shipped: {},
        diagnostics: []
      },
      [DIR, HOME]
    );
    expect(named.copyEditable).toEqual({ theme_form: [`${P}/heading`] });
  });

  it('holds Project health’s findings for the documents (#1797), without those about what stays the author’s', () => {
    const snap = share();
    const twice =
      'Elements here share an HTML ID, so a link to it, and anything else that refers to the ID, reaches only the first. Give each its own ID.';
    expect(snap.diagnostics).toEqual([
      FINDINGS[0],
      // A host path in a finding's words or where it points is replaced, as in the documents.
      { ...FINDINGS[1], message: `Home: the link to ${P}/drafts/plan.pdf goes nowhere.`, site: `link:${P}/drafts/plan.pdf` },
      FINDINGS[5],
      FINDINGS[6],
      // An HTML ID used twice is not named, and each is still its own finding.
      { ...FINDINGS[7], message: twice, site: 'id:1' },
      { ...FINDINGS[8], message: twice, site: 'id:2' }
    ]);
    expect(JSON.stringify(snap.diagnostics)).not.toMatch(/SECRET/);
    expect(JSON.stringify(snap).toLowerCase()).not.toContain(DIR.toLowerCase());
    // The host's own list is left as it was.
    expect(FINDINGS[1].site).toBe(`link:${DIR}/drafts/plan.pdf`);
    // Without them, when the snapshot would not fit in a frame with them: everything else the same.
    const { diagnostics: _d, ...rest } = snap;
    expect(withoutDiagnostics(snap)).toEqual(rest);
    expect(withoutDiagnostics(snap)).not.toHaveProperty('diagnostics');
    // Too large still: without the sections the host vouches for either (#2184), but never without the documents.
    const [lighter, lightest] = smallerSnapshots(snap);
    expect(lighter).toEqual(rest);
    const { shipped: _shipped, ...documents } = rest;
    expect(lightest).toEqual(documents);
    expect(smallerSnapshots(withoutDiagnostics(snap))).toEqual([documents]);
  });

  it('replaces a Windows host folder in a finding that quotes a document as JSON (#1797)', () => {
    const win = 'C:\\Users\\Ann';
    const label = `Notes in ${win}\\client`;
    const found: Diagnostic = {
      severity: 'error',
      code: 'LINK_SECTION_MISSING',
      message: `Home: the “${label}” link goes to #plans.`,
      owner: { kind: 'page', id: 'pg_home' },
      site: JSON.stringify(['n1', 'rt', label, null, 'plans'])
    };
    expect(found.site).toContain('C:\\\\Users\\\\Ann');
    const snap = liveSnapshot(
      {
        state: createStarterState('blank', 'Acme', false),
        revision: 1,
        readOnly: false,
        aiBusy: false,
        runtime: 'ready',
        copyEditable: {},
        shipped: {},
        diagnostics: [found]
      },
      [win]
    );
    expect(snap.diagnostics![0].message).toBe(`Home: the “Notes in ${P}\\client” link goes to #plans.`);
    expect(snap.diagnostics![0].site).toBe(JSON.stringify(['n1', 'rt', `Notes in ${P}\\client`, null, 'plans']));
    expect(JSON.stringify(snap.diagnostics).toLowerCase()).not.toContain('users');
  });

  it('sends no finding in which a host folder can still be read, however its words hold it (#1797)', () => {
    const win = 'C:\\Users\\Ann';
    const at = (site: string, message = 'Home: a link goes nowhere.'): Diagnostic => ({
      severity: 'error',
      code: 'LINK_SECTION_MISSING',
      message,
      owner: { kind: 'page', id: 'pg_home' },
      site
    });
    const found = [
      // Run into an escape: JSON's \n before the path.
      at(JSON.stringify(['n1', `Line\n${win}\\client`])),
      // Cut short right after it.
      { ...at('n2'), code: 'HEADING_EMPTY', message: `Home: the heading “Notes in ${win}…” is skipped.` },
      at('n3')
    ];
    const snap = liveSnapshot(
      {
        state: createStarterState('blank', 'Acme', false),
        revision: 1,
        readOnly: false,
        aiBusy: false,
        runtime: 'ready',
        copyEditable: {},
        shipped: {},
        diagnostics: found
      },
      [win]
    );
    expect(snap.diagnostics).toEqual([found[2]]);
    // A POSIX home folder cut short the same way.
    const posix = liveSnapshot(
      {
        state: createStarterState('blank', 'Acme', false),
        revision: 1,
        readOnly: false,
        aiBusy: false,
        runtime: 'ready',
        copyEditable: {},
        shipped: {},
        diagnostics: [{ ...found[1], message: `Home: the heading “See ${HOME}…” is skipped.` }, found[2]]
      },
      [DIR, HOME]
    );
    expect(posix.diagnostics).toEqual([found[2]]);
    // Never a finding that only names a longer folder, or a web address holding the same words.
    const others = [
      at('n4', 'Home: the “/Users/anna” link goes to #plans.'),
      at(JSON.stringify(['n5', 'https://example.org/Users/ann/plans'])),
      at('n6', `Home: see ${HOME.toUpperCase()}-archive.`)
    ];
    expect(
      liveSnapshot(
        {
          state: createStarterState('blank', 'Acme', false),
          revision: 1,
          readOnly: false,
          aiBusy: false,
          runtime: 'ready',
          copyEditable: {},
          shipped: {},
          diagnostics: others
        },
        [DIR, HOME]
      ).diagnostics
    ).toEqual(others);
    // A host folder named as Windows writes it in any case is still found.
    const upper = liveSnapshot(
      {
        state: createStarterState('blank', 'Acme', false),
        revision: 1,
        readOnly: false,
        aiBusy: false,
        runtime: 'ready',
        copyEditable: {},
        shipped: {},
        diagnostics: [{ ...found[1], message: `Home: the heading “NOTES IN C:\\USERS\\ANN…” is skipped.` }]
      },
      [win]
    );
    expect(upper.diagnostics).toEqual([]);
  });

  it('leaves web addresses and other people’s folders as they are', () => {
    const snap = share();
    expect(snap.state.pages[snap.state.site.homePageId].navLabel).toBe(PUBLIC);
    expect(scrubHostPaths('See https://example.org/Users/ann/profile and /Users/anna and /Users/ann.backup', [HOME])).toBe(
      'See https://example.org/Users/ann/profile and /Users/anna and /Users/ann.backup'
    );
  });

  it('finds a host folder at a sentence’s end, in any case, in a file address, and with either slash', () => {
    expect(scrubHostPaths(`Files are in ${HOME}. Or /users/ANN/Desktop! Or file://${DIR}/a.html`, [DIR, HOME])).toBe(
      `Files are in ${P}. Or ${P}/Desktop! Or file://${P}/a.html`
    );
    expect(
      scrubHostPaths('At C:\\Users\\ann\\Sites\\acme and C:/Users/ann/Desktop', ['C:\\Users\\ann\\Sites\\acme', 'C:\\Users\\ann'])
    ).toBe(`At ${P} and ${P}/Desktop`);
  });

  it('never takes a folder too short to tell from ordinary text', () => {
    expect(scrubHostPaths('Visit /ab/c and / here', ['/', '', '/ab'])).toBe('Visit /ab/c and / here');
    // Quoted the way the editor's own messages quote a name.
    expect(scrubHostPaths('Only the host can change “/Volumes/Work/Acme”. Not ‘/Volumes/Work/Acme’ either.', ['/Volumes/Work/Acme'])).toBe(
      `Only the host can change “${P}”. Not ‘${P}’ either.`
    );
  });

  it('leaves the host’s project as it was', () => {
    const state = project();
    const before = JSON.stringify(state);
    share(state);
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('a font family’s licence in a live snapshot (#2329)', () => {
  const font = (id: string, pkg: string, notice: string): AssetRecord => ({
    id,
    name: id,
    file: `static/assets/${id}-1a2b3c4d.woff2`,
    mime: 'font/woff2',
    bytes: 1000,
    hash: `hash-${id}`,
    kind: 'font',
    createdAt: '2026-01-01T00:00:00.000Z',
    font: { family: 'Test JP', weight: '200 900', style: 'normal', category: 'serif' },
    fontSource: { package: pkg, license: 'OFL-1.1', notice, unicodeRange: 'U+3041-30FF' }
  });

  it('is sent once per package, and every file has it again on the guest’s side', () => {
    const state = createStarterState('blank', 'Acme', false);
    const licence = 'Copyright Test JP Authors\n\nSIL Open Font License, Version 1.1\n' + 'x'.repeat(4000);
    for (let i = 0; i < 124; i++) state.assets.assets[`jp${i}`] = font(`jp${i}`, '@fontsource-variable/test-jp@2.0.0', licence);
    state.assets.assets.mono = font('mono', '@fontsource-variable/test-mono@1.0.0', 'Mono licence');
    const snap = liveSnapshot(
      { state, revision: 1, readOnly: false, aiBusy: false, runtime: 'ready', copyEditable: {}, shipped: {}, diagnostics: [] },
      []
    );
    const sent = JSON.parse(JSON.stringify(snap)) as typeof snap;
    // On the wire: one copy of each package's licence.
    expect(JSON.stringify(sent).split('Copyright Test JP Authors')).toHaveLength(2);
    expect(sent.state.assets.assets.mono.fontSource!.notice).toBe('Mono licence');
    const got = withFontNotices(sent);
    for (let i = 0; i < 124; i++) expect(got.state.assets.assets[`jp${i}`].fontSource!.notice).toBe(licence);
    expect(got.state.assets.assets.mono.fontSource!.notice).toBe('Mono licence');
    // The host's own records keep theirs.
    expect(state.assets.assets.jp5.fontSource!.notice).toBe(licence);
  });
});
