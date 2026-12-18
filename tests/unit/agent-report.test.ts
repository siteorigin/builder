import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { describeOps, InspectionLog, inspectionChecks, joinWords, pagesTouched } from '@agent/report';
import { fitInspection, serializeResult } from '@agent/tools';
import { OPERATION_SCHEMAS, type EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { installComponent, makeInstance } from '@engine/install';
import { withPublished } from '@shared/published';
import { P, prop } from '@catalogue/dsl';
import { projectDesign } from './fixtures/packs';

/** A project with a library photo and a second page titled お問い合わせ, as in the original report. */
function project() {
  let state = createStarterState('business', 'Test', false);
  state = applyOperations(state, [
    {
      type: 'asset.add',
      asset: {
        id: 'as_office',
        name: 'Office photo',
        file: 'static/assets/office-1a2b3c4d.jpg',
        mime: 'image/jpeg',
        bytes: 1000,
        width: 1600,
        height: 900,
        hash: 'h',
        kind: 'image',
        createdAt: '2026-01-01T00:00:00Z',
        altSuggestion: 'A bright office'
      }
    },
    { type: 'page.create', title: 'お問い合わせ', route: '/inquiries/' }
  ]).state;
  const pageId = Object.values(state.pages).find((p) => p.title === 'お問い合わせ')!.id;
  return { state, pageId, owner: { kind: 'page' as const, id: pageId } };
}

/** Apply `ops` one step at a time, as a run does, and describe them against the state before the first. */
function run(start: ProjectState, steps: Array<(s: ProjectState, results: unknown[]) => EditOperation[]>) {
  let state = start;
  const ops: EditOperation[] = [];
  const results: unknown[] = [];
  for (const step of steps) {
    const batch = step(state, results);
    const r = applyOperations(state, batch);
    state = r.state;
    ops.push(...batch);
    results.push(...r.results);
  }
  return { after: state, changes: describeOps(ops, start, state, results) };
}

const RAW = new RegExp(`\\b(${Object.keys(OPERATION_SCHEMAS).join('|').replace(/\./g, '\\.')})\\b`);

describe('change descriptions', () => {
  it('counts table cell edits and column renames instead of repeating "a cell" (#3987)', () => {
    const { state } = project();
    const home = { kind: 'page' as const, id: state.site.homePageId };
    const s = structuredClone(state);
    const table = makeInstance(s.components[installComponent(s, 'data.table')]);
    s.pages[home.id].nodes[table.id] = table;
    s.pages[home.id].rootIds.push(table.id);
    const def = s.components[(table as InstanceNode).definitionId];
    const prop = Object.keys(def.properties).find((k) => def.properties[k].type === 'table')!;
    const value = ((table as InstanceNode).props[prop] ?? def.properties[prop].default) as {
      rows: Array<{ id: string }>;
      columns: Array<{ id: string }>;
    };
    const cell = (c: number, text: string): EditOperation => ({
      type: 'instance.editTable',
      owner: home,
      nodeId: table.id,
      prop,
      action: 'setCell',
      rowId: value.rows[0].id,
      columnId: value.columns[c].id,
      value: text
    });
    const rename = (c: number): EditOperation => ({
      type: 'instance.editTable',
      owner: home,
      nodeId: table.id,
      prop,
      action: 'renameColumn',
      columnId: value.columns[c].id,
      value: 'Renamed'
    });
    const labels = (ops: EditOperation[]) => run(s, [() => ops]).changes.map((c) => c.label);
    expect(labels([cell(0, 'One')])).toEqual([expect.stringMatching(/^Changed a cell in the .+ of .+ on Home$/)]);
    expect(labels([cell(0, 'One'), cell(1, 'Two')])).toEqual([expect.stringMatching(/^Changed 2 cells in the .+ of .+ on Home$/)]);
    expect(labels([rename(0)])).toEqual([expect.stringMatching(/^Renamed a column in the .+ of .+ on Home$/)]);
    expect(labels([rename(0), rename(1)])).toEqual([expect.stringMatching(/^Renamed 2 columns in the .+ of .+ on Home$/)]);
    // A cell edit and a rename stay separate entries, and an ignored `mode` doesn't split cell edits.
    expect(labels([cell(0, 'One'), rename(0)])).toHaveLength(2);
    expect(labels([cell(0, 'One'), { ...cell(1, 'Two'), mode: 'append' } as EditOperation])).toEqual([
      expect.stringMatching(/^Changed 2 cells /)
    ]);
  });

  it('names both address changes, the address kept working and the menu links to check when a page becomes Home (#37)', () => {
    // Exported before: its old address is kept working (#890).
    const made = createStarterState('business', 'Test', false);
    const start = { ...made, published: withPublished(undefined, made) };
    const about = Object.values(start.pages).find((p) => p.title === 'About')!.id;
    const { changes } = run(start, [() => [{ type: 'page.setHome', pageId: about }]]);
    expect(changes).toHaveLength(1);
    expect(changes[0].label).toBe(
      'Made About the home page: “About” moved from /about/ to / and “Home” moved from / to /home/. /about/ still works and sends visitors to “About”. Check the header and footer links “Home” and “About”: they keep their words and go to the new addresses.'
    );
    expect(changes[0].label).not.toMatch(RAW);
    const declined = run(start, [() => [{ type: 'page.setHome', pageId: about, keepOldAddress: false }]]).changes[0].label;
    expect(declined).not.toContain('still works');
    // A page given the address later in the run takes it over: the report does not promise the redirect.
    const claimed = run(start, [
      () => [{ type: 'page.setHome', pageId: about }],
      () => [{ type: 'page.create', title: 'Team', route: '/about/' }]
    ]).changes[0].label;
    expect(claimed).toContain('“About” moved from /about/ to /');
    expect(claimed).not.toContain('still works');
    // Each promotion is described by its own moves, not by where the pages ended up after the run.
    const twice = run(start, [
      () => [{ type: 'page.setHome', pageId: about }],
      () => [{ type: 'page.setHome', pageId: start.site.homePageId }]
    ]).changes.map((c) => c.label);
    // /about/ was About's again by the end, so the first promotion no longer claims it still sends visitors on.
    expect(twice[0]).toBe(
      'Made About the home page: “About” moved from /about/ to / and “Home” moved from / to /home/. Check the header and footer links “Home” and “About”: they keep their words and go to the new addresses.'
    );
    // /home/ was Home's address only within the run, never exported, so nothing is kept there (#890).
    expect(twice[1]).toMatch(
      /^Made Home the home page: “Home” moved from \/home\/ to \/ and “About” moved from \/ to \/about\/\. Check the header and footer links/
    );
    expect(twice[1]).not.toContain('still works');
  });

  it('describes an image inserted and given a photo and alt text in the same request, linked to the image', () => {
    const { state, pageId, owner } = project();
    const { changes } = run(state, [
      () => [{ type: 'node.insert', owner, primitive: 'image', index: 1 }],
      (_s, results) => [
        {
          type: 'node.setContent',
          owner,
          nodeId: (results[0] as { nodeId: string }).nodeId,
          field: 'image',
          value: { assetId: 'as_office', alt: 'Our office in the morning' }
        }
      ]
    ]);
    const imageId = changes[0].nodeId;
    expect(imageId).toBeTruthy();
    expect(changes.map((c) => c.label)).toEqual([
      'Added image to お問い合わせ',
      'Set the image (“Office photo”) and alt text of Image on お問い合わせ'
    ]);
    for (const c of changes) {
      expect(c).toMatchObject({ pageId, nodeId: imageId, owner });
      expect(c.label).not.toMatch(RAW);
    }
    // The raw operation names stay available as technical detail.
    expect(changes.map((c) => c.operations)).toEqual([['node.insert'], ['node.setContent']]);
  });

  it('names only what changed on an existing image, and merges several edits to one element', () => {
    const { state, owner } = project();
    const placed = run(state, [
      () => [{ type: 'node.insert', owner, primitive: 'image' }],
      (_s, r) => [{ type: 'node.setContent', owner, nodeId: (r[0] as { nodeId: string }).nodeId, field: 'image', value: 'as_office' }]
    ]).after;
    const imageId = Object.values(placed.pages[owner.id].nodes).find((n) => n.kind === 'image')!.id;
    const { changes } = run(placed, [
      () => [{ type: 'node.setContent', owner, nodeId: imageId, field: 'image', value: { assetId: 'as_office', alt: 'New words' } }],
      () => [
        { type: 'node.setStyle', owner, nodeId: imageId, scope: 'base', property: 'radius', value: '0' },
        { type: 'node.setStyle', owner, nodeId: imageId, scope: 'phone', property: 'width', value: '100%' }
      ]
    ]);
    expect(changes.map((c) => c.label)).toEqual([
      'Changed the alt text of Image on お問い合わせ',
      'Changed the corner radius and width (phone) of Image on お問い合わせ'
    ]);
    expect(changes[1].operations).toEqual(['node.setStyle']);
  });

  it('names search engine verification and integrations among the site settings a turn changed', () => {
    const { state } = project();
    const { changes } = run(state, [
      () => [
        {
          type: 'site.update',
          verification: { google: 'gH3kQ9rT2vXw7yZ1aB4cD5eF6gH7iJ8kL9mN0pQ1rS2' },
          integrations: { fathom: { siteId: 'ABCDEFGH' } }
        }
      ]
    ]);
    // Each in its own entry, opening its own section of Site styles.
    expect(changes.map((c) => [c.label, c.view])).toEqual([
      ['Changed the site integrations', { kind: 'siteSettings', group: 'code', section: 'site-integrations' }],
      ['Changed the site search engine verification', { kind: 'siteSettings', group: 'visibility', section: 'site-verification' }]
    ]);
    // Each named only when it changed.
    expect(
      run(state, [() => [{ type: 'site.update', verification: { bing: '0123456789ABCDEF0123456789ABCDEF' } }]]).changes.map((c) => c.label)
    ).toEqual(['Changed the site search engine verification']);
    expect(run(state, [() => [{ type: 'site.update', integrations: { fathom: null } }]]).changes.map((c) => c.label)).toEqual([
      'Changed the site integrations'
    ]);
  });

  it('reports the changed link without listing the unchanged properties echoed in the same section write', () => {
    const { state, pageId } = project();
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    const nodeId = state.pages[owner.id].rootIds[0];
    const hero = state.pages[owner.id].nodes[nodeId] as InstanceNode;
    const { changes, after } = run(state, [
      () => [
        { type: 'instance.setProp', owner, nodeId, prop: 'heading', value: hero.props.heading },
        { type: 'instance.setProp', owner, nodeId, prop: 'primaryLabel', value: hero.props.primaryLabel },
        { type: 'instance.setProp', owner, nodeId, prop: 'primaryLink', value: { type: 'page', target: pageId } }
      ]
    ]);
    expect(changes.map((c) => c.label)).toEqual(['Changed the primary button link of Split hero on Home']);
    expect(changes[0]).toMatchObject({ pageId: owner.id, nodeId, operations: ['instance.setProp'] });
    const updated = after.pages[owner.id].nodes[nodeId] as InstanceNode;
    const again = run(after, [
      () => [{ type: 'instance.setProp', owner, nodeId, prop: 'primaryLink', value: structuredClone(updated.props.primaryLink) }]
    ]);
    expect(again.changes).toEqual([]);
  });

  it('describes properties by their labels, and shared header edits with a link to the element', () => {
    const { state } = project();
    const header = { kind: 'shell' as const, id: 'header' };
    const nav = state.site.shell.header.rootIds[0];
    const hero = state.pages[state.site.homePageId].rootIds[0];
    const home = { kind: 'page' as const, id: state.site.homePageId };
    const { changes } = run(state, [
      () => [
        { type: 'instance.listInsert', owner: header, nodeId: nav, prop: 'links', item: { label: 'Contact', link: '/contact/' } },
        { type: 'instance.listInsert', owner: header, nodeId: nav, prop: 'links', item: { label: 'About', link: '/about/' } },
        { type: 'instance.setProp', owner: home, nodeId: hero, prop: 'heading', value: 'Hello' },
        { type: 'instance.setProp', owner: home, nodeId: hero, prop: 'image', value: 'as_office' },
        { type: 'token.set', tokenId: 'color.brand', value: '#123456' },
        { type: 'site.update', name: 'New name', language: 'en' },
        { type: 'page.update', pageId: home.id, seoTitle: 'Welcome' }
      ]
    ]);
    const labels = changes.map((c) => c.label);
    // Two links added to the menu are one entry that counts them, named by the property's label.
    expect(labels[0]).toMatch(/^Added 2 items to the navigation of .+ on the shared header$/);
    expect(changes[0]).toMatchObject({ owner: header, nodeId: nav });
    expect(changes[0].pageId).toBeUndefined();
    // Both property edits of the hero are one entry; the image names the photo and the alt text it brought.
    expect(labels[1]).toBe('Changed the heading, image (“Office photo”) and alt text of Split hero on Home');
    expect(changes[1]).toMatchObject({ pageId: home.id, nodeId: hero });
    expect(labels[2]).toMatch(/^Changed the site style “.+”$/);
    expect(labels[3]).toBe('Changed the site name and language');
    expect(labels[4]).toBe('Changed the search title of page Home');
    for (const l of labels) expect(l).not.toMatch(RAW);
  });

  it('reports only page settings that actually changed on page.update (#2901)', () => {
    const { state, pageId } = project();
    // Unchanged defaults on an existing page produce no change entry at all.
    const noop = run(state, [
      () => [
        {
          type: 'page.update',
          pageId,
          navLabel: '',
          seoTitle: '',
          description: '',
          noindex: false,
          searchHidden: false,
          draft: false,
          showHeader: true,
          showFooter: true,
          preferStaticHtml: 'auto',
          socialImage: null,
          canonical: '',
          language: '',
          linkTranslationTo: null,
          structuredData: { type: 'WebPage' }
        }
      ]
    ]);
    expect(noop.changes).toEqual([]);

    // Mixed unchanged and changed fields report only the field that changed.
    const mixed = run(state, [
      () => [
        {
          type: 'page.update',
          pageId,
          navLabel: '',
          seoTitle: '',
          description: 'How to reach our studio.',
          noindex: false,
          showHeader: true,
          showFooter: true
        }
      ]
    ]);
    expect(mixed.changes.map((c) => c.label)).toEqual(['Changed the description of page お問い合わせ']);

    // Newly created page followed by page.update: unchanged defaults are skipped, real settings are reported.
    const createdNoop = run(state, [
      () => [
        { type: 'page.create', pageId: 'pg_services', title: 'Services', route: '/services/' },
        {
          type: 'page.update',
          pageId: 'pg_services',
          navLabel: '',
          description: '',
          showHeader: true,
          showFooter: true,
          draft: false,
          structuredData: { type: 'WebPage' }
        }
      ]
    ]);
    expect(createdNoop.changes.map((c) => c.label)).toEqual(['Added page “Services” (/services/)']);

    const createdChanged = run(state, [
      () => [
        { type: 'page.create', pageId: 'pg_services', title: 'Services', route: '/services/' },
        {
          type: 'page.update',
          pageId: 'pg_services',
          navLabel: '',
          description: 'What we build.',
          showHeader: false,
          showFooter: true,
          language: 'fr',
          linkTranslationTo: pageId
        }
      ]
    ]);
    expect(createdChanged.changes.map((c) => c.label)).toEqual([
      'Added page “Services” (/services/)',
      'Changed the description, shared header, language and translations of page Services'
    ]);

    // Duplicated page inherits source settings, including changes made earlier in the same run.
    const dupSameRunNoop = run(state, [
      () => [{ type: 'page.update', pageId, showHeader: false, description: 'Same run' }],
      () => [{ type: 'page.duplicate', pageId }],
      (_s, results) => {
        const copyId = (results[1] as { pageId: string }).pageId;
        return [{ type: 'page.update', pageId: copyId, showHeader: false, description: 'Same run' }];
      }
    ]);
    expect(dupSameRunNoop.changes.map((c) => c.label)).toEqual([
      'Changed the description and shared header of page お問い合わせ',
      'Duplicated page お問い合わせ'
    ]);

    const dupSameRunChanged = run(state, [
      () => [{ type: 'page.update', pageId, showHeader: false, description: 'Same run' }],
      () => [{ type: 'page.duplicate', pageId }],
      (_s, results) => {
        const copyId = (results[1] as { pageId: string }).pageId;
        return [{ type: 'page.update', pageId: copyId, showHeader: true, description: 'Same run' }];
      }
    ]);
    expect(dupSameRunChanged.changes.map((c) => c.label)).toEqual([
      'Changed the description and shared header of page お問い合わせ',
      'Duplicated page お問い合わせ',
      'Changed the shared header of page お問い合わせ copy'
    ]);

    // Descendant moves omit reverted addresses and removed children, and do not add route to a child's description edit.
    const treeBase = applyOperations(state, [
      { type: 'page.create', pageId: 'pg_parent', title: 'Work', route: '/work/' },
      { type: 'page.create', pageId: 'pg_child1', title: 'Houses', route: '/work/houses/' },
      { type: 'page.create', pageId: 'pg_child2', title: 'Studios', route: '/work/studios/' }
    ]).state;
    const revertedMove = run(treeBase, [
      () => [{ type: 'page.update', pageId: 'pg_parent', route: '/projects/' }],
      () => [{ type: 'page.update', pageId: 'pg_parent', route: '/work/' }]
    ]);
    expect(revertedMove.changes).toEqual([]);

    const moveAndRemove = run(treeBase, [
      () => [{ type: 'page.update', pageId: 'pg_parent', route: '/projects/' }],
      () => [{ type: 'page.remove', pageId: 'pg_child2' }],
      () => [{ type: 'page.update', pageId: 'pg_child1', description: 'Residential projects.' }]
    ]);
    expect(moveAndRemove.changes.map((c) => c.label)).toEqual([
      'Changed the address of page Work',
      'Moved Houses (now /projects/houses/) with it',
      'Removed page “Studios”',
      'Changed the description of page Houses'
    ]);

    // Replacement blank Home created by page.remove({ newHome: true }) starts with showHeader: true.
    const homeId = state.site.homePageId;
    const replacedHome = run(state, [
      () => [{ type: 'page.remove', pageId: homeId, newHome: true }],
      (_s, results) => {
        const blankId = (results[0] as { newHomePageId: string }).newHomePageId;
        return [{ type: 'page.update', pageId: blankId, showHeader: true, showFooter: true }];
      }
    ]);
    expect(replacedHome.changes.map((c) => c.label)).toEqual(['Removed page “Home”, leaving a new blank Home page at /']);

    // Repeated edits deduplicate the field, a reverted edit reports nothing, and a later removal drops the settings row.
    const repeated = run(state, [
      () => [{ type: 'page.update', pageId, title: 'First' }],
      () => [{ type: 'page.update', pageId, title: 'Second' }]
    ]);
    expect(repeated.changes.map((c) => c.label)).toEqual(['Changed the title of page Second']);

    const reverted = run(state, [
      () => [{ type: 'page.update', pageId, seoTitle: 'Temporary' }],
      () => [{ type: 'page.update', pageId, seoTitle: '' }]
    ]);
    expect(reverted.changes).toEqual([]);

    const removed = run(state, [
      () => [{ type: 'page.update', pageId, description: 'Before removal' }],
      () => [{ type: 'page.remove', pageId }]
    ]);
    expect(removed.changes.map((c) => c.label)).toEqual(['Removed page “お問い合わせ”']);

    // Internal-only page.update fields (translationUpToDate, importedFrom) apply silently with no generic settings row.
    const withReview = structuredClone(state);
    withReview.pages[pageId].translationReview = { [homeId]: 'pending' };
    const importId = `pg_wp${'a'.repeat(24)}`;
    const internalOnly = run(withReview, [
      () => [{ type: 'page.update', pageId, translationUpToDate: true }],
      () => [{ type: 'page.update', pageId, importedFrom: importId }]
    ]);
    expect(internalOnly.changes).toEqual([]);
    expect(internalOnly.after.pages[pageId].translationReview).toBeUndefined();
    expect(internalOnly.after.pages[pageId].importedFrom).toBe(importId);
  });

  it('says “site” once when the search service changes, alone or with other settings (#2044)', () => {
    const { state } = project();
    const labels = (op: EditOperation) => run(state, [() => [op]]).changes.map((c) => c.label);
    expect(labels({ type: 'site.update', search: { provider: 'searchsocket' } })).toEqual(['Changed the site search service']);
    expect(labels({ type: 'site.update', search: null })).toEqual(['Changed the site search service']);
    // With other settings, each section of Site styles is its own entry (#2046), and each still says “site” once.
    expect(labels({ type: 'site.update', name: 'New name', language: 'en', search: null })).toEqual([
      'Changed the site name and language',
      'Changed the site search service'
    ]);
  });

  it('says a dark site’s colors were kept as its dark palette, and opens the light colors made from them (#5771)', () => {
    const { state } = project();
    const dark = run(state, [() => [{ type: 'token.set', tokenId: 'color.background', value: '#111614' }]]).after;
    const { changes } = run(dark, [() => [{ type: 'token.setColorScheme', mode: 'toggle', lightFromDark: true }]]);
    expect(changes.map((c) => [c.label, c.view])).toEqual([
      [
        "Kept the site's colors as its dark palette and made light colors from them, with a Light/Dark switch in the header",
        { kind: 'siteStyles', section: 'tok-color' }
      ]
    ]);
  });

  it('links site styles, site settings, redirects, library files and the brief to where each is seen (#2046)', () => {
    const { state } = project();
    const { changes, after } = run(state, [
      () => [
        { type: 'token.setColorScheme', mode: 'system' },
        { type: 'token.set', tokenId: 'color.brand', value: '#123456' },
        { type: 'token.set', tokenId: 'color.background', value: '#101010', scheme: 'dark' },
        { type: 'token.set', tokenId: 'font.body', value: null },
        { type: 'token.set', tokenId: 'text.h1', value: null },
        { type: 'token.set', tokenId: 'space.md', value: null },
        { type: 'token.set', tokenId: 'radius.button', value: null },
        { type: 'token.create', group: 'color', label: 'Sky', value: '#00aaff' },
        { type: 'token.create', group: 'space', label: 'Gap', value: '3rem' }
      ],
      (_s, results): EditOperation[] => {
        const [sky, gap] = results.slice(-2).map((r) => (r as { tokenId: string }).tokenId);
        return [
          { type: 'token.rename', tokenId: sky, label: 'Sea' },
          { type: 'token.remove', tokenId: gap },
          {
            type: 'site.update',
            name: 'New name',
            language: 'en',
            llmsTxt: false,
            crawlerPolicy: { preset: 'block-ai-training' },
            search: { scrollToText: false },
            visitorText: { language: 'en', text: { notFoundHeading: 'Lost?' } },
            globalCss: 'body { margin: 0 }',
            headerMenuOrder: 'follow'
          },
          { type: 'redirect.add', from: '/old/', to: '/' },
          { type: 'redirect.remove', from: '/old/' },
          { type: 'token.replace', tokenId: sky, withTokenId: 'color.accent' },
          { type: 'asset.update', assetId: 'as_office', name: 'Office' },
          { type: 'brief.update', description: 'A firm of architects' },
          { type: 'token.setMotion', motion: { entrance: 'lift', speed: 'brisk' } }
        ];
      }
    ]);
    const viewOf = (label: RegExp) => {
      const c = changes.find((x) => label.test(x.label));
      expect(c, `a change saying ${label}`).toBeDefined();
      return c!.view;
    };
    expect(viewOf(/^Gave the site a dark palette/)).toEqual({ kind: 'siteStyles', section: 'tok-color', scheme: 'dark' });
    expect(viewOf(/^Changed the site style “Brand”$/)).toEqual({ kind: 'siteStyles', section: 'tok-color', tokenId: 'color.brand' });
    expect(viewOf(/^Changed the dark palette's/)).toEqual({
      kind: 'siteStyles',
      section: 'tok-color',
      tokenId: 'color.background',
      scheme: 'dark'
    });
    expect(viewOf(/^Set the site's default section entrance/)).toEqual({ kind: 'siteStyles', section: 'tok-motion' });
    // Each style at the section it is edited in: fonts in Basics, the theme's button corners in Buttons.
    const reset = changes.filter((c) => c.label.startsWith('Reset the site style')).map((c) => c.view);
    expect(reset).toEqual([
      { kind: 'siteStyles', section: 'tok-basics', tokenId: 'font.body' },
      { kind: 'siteStyles', section: 'tok-text', tokenId: 'text.h1' },
      { kind: 'siteStyles', section: 'tok-layout', tokenId: 'space.md' },
      { kind: 'siteStyles', section: 'tok-buttons', tokenId: 'radius.button' }
    ]);
    // A style made in the run is linked by the ID it was given; one removed since opens the author's own styles.
    const sky = viewOf(/^Added the site style “Sky”$/);
    expect(sky).toMatchObject({ kind: 'siteStyles', section: 'tok-color', tokenId: expect.any(String) });
    // A name is edited in the author's own styles.
    expect(viewOf(/^Renamed the site style .+ to “Sea”$/)).toEqual({ ...sky, section: 'tok-custom' });
    expect(viewOf(/^Replaced the site style .+ with “Accent”$/)).toEqual({
      kind: 'siteStyles',
      section: 'tok-color',
      tokenId: 'color.accent'
    });
    expect(viewOf(/^Added the site style “Gap”$/)).toEqual({ kind: 'siteStyles', section: 'tok-custom', tokenId: expect.any(String) });
    expect(viewOf(/^Removed the site style /)).toEqual({ kind: 'siteStyles', section: 'tok-custom' });
    // Site details is one entry, in Site settings at the first field changed (#2894); the other site settings one entry
    // for each section of Site styles they are in; the header menu order has none.
    expect(viewOf(/^Changed the site name and language$/)).toEqual({ kind: 'siteSettings', group: 'details', field: 'name' });
    expect(viewOf(/^Changed the site llms\.txt$/)).toEqual({ kind: 'siteSettings', group: 'visibility', section: 'site-agents' });
    expect(after.site.crawlerPolicy).toMatchObject({ preset: 'block-ai-training' });
    expect(viewOf(/^Changed the site crawler policy$/)).toEqual({ kind: 'siteSettings', group: 'visibility', section: 'site-crawlers' });
    expect(viewOf(/^Changed the site search service$/)).toEqual({ kind: 'siteSettings', group: 'search', section: 'site-search' });
    // The not-found wording is edited under Not-found page.
    expect(viewOf(/^Changed the site visitor text$/)).toEqual({ kind: 'siteSettings', group: 'text', section: 'site-not-found' });
    expect(viewOf(/^Changed the site custom CSS$/)).toEqual({ kind: 'siteSettings', group: 'code', section: 'site-code' });
    expect(viewOf(/^Changed the site header menu order$/)).toBeUndefined();
    expect(viewOf(/^Added a redirect from \/old\/ to \/$/)).toEqual({
      kind: 'siteSettings',
      group: 'redirects',
      section: 'site-redirects'
    });
    expect(viewOf(/^Removed the redirect from \/old\/$/)).toEqual({ kind: 'siteSettings', group: 'redirects', section: 'site-redirects' });
    expect(viewOf(/^Changed the details of “Office” in the library$/)).toEqual({ kind: 'assets', assetId: 'as_office' });
    // At its field in Site settings' Project group (#2897): the summary here.
    expect(viewOf(/^Changed the project brief$/)).toEqual({ kind: 'brief', field: 'description' });
  });

  it('links a change to the working notes, or to the handover note, to its own field (#2897)', () => {
    const { state } = project();
    const { changes } = run(state, [
      () => [{ type: 'brief.update', notes: 'Prefers short headings.' }],
      () => [{ type: 'handover.update', note: 'Hi Ana!' }]
    ]);
    expect(changes.map((c) => [c.label, c.view])).toEqual([
      ['Changed the project brief', { kind: 'brief', field: 'notes' }],
      ['Changed the handover note', { kind: 'brief', field: 'handover' }]
    ]);
  });

  it('links library files added, replaced and removed to Assets (#2046)', () => {
    const { state } = project();
    const photo = { ...state.assets.assets.as_office, id: 'as_new', name: 'New photo', file: 'static/assets/new-1a2b3c4e.jpg', hash: 'h2' };
    const { changes } = run(state, [
      () => [
        { type: 'asset.add', asset: photo },
        { type: 'asset.replace', assetId: 'as_office', withAssetId: 'as_new' },
        { type: 'asset.remove', assetId: 'as_office' }
      ]
    ]);
    expect(changes.map((c) => c.view)).toEqual([
      { kind: 'assets', assetId: 'as_new' },
      { kind: 'assets', assetId: 'as_new' },
      { kind: 'assets' }
    ]);
  });

  it('links a cropped or turned library image to it in Assets', () => {
    const { state } = project();
    const office = state.assets.assets.as_office;
    const edit = (e: { rotate: 90 } | null): EditOperation => ({
      type: 'asset.edit',
      assetId: 'as_office',
      edit: e,
      file: office.file,
      mime: 'image/jpeg',
      bytes: 800,
      hash: '2'.repeat(64),
      width: 200,
      height: 100
    });
    const changes = describeOps([edit({ rotate: 90 }), edit(null)], state, state, [{}, {}]);
    expect(changes.map((c) => [c.label, c.view])).toEqual([
      ['Cropped or turned “Office photo”', { kind: 'assets', assetId: 'as_office' }],
      ['Showed “Office photo” as it was before it was cropped or turned', { kind: 'assets', assetId: 'as_office' }]
    ]);
  });

  it('names the shared header once when the edit is to the header itself', () => {
    const { state } = project();
    const header = { kind: 'shell' as const, id: 'header' };
    const nav = state.site.shell.header.rootIds[0];
    const value = 'Request a quote';
    expect((state.site.shell.header.nodes[nav] as InstanceNode).props.ctaLabel).not.toBe(value);
    const { changes, after } = run(state, [() => [{ type: 'instance.setProp', owner: header, nodeId: nav, prop: 'ctaLabel', value }]]);
    expect((after.site.shell.header.nodes[nav] as InstanceNode).props.ctaLabel).toBe(value);
    // Not "… of Header on the shared header": the element is the header.
    expect(changes[0].label).toMatch(/^Changed the .+ of the shared header$/);
    expect(changes[0]).toMatchObject({ owner: header, nodeId: nav });
  });

  it('says which design a section changed to, naming the content it dropped (#374)', () => {
    const { state } = project();
    const home = { kind: 'page' as const, id: state.site.homePageId };
    const hero = state.pages[home.id].rootIds[0];
    const { changes } = run(state, [
      () => [{ type: 'instance.setProp', owner: home, nodeId: hero, prop: 'image', value: 'as_office' }],
      () => [{ type: 'instance.swapComponent', owner: home, nodeId: hero, componentId: 'hero.centered', allowDrops: true }]
    ]);
    expect(changes.at(-1)).toMatchObject({
      label: 'Changed Split hero on Home to “Centered hero”, dropping “Image”',
      pageId: home.id,
      nodeId: hero
    });
    for (const c of changes) expect(c.label).not.toMatch(RAW);
    // Each change names the design it left, though an earlier one in the run chose it.
    const twice = run(state, [
      () => [{ type: 'instance.swapComponent', owner: home, nodeId: hero, componentId: 'hero.centered', allowDrops: true }],
      () => [{ type: 'instance.swapComponent', owner: home, nodeId: hero, componentId: 'intro.page', allowDrops: true }]
    ]);
    expect(twice.changes.map((c) => c.label)).toEqual([
      'Changed Split hero on Home to “Centered hero”',
      'Changed Centered hero on Home to “Page introduction”, dropping “Primary button label”, “Primary button link”, “Secondary button label”, “Secondary button link” and “Note”'
    ]);
    expect((twice.after.pages[home.id].nodes[hero] as { definitionId: string }).definitionId).toBe('foundation.intro.page');
  });

  it('keeps one entry per element when two elements have the same name, and links a copy to the copy', () => {
    const { state, pageId, owner } = project();
    const home = { kind: 'page' as const, id: state.site.homePageId };
    const hero = state.pages[home.id].rootIds[0];
    const { changes, after } = run(state, [
      () => [
        { type: 'node.insert', owner, primitive: 'image' },
        { type: 'node.insert', owner, primitive: 'image' }
      ],
      (_s, r) => [
        { type: 'node.setContent', owner, nodeId: (r[0] as { nodeId: string }).nodeId, field: 'image', value: 'as_office' },
        { type: 'node.setContent', owner, nodeId: (r[1] as { nodeId: string }).nodeId, field: 'image', value: 'as_office' },
        { type: 'node.copy', owner: home, nodeId: hero, toOwner: owner }
      ]
    ]);
    const sets = changes.filter((c) => c.operations?.includes('node.setContent'));
    expect(sets).toHaveLength(2);
    expect(new Set(sets.map((c) => c.nodeId)).size).toBe(2);
    const copy = changes.find((c) => c.operations?.includes('node.copy'))!;
    expect(copy.label).toMatch(/^Copied .+ from Home to お問い合わせ$/);
    expect(copy.pageId).toBe(pageId);
    // The link goes to the new copy: the page's newest section, built from the same component as the hero.
    const copied = after.pages[pageId].nodes[copy.nodeId!];
    expect(copy.nodeId).not.toBe(hero);
    expect(state.pages[pageId].nodes[copy.nodeId!]).toBeUndefined();
    expect(copied).toMatchObject({
      kind: 'instance',
      definitionId: (state.pages[home.id].nodes[hero] as { definitionId: string }).definitionId
    });
  });

  it('names a component part in a style edit, so two parts are two details', () => {
    const { state } = project();
    const home = { kind: 'page' as const, id: state.site.homePageId };
    const hero = state.pages[home.id].rootIds[0];
    const def = state.components[(state.pages[home.id].nodes[hero] as { definitionId: string }).definitionId];
    const parts = Object.entries(def.parts)
      .filter(([id]) => id !== 'root')
      .slice(0, 2);
    expect(parts).toHaveLength(2);
    const { changes } = run(state, [
      () =>
        parts.map(([partId]) => ({
          type: 'node.setStyle' as const,
          owner: home,
          nodeId: hero,
          partId,
          scope: 'base' as const,
          property: 'paddingBlock',
          value: '1rem'
        }))
    ]);
    expect(changes).toHaveLength(1);
    for (const [, part] of parts) expect(changes[0].label).toContain(part.label.toLowerCase());
  });

  it('reads an image bound to a component property from the property, so an alt-only edit says only that', () => {
    let { state } = project();
    // A hero of the project's own, built in the editor, whose image node shows the "image" property.
    const def = projectDesign(state, {
      componentId: 'project.my-hero',
      name: 'My hero',
      properties: { image: P.image('Image') },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      build: (b) => b.el('root', 'section', {}, [b.image('picture', prop('image'))])
    });
    state = applyOperations(state, [
      {
        type: 'component.setPropSchema',
        definitionId: def.id,
        prop: 'image',
        schema: { ...def.properties.image, default: { assetId: 'as_office', alt: 'Old words' } }
      }
    ]).state;
    const owner = { kind: 'component' as const, id: def.id };
    const image = Object.values(state.components[def.id].tree!.nodes).find((n) => n.kind === 'image')!;
    const { changes } = run(state, [
      () => [{ type: 'node.setContent', owner, nodeId: image.id, field: 'image', value: { assetId: 'as_office', alt: 'New words' } }]
    ]);
    expect(changes.map((c) => c.label)).toEqual(['Changed the alt text of Image on the “My hero” component']);
    expect(changes[0]).toMatchObject({ owner, definitionId: def.id, nodeId: image.id });
  });

  it('joins words the way a sentence does', () => {
    expect(joinWords([])).toBe('');
    expect(joinWords(['a'])).toBe('a');
    expect(joinWords(['a', 'b'])).toBe('a and b');
    expect(joinWords(['a', 'b', 'c'])).toBe('a, b and c');
  });

  it('names the properties a source update renames', () => {
    const start = createStarterState('business', 'Test', false);
    const created = applyOperations(start, [
      { type: 'component.createCode', name: 'Note', source: '<p>x</p>\n', properties: { label: { type: 'string', label: 'Label' } } }
    ]);
    const definitionId = created.results[0].definitionId as string;
    const update = (renames?: Array<{ from: string; to: string }>): EditOperation => ({
      type: 'component.updateSource',
      definitionId,
      source: '<p>y</p>\n',
      properties: { caption: { type: 'string', label: 'Caption' } },
      ...(renames ? { renames } : {})
    });
    expect(run(created.state, [() => [update([{ from: 'label', to: 'caption' }])]]).changes[0].label).toBe(
      'Updated the code of the “Note” component and renamed “label” to “caption”'
    );
    expect(run(created.state, [() => [update()]]).changes[0].label).toBe('Updated the code of the “Note” component');
  });
});

describe('check results', () => {
  const ok = (images?: object, issues: object[] = []) => ({
    pageId: 'p',
    viewport: 'phone',
    report: { issues, ...(images ? { images } : {}) }
  });

  it('reports image loading next to layout fit, and an inspection that failed as unchecked', () => {
    expect(inspectionChecks(true, ok({ total: 2, loaded: 2, failed: 0, unverified: 0 }))).toEqual([
      { status: 'pass', text: 'Fits the screen at phone width.' },
      { status: 'pass', text: 'All 2 images load at phone width.' }
    ]);
    expect(inspectionChecks(true, ok({ total: 2, loaded: 1, failed: 1, unverified: 0, failedFiles: ['missing.jpg'] }))[1]).toEqual({
      status: 'issue',
      text: 'An image failed to load at phone width (missing.jpg).'
    });
    expect(inspectionChecks(true, ok({ total: 1, loaded: 0, failed: 0, unverified: 1 }))[1]).toEqual({
      status: 'unverified',
      text: "Couldn't confirm that an image loaded at phone width."
    });
    expect(inspectionChecks(true, ok({ total: 3, loaded: 1, failed: 1, unverified: 1, failedFiles: ['gone.jpg'] }))[1]).toEqual({
      status: 'issue',
      text: 'An image failed to load at phone width (gone.jpg). 1 other could not be checked.'
    });
    // The measured widths decide fit even when the capped issue list kept no overflow entry.
    const wide = {
      pageId: 'p',
      viewport: 'phone',
      report: { issues: Array(40).fill({ kind: 'broken-image' }), documentWidth: 600, viewportWidth: 390 }
    };
    expect(inspectionChecks(true, wide)[0]).toEqual({ status: 'issue', text: 'Content is wider than the screen at phone width.' });
    // A pixel of rounding is not overflow.
    expect(inspectionChecks(true, { ...wide, report: { issues: [], documentWidth: 391, viewportWidth: 390 } })[0].status).toBe('pass');
    // Reports from before images were counted still surface a broken image.
    expect(inspectionChecks(true, ok(undefined, [{ kind: 'broken-image', message: 'x' }]))[1]).toMatchObject({ status: 'issue' });
    // No images: no image line, and no pass claimed for images that are not there.
    expect(inspectionChecks(true, ok({ total: 0, loaded: 0, failed: 0, unverified: 0 }))).toHaveLength(1);
    expect(inspectionChecks(false, { viewport: 'tablet', error: 'VALIDATION_FAILED' })).toEqual([
      { status: 'unverified', text: "Couldn't check the layout at tablet width." }
    ]);
  });

  it('puts the script errors a page reported on the card, whatever its layout measured (#742)', () => {
    const withErrors = (runtimeErrors: unknown[]) => ({ pageId: 'p', viewport: 'phone', report: { issues: [], runtimeErrors } });
    expect(inspectionChecks(true, withErrors(['ReferenceError: price is not defined.']), ' on Pricing')).toEqual([
      { status: 'pass', text: 'Fits the screen at phone width on Pricing.' },
      { status: 'issue', text: 'Found a script error at phone width on Pricing (ReferenceError: price is not defined).' }
    ]);
    const long = `TypeError: ${'x'.repeat(300)}`;
    const rows = inspectionChecks(true, withErrors([long, 'Second']));
    expect(rows[1].status).toBe('issue');
    expect(rows[1].text).toMatch(/^Found 2 script errors at phone width \(TypeError: x+…\)\.$/);
    expect(rows[1].text.length).toBeLessThan(180);
    // A page too wide and failing a script has both rows.
    expect(
      inspectionChecks(true, {
        pageId: 'p',
        viewport: 'phone',
        report: { issues: [], documentWidth: 520, viewportWidth: 390, runtimeErrors: ['Boom'] }
      })
    ).toEqual([
      { status: 'issue', text: 'Content is wider than the screen at phone width.' },
      { status: 'issue', text: 'Found a script error at phone width (Boom).' }
    ]);
    // No errors, or only blank ones: no row, and no pass claimed for scripts.
    expect(inspectionChecks(true, withErrors([]))).toHaveLength(1);
    expect(inspectionChecks(true, withErrors(['  ']))).toHaveLength(1);
  });

  it('reports the readability checks in at most two rows, and only from reports that ran them (#361)', () => {
    const count = (checked: number, failed = 0, unverified = 0, skipped?: string) => ({
      checked,
      failed,
      unverified,
      ...(skipped ? { skipped } : {})
    });
    const withChecks = (checks: object, viewport = 'phone') => ({ pageId: 'p', viewport, report: { issues: [], checks } });
    const clean = { contrast: count(30), overlaps: count(12), clippedText: count(0), tapTargets: count(6) };
    expect(inspectionChecks(true, withChecks(clean)).slice(1)).toEqual([
      { status: 'pass', text: 'No problems with text contrast, overlaps, cut-off text and tap targets at phone width.' }
    ]);
    // Above phone width the tap targets are not checked, and the pass does not claim them.
    expect(inspectionChecks(true, withChecks({ ...clean, tapTargets: count(0, 0, 0, 'Phone widths only.') }, 'desktop')).at(-1)).toEqual({
      status: 'pass',
      text: 'No problems with text contrast, overlaps and cut-off text at desktop width.'
    });
    expect(
      inspectionChecks(
        true,
        withChecks({ contrast: count(30, 3), overlaps: count(12, 1), clippedText: count(2, 2), tapTargets: count(6, 1) })
      ).slice(1)
    ).toEqual([
      {
        status: 'issue',
        text: 'Found 3 text elements with low contrast, overlapping boxes, 2 boxes that cut off text and a link or button too small to tap easily at phone width.'
      }
    ]);
    // What only pixels could judge is never a pass, and never a failure.
    expect(inspectionChecks(true, withChecks({ ...clean, contrast: count(30, 0, 2) })).slice(1)).toEqual([
      { status: 'unverified', text: "Couldn't confirm the contrast of 2 text elements over images or mixed backgrounds at phone width." }
    ]);
    expect(
      inspectionChecks(true, withChecks({ ...clean, contrast: count(30, 1, 1) }))
        .slice(1)
        .map((c) => c.status)
    ).toEqual(['issue', 'unverified']);
    // A check that ran out of time (or met markup it could not measure) never yields a pass.
    expect(inspectionChecks(true, withChecks({ ...clean, contrast: { ...count(30), incomplete: true } })).slice(1)).toEqual([
      { status: 'unverified', text: "Couldn't check all of the page's readability at phone width." }
    ]);
    // A report from before these checks keeps its rows as they were.
    expect(inspectionChecks(true, ok())).toEqual([{ status: 'pass', text: 'Fits the screen at phone width.' }]);
  });

  it('leaves the rows as they are for a page with notes on its rhythm: advice, never a problem (#366)', () => {
    const count = (checked: number) => ({ checked, failed: 0, unverified: 0 });
    const report = {
      issues: [],
      images: { total: 1, loaded: 1, failed: 0, unverified: 0 },
      checks: { contrast: count(30), overlaps: count(12), clippedText: count(0), tapTargets: count(6) }
    };
    const rhythm = [
      { kind: 'repeated-layout', sections: { first: 2, last: 4 }, message: 'Same layout.' },
      { kind: 'crowded-actions', sections: { first: 1, last: 4 }, message: 'Buttons.' },
      { kind: 'heading-scale', message: 'Large.' }
    ];
    const rows = inspectionChecks(true, { pageId: 'p', viewport: 'desktop', report });
    expect(rows.every((r) => r.status === 'pass')).toBe(true);
    expect(inspectionChecks(true, { pageId: 'p', viewport: 'desktop', report: { ...report, rhythm } })).toEqual(rows);
    // A page with problems keeps exactly its rows too.
    const broken = {
      ...report,
      issues: [{ kind: 'text-overflow', message: 'Wide.' }],
      checks: { ...report.checks, contrast: { checked: 30, failed: 2, unverified: 0 } }
    };
    const brokenRows = inspectionChecks(true, { pageId: 'p', viewport: 'desktop', report: broken });
    expect(brokenRows.some((r) => r.status === 'issue')).toBe(true);
    expect(inspectionChecks(true, { pageId: 'p', viewport: 'desktop', report: { ...broken, rhythm } })).toEqual(brokenRows);
  });

  it('cuts a layout report to fit a tool result without losing a count or a kind of finding', () => {
    const issue = (kind: string, i: number) => ({
      kind,
      ref: { owner: { kind: 'page', id: 'p' }, nodeId: `n${i}` },
      text: 't'.repeat(80),
      with: { ref: { owner: { kind: 'page', id: 'p' }, nodeId: 'm' }, text: 'w'.repeat(80) },
      message: 'm'.repeat(400)
    });
    const report = {
      checks: { contrast: { checked: 200, failed: 70, unverified: 0 } },
      images: { total: 1, loaded: 1, failed: 0, unverified: 0 },
      issues: [...Array.from({ length: 70 }, (_, i) => issue('low-contrast', i)), issue('overlap', 99), issue('small-tap-target', 98)],
      runtimeErrors: ['e'.repeat(5000)]
    };
    const envelope = { revision: 3, pageId: 'p', viewport: 'phone', width: 390 };
    const fitted = fitInspection(envelope, report) as typeof report & { omittedIssues: number };
    expect(serializeResult({ ok: true, ...envelope, report: fitted }).length).toBeLessThanOrEqual(24000);
    expect(JSON.parse(serializeResult({ ok: true, ...envelope, report: fitted })).truncated).toBeUndefined();
    expect(fitted.checks).toEqual(report.checks);
    expect(fitted.images).toEqual(report.images);
    expect(new Set(fitted.issues.map((i) => i.kind))).toEqual(new Set(['low-contrast', 'overlap', 'small-tap-target']));
    expect(fitted.issues.length + fitted.omittedIssues).toBe(72);
    expect(fitted.issues.every((i) => i.text === undefined && i.with.text === undefined && i.ref)).toBe(true);
    // The report the bridge sent is left as it was, and one that fits is passed through untouched.
    expect(report.issues[0].text).toHaveLength(80);
    const small = { issues: [issue('overlap', 1)] };
    expect(fitInspection(envelope, small)).toBe(small);
  });

  it("keeps every note on the page's rhythm when a layout report is cut to fit: whole but for what they quote, and shortened before a finding goes (#366)", () => {
    const ref = (nodeId: string) => ({ owner: { kind: 'page', id: 'p' }, nodeId });
    const rhythm = [
      {
        kind: 'repeated-layout',
        sections: { first: 2, last: 4 },
        ref: ref('a'),
        with: { ref: ref('b') },
        layout: 'three card columns',
        background: '#ffffff',
        message: 'Same layout.'
      },
      { kind: 'crowded-actions', sections: { first: 1, last: 4 }, ref: ref('c'), with: { ref: ref('d') }, buttons: 4, message: 'Buttons.' },
      {
        kind: 'heading-scale',
        ref: ref('e'),
        text: 'h'.repeat(80),
        with: { ref: ref('f'), text: 'g'.repeat(80) },
        heading: 'h2',
        size: 48,
        h1Size: 48,
        message: 'Large.'
      }
    ];
    const envelope = { revision: 3, pageId: 'p', viewport: 'desktop', width: 1280 };
    // Long only for the text the findings quote: dropping that is enough.
    const quoted = {
      issues: Array.from({ length: 40 }, (_, i) => ({ kind: 'low-contrast', ref: ref(`n${i}`), text: 't'.repeat(700), message: 'Pale.' })),
      rhythm
    };
    const whole = fitInspection(envelope, quoted) as typeof quoted & { omittedIssues?: number };
    expect(whole.omittedIssues).toBeUndefined();
    expect(whole.rhythm).toEqual([
      rhythm[0],
      rhythm[1],
      { kind: 'heading-scale', ref: ref('e'), with: { ref: ref('f') }, heading: 'h2', size: 48, h1Size: 48, message: 'Large.' }
    ]);
    // Long findings: the notes keep what they say, and the findings are cut to fit.
    const issue = (i: number) => ({ kind: 'low-contrast', ref: ref(`n${i}`), text: 't'.repeat(80), message: 'm'.repeat(400) });
    const report = { issues: Array.from({ length: 70 }, (_, i) => issue(i)), rhythm };
    const fitted = fitInspection(envelope, report) as typeof report & { omittedIssues: number };
    expect(JSON.parse(serializeResult({ ok: true, ...envelope, report: fitted })).truncated).toBeUndefined();
    expect(fitted.omittedIssues).toBeGreaterThan(0);
    expect(fitted.rhythm).toEqual(rhythm.map((n) => ({ kind: n.kind, message: n.message })));
    // The notes the bridge sent are left as they were.
    expect(rhythm[2].text).toHaveLength(80);
    expect(rhythm[2].with.text).toHaveLength(80);
    expect(rhythm[0].layout).toBe('three card columns');
  });

  it('shortens, then drops, the rhythm notes when one finding of each kind is still too long for a tool result (#366)', () => {
    const envelope = { revision: 3, pageId: 'p', viewport: 'desktop', width: 1280 };
    const ref = { owner: { kind: 'page', id: 'p' }, nodeId: 'n' };
    const note = (kind: string) => ({ kind, ref, with: { ref }, layout: 'x'.repeat(300), message: `${kind} advice` });
    const rhythm = [note('repeated-layout'), note('crowded-actions'), note('heading-scale')];
    // One finding of each kind, sized to leave room for the notes' messages but not for all they measured.
    const fill = (n: number) => ({
      issues: ['overflow', 'overlap', 'low-contrast'].map((kind) => ({ kind, message: 'm'.repeat(n) })),
      rhythm
    });
    const room = 24000 - 200;
    const bare = JSON.stringify({ ...envelope, report: { issues: fill(0).issues } }).length;
    const short = fitInspection(envelope, fill(Math.floor((room - bare - 300) / 3))) as Record<string, unknown>;
    expect(short.rhythm).toEqual(rhythm.map((n) => ({ kind: n.kind, message: n.message })));
    const dropped = fitInspection(envelope, fill(Math.floor((room - bare - 20) / 3))) as Record<string, unknown>;
    expect(dropped.rhythm).toBeUndefined();
    expect(dropped.omittedRhythm).toBe(3);
    for (const r of [short, dropped]) expect(JSON.parse(serializeResult({ ok: true, ...envelope, report: r })).truncated).toBeUndefined();
    // So close to the limit that even saying the notes went would not fit: they go without a word.
    const tight = fitInspection(envelope, fill(Math.floor((room - bare - 4) / 3))) as Record<string, unknown>;
    expect(tight.rhythm).toBeUndefined();
    expect(JSON.parse(serializeResult({ ok: true, ...envelope, report: tight })).truncated).toBeUndefined();
    // Advice gives way before findings: shortening the notes is enough to keep every finding of a repeated kind.
    const compact = rhythm.map((n) => ({ kind: n.kind, message: n.message }));
    const overlaps = (n: number) => Array.from({ length: 6 }, (_, i) => ({ kind: 'overlap', ref, message: `${i}`.repeat(n) }));
    const empty = JSON.stringify({ ...envelope, report: { issues: overlaps(0), rhythm: compact } }).length;
    const repeated = { issues: overlaps(Math.floor((room - empty - 300) / 6)), rhythm };
    const kept = fitInspection(envelope, repeated) as Record<string, unknown>;
    expect(JSON.stringify({ ...envelope, report: repeated }).length).toBeGreaterThan(room);
    expect(kept.omittedIssues).toBeUndefined();
    expect(kept.rhythm).toEqual(rhythm.map((n) => ({ kind: n.kind, message: n.message })));
  });

  it('says each check once, with its latest result, naming its page', () => {
    let state = createStarterState('business', 'Test', false);
    const [home, about, contact] = state.site.pageOrder;
    const log = new InspectionLog();
    log.record(home, 'phone', true, {
      viewport: 'phone',
      report: { issues: [], images: { total: 1, loaded: 0, failed: 1, unverified: 0, failedFiles: ['a.jpg'] } }
    });
    log.record(home, 'phone', true, {
      viewport: 'phone',
      report: { issues: [], images: { total: 1, loaded: 1, failed: 0, unverified: 0 } }
    });
    expect(log.checks(state)).toEqual([
      { status: 'pass', text: 'Fits the screen at phone width on Home.', pageId: home, viewport: 'phone' },
      { status: 'pass', text: 'The image loads at phone width on Home.', pageId: home, viewport: 'phone' }
    ]);
    // A later check that could not run replaces an earlier pass (with a report): the final state is unknown.
    log.record(home, 'desktop', true, { viewport: 'desktop', report: { issues: [] } });
    log.record(home, 'desktop', false, { viewport: 'desktop', report: { issues: [] } });
    log.record(about, 'phone', true, { viewport: 'phone', report: { issues: [] } });
    log.record(contact, 'phone', true, { viewport: 'phone', report: { issues: [] } });
    // A page removed after its check has nothing left to report.
    state = applyOperations(state, [{ type: 'page.remove', pageId: contact, replacementPageId: home }]).state;
    expect(log.checks(state).map((c) => c.text)).toEqual([
      'Fits the screen at phone width on Home.',
      'The image loads at phone width on Home.',
      "Couldn't check the layout at desktop width on Home.",
      `Fits the screen at phone width on ${state.pages[about].title}.`
    ]);
  });

  it('names the address of a failed check whose target is no page, and says an unnamed one once (#2697)', () => {
    const state = createStarterState('business', 'Test', false);
    const about = state.site.pageOrder[1];
    const log = new InspectionLog();
    // As a run records a refused target: keyed by the raw arguments, with no page in the details.
    const refused = (pageId: string) =>
      log.record(`?${JSON.stringify({ pageId, viewport: 'phone' })}`, 'phone', false, { viewport: 'phone' });
    refused('/about/team/hannah-wells/');
    refused('/about/team/marcus-lee/');
    refused('about/team/hannah-wells');
    refused('pg_missing');
    refused('pg_gone');
    // Neither a URL nor an address too long to read is named.
    refused('https://example.com/team/');
    refused('//example.com/team/');
    refused(`/${'x'.repeat(300)}/`);
    // Arguments refused before any page was looked up say no width, and their address is not read.
    log.record(`?${JSON.stringify({ pageId: '/about/team/', viewport: 'huge' })}`, '', false, {});
    log.record(about, 'phone', false, { pageId: about, viewport: 'phone' });
    expect(log.checks(state)).toEqual([
      { status: 'unverified', text: "Couldn't check the layout at phone width on /about/team/hannah-wells/." },
      { status: 'unverified', text: "Couldn't check the layout at phone width on /about/team/marcus-lee/." },
      { status: 'unverified', text: "Couldn't check the layout at phone width." },
      { status: 'unverified', text: "Couldn't check the layout at that width." },
      {
        status: 'unverified',
        text: `Couldn't check the layout at phone width on ${state.pages[about].title}.`,
        pageId: about,
        viewport: 'phone'
      }
    ]);
  });

  it('stops vouching for a page once a later edit changes it, until it is checked again', () => {
    const state = createStarterState('business', 'Test', false);
    const [home, about] = state.site.pageOrder;
    const log = new InspectionLog();
    log.record(home, 'phone', true, {
      viewport: 'phone',
      report: { issues: [], images: { total: 1, loaded: 0, failed: 1, unverified: 0, failedFiles: ['old.jpg'] } }
    });
    log.record(about, 'phone', true, { viewport: 'phone', report: { issues: [] } });
    // The broken image was replaced afterwards: the failure no longer describes the page.
    log.invalidate(new Set([home]));
    expect(log.checks(state)).toEqual([
      {
        status: 'unverified',
        text: `Fits the screen at phone width on ${state.pages[home].title}, before later changes.`,
        pageId: home,
        viewport: 'phone'
      },
      {
        status: 'unverified',
        text: `An image failed to load at phone width on ${state.pages[home].title} (old.jpg), before later changes.`,
        pageId: home,
        viewport: 'phone'
      },
      { status: 'pass', text: `Fits the screen at phone width on ${state.pages[about].title}.`, pageId: about, viewport: 'phone' }
    ]);
    // Checked again: the latest result stands.
    log.record(home, 'phone', true, {
      viewport: 'phone',
      report: { issues: [], images: { total: 1, loaded: 1, failed: 0, unverified: 0 } }
    });
    expect(
      log
        .checks(state)
        .slice(0, 2)
        .map((c) => c.status)
    ).toEqual(['pass', 'pass']);
    // A site-wide change reaches every page.
    log.invalidate('all');
    const all = log.checks(state);
    expect(all).toHaveLength(3);
    expect(all.every((c) => c.status === 'unverified')).toBe(true);
  });

  it('knows which pages an edit can change', () => {
    const state = createStarterState('business', 'Test', false);
    const [home, about] = state.site.pageOrder;
    const page = (id: string) => ({ kind: 'page' as const, id });
    const node = state.pages[home].rootIds[0];
    expect(
      pagesTouched([{ type: 'node.setStyle', owner: page(home), nodeId: node, scope: 'base', property: 'gap', value: '1rem' }])
    ).toEqual(new Set([home]));
    // A copy changes only the page it lands on.
    expect(pagesTouched([{ type: 'node.copy', owner: page(home), nodeId: node, toOwner: page(about) }])).toEqual(new Set([about]));
    expect(pagesTouched([{ type: 'node.paste', clipboardId: 'c', toOwner: page(home) }])).toEqual(new Set([home]));
    // A copy is a page of its own, and drafting a page changes that page alone: pages are never listed elsewhere (#2320).
    expect(pagesTouched([{ type: 'page.duplicate', pageId: about }], state)).toEqual(new Set());
    expect(pagesTouched([{ type: 'page.update', pageId: about, draft: true }], state)).toEqual(new Set([about]));
    expect(pagesTouched([{ type: 'page.update', pageId: about, draft: true }])).toEqual(new Set([about]));
    // A new Home moves header and footer links on every page.
    expect(pagesTouched([{ type: 'page.setHome', pageId: home }])).toBe('all');
    expect(
      pagesTouched([
        { type: 'page.update', pageId: about, seoTitle: 'x' },
        { type: 'page.setHome', pageId: home }
      ])
    ).toBe('all');
    // A removed page's card leaves page lists on other pages.
    expect(
      pagesTouched([
        { type: 'page.remove', pageId: about },
        { type: 'page.reorder', pageIds: [about, home] }
      ])
    ).toBe('all');
    expect(
      pagesTouched([
        { type: 'page.update', pageId: about, seoTitle: 'x' },
        { type: 'page.reorder', pageIds: [about, home] }
      ])
    ).toEqual(new Set([about]));
    expect(pagesTouched([{ type: 'page.create', title: 'New' }])).toEqual(new Set());
    expect(pagesTouched([{ type: 'page.create', title: 'New', addToNavigation: true }])).toBe('all');
    expect(pagesTouched([{ type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: 'n', prop: 'x', value: 1 }])).toBe(
      'all'
    );
    expect(pagesTouched([{ type: 'token.set', tokenId: 'color.brand', value: '#000' }])).toBe('all');
  });
});

describe('changes to a collection, its layouts and its entries (#1963)', () => {
  const LAYOUT = { kind: 'template' as const, id: 'journal' };
  const INDEX = { kind: 'archive' as const, id: 'journal' };
  /** A Journal collection with an index layout of its own and one entry. */
  function journal() {
    return applyOperations(createStarterState('business', 'Test', false), [
      {
        type: 'collection.create',
        collectionId: 'journal',
        name: 'Journal',
        kind: 'editorial',
        route: '/journal/',
        pages: { detail: true, archive: true }
      },
      { type: 'collection.update', collectionId: 'journal', archiveTemplate: 'start' },
      { type: 'entry.create', collectionId: 'journal', entryId: 'en_first', title: 'First note' }
    ]).state;
  }

  it('names the entry layout and the index layout, and links to the element in them', () => {
    const start = journal();
    const { changes } = run(start, [
      () => [
        { type: 'node.insert', newNodeId: 'n_intro', owner: INDEX, parentId: null, componentId: 'cta.banner' },
        { type: 'node.insert', newNodeId: 'n_note', owner: LAYOUT, parentId: null, primitive: 'paragraph', text: 'Written by the studio' }
      ]
    ]);
    const labels = changes.map((c) => c.label);
    expect(labels[0]).toMatch(/ to the “Journal” index layout$/);
    expect(labels[1]).toMatch(/ to the “Journal” entry layout$/);
    expect(labels.join('\n')).not.toContain('component');
    expect(changes[0]).toMatchObject({ owner: INDEX, collectionId: 'journal', nodeId: 'n_intro' });
    expect(changes[1]).toMatchObject({ owner: LAYOUT, collectionId: 'journal', nodeId: 'n_note' });
    expect(changes[0].definitionId).toBeUndefined();
  });

  it('says an entry binding connects to the entry, not to a property', () => {
    const start = applyOperations(journal(), [
      { type: 'node.insert', newNodeId: 'n_head', owner: LAYOUT, parentId: null, primitive: 'paragraph', text: 'Title here' }
    ]).state;
    const connected = run(start, [
      () => [{ type: 'node.setBinding', owner: LAYOUT, nodeId: 'n_head', field: 'text', binding: { $entry: 'title' } }]
    ]);
    expect(connected.changes[0].label).toMatch(/^Connected the text of .+ to the entry’s title in the “Journal” entry layout$/);
    const cleared = run(connected.after, [
      () => [{ type: 'node.setBinding', owner: LAYOUT, nodeId: 'n_head', field: 'text', binding: null }]
    ]);
    expect(cleared.changes[0].label).toMatch(/^Disconnected the text of .+ from the entry’s title in the “Journal” entry layout$/);
    // Connected and cleared in one run: what it read is the run's own binding, which the state before the run never had.
    const both = run(journal(), [
      () => [
        { type: 'node.insert', newNodeId: 'n_head', owner: LAYOUT, parentId: null, primitive: 'paragraph', text: 'Title here' },
        { type: 'node.setBinding', owner: LAYOUT, nodeId: 'n_head', field: 'text', binding: { $entry: 'excerpt' } },
        { type: 'node.setBinding', owner: LAYOUT, nodeId: 'n_head', field: 'text', binding: null }
      ]
    ]);
    expect(both.changes.at(-1)!.label).toMatch(/^Disconnected the text of .+ from the entry’s excerpt in the “Journal” entry layout$/);
  });

  it('names starting the index layout, and goes to it', () => {
    const start = applyOperations(createStarterState('business', 'Test', false), [
      {
        type: 'collection.create',
        collectionId: 'journal',
        name: 'Journal',
        kind: 'editorial',
        route: '/journal/',
        pages: { detail: true, archive: true }
      }
    ]).state;
    const { changes } = run(start, [() => [{ type: 'collection.update', collectionId: 'journal', archiveTemplate: 'start' }]]);
    expect(changes[0]).toMatchObject({ label: 'Started the “Journal” index layout', owner: INDEX, collectionId: 'journal' });
  });

  it('leaves a link out when what it would open is gone by the end of the run', () => {
    const { changes } = run(journal(), [
      () => [
        { type: 'node.insert', newNodeId: 'n_gone', owner: LAYOUT, parentId: null, primitive: 'paragraph', text: 'Brief' },
        { type: 'entry.update', collectionId: 'journal', entryId: 'en_first', title: 'Renamed' },
        { type: 'entry.remove', collectionId: 'journal', entryId: 'en_first' }
      ],
      () => [{ type: 'node.remove', owner: LAYOUT, nodeId: 'n_gone' }]
    ]);
    // The layout is still there, so its row opens it without the removed element.
    const layoutRows = changes.filter((c) => c.owner?.kind === 'template');
    expect(layoutRows.length).toBeGreaterThan(0);
    for (const c of layoutRows) expect(c.nodeId).toBeUndefined();
    // The removed entry's edit opens nothing: never its collection's list in its place. Its removal lists the collection.
    const edited = changes.find((c) => c.label.startsWith('Changed the entry'))!;
    expect(edited.collectionId).toBeUndefined();
    expect(edited.entryId).toBeUndefined();
    expect(changes.find((c) => c.label.startsWith('Deleted the entry'))).toMatchObject({ collectionId: 'journal' });
  });

  it('opens no layout its collection has no pages to show it on', () => {
    // The index layout started, then the index turned off, in the same run.
    const { changes } = run(journal(), [
      () => [
        { type: 'node.insert', newNodeId: 'n_intro', owner: INDEX, parentId: null, componentId: 'cta.banner' },
        { type: 'node.insert', newNodeId: 'n_note', owner: LAYOUT, parentId: null, primitive: 'paragraph', text: 'Brief' },
        { type: 'collection.update', collectionId: 'journal', pages: { detail: false, archive: false } }
      ]
    ]);
    const rows = changes.filter((c) => c.label.includes('layout'));
    expect(rows).toHaveLength(2);
    for (const c of rows) {
      expect(c.owner).toBeUndefined();
      expect(c.collectionId).toBeUndefined();
    }
  });

  it('reports no disconnect when the field read nothing', () => {
    const start = applyOperations(journal(), [
      { type: 'node.insert', newNodeId: 'n_plain', owner: LAYOUT, parentId: null, primitive: 'paragraph', text: 'Plain' }
    ]).state;
    const { changes } = run(start, [() => [{ type: 'node.setBinding', owner: LAYOUT, nodeId: 'n_plain', field: 'text', binding: null }]]);
    expect(changes).toEqual([]);
  });

  it('says an entry moved only when its own address did, not as its collection moves (#6936)', () => {
    const { changes } = run(journal(), [
      () => [
        { type: 'entry.update', collectionId: 'journal', entryId: 'en_first', excerpt: 'Short.' },
        { type: 'collection.update', collectionId: 'journal', route: '/notes/' }
      ]
    ]);
    expect(changes.filter((c) => c.label.includes('First note')).map((c) => c.label)).toEqual(['Changed the entry “First note”']);
  });

  it('links entry, collection and project component changes to what they changed', () => {
    const start = journal();
    const { changes, after } = run(start, [
      () => [
        { type: 'entry.create', collectionId: 'journal', title: 'Second note' },
        { type: 'entry.update', collectionId: 'journal', entryId: 'en_first', title: 'First note, revised' },
        { type: 'collection.update', collectionId: 'journal', name: 'Journal entries' },
        { type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation
      ]
    ]);
    const second = changes.find((c) => c.label.includes('Second note'))!;
    const made = Object.values(after.collections.journal.entries).find((e) => e.title === 'Second note')!;
    expect(second).toMatchObject({ collectionId: 'journal', entryId: made.id });
    expect(changes.find((c) => c.label.includes('First note'))).toMatchObject({ collectionId: 'journal', entryId: 'en_first' });
    expect(changes.find((c) => c.label.startsWith('Changed the settings'))).toMatchObject({ collectionId: 'journal' });
    // Its address, never exported, followed the new title, and the change says where it is now (#6936).
    expect(changes.filter((c) => c.label.includes('First note')).map((c) => c.label)).toEqual([
      'Changed the entry “First note, revised” and moved it to /journal/first-note-revised/'
    ]);
    const promo = changes.find((c) => c.label.includes('Promo'))!;
    expect(after.components[promo.definitionId!]).toMatchObject({ name: 'Promo', owner: 'project' });
    expect(promo.owner).toEqual({ kind: 'component', id: promo.definitionId });
  });

  it('reports a library font as one line naming the scripts its files cover (#3975)', () => {
    const { state } = project();
    const file = (id: string, script: string, name: string, style: 'normal' | 'italic') => ({
      type: 'asset.add' as const,
      asset: {
        id,
        name,
        file: `static/assets/outfit-${script}-${id}.woff2`,
        originalName: `outfit-${script}-wght-${style}-1a2b3c.woff2`,
        mime: 'font/woff2',
        bytes: 1000,
        hash: id,
        kind: 'font' as const,
        font: { family: 'Outfit Variable', weight: '100 900', style },
        createdAt: '2026-01-01T00:00:00Z'
      }
    });
    const { changes } = run(state, [
      () => [
        file('as_b', 'latin-ext', 'Outfit Variable', 'normal'),
        file('as_a', 'latin', 'Outfit Variable', 'normal'),
        file('as_c', 'latin', 'Outfit Variable Italic', 'italic'),
        file('as_d', 'latin-ext', 'Outfit Variable Italic', 'italic')
      ]
    ]);
    expect(changes.map((c) => c.label)).toEqual([
      'Added the font “Outfit Variable” to the library (Latin and Latin Extended)',
      'Added the font “Outfit Variable Italic” to the library (Latin and Latin Extended)'
    ]);
    const single = run(state, [() => [file('as_e', 'latin', 'Inter', 'normal')]]).changes;
    expect(single.map((c) => c.label)).toEqual(['Added the font “Inter” to the library']);
  });
});
