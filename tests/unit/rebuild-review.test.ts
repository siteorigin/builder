/**
 * The review a theme's section carries for Make it my own (#6330): what it names, what it grants and on which
 * definitions, and what a theme's author is told about it. The sections are real ones of two themes other than
 * Foundation (fixtures/reviewed-release.ts), in signed releases read by the app's loader.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ThemePack } from '@catalogue/pack';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition } from '@shared/types';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { installComponent } from '@engine/install';
import { releasedSource } from '@agent/theme-design-reference';
import { rebuildBrief } from '@agent/theme-rebuild';
import { REBUILD_REASON_MAX, declaredVerdict, rebuildImplementation, rebuildReviewProblems } from '@engine/rebuild-review';
import { rebuildApplies, rebuildRefusal } from '@engine/theme-rebuild';
import { rebuildReport, rebuildReviewStops, rebuildRows } from '../../scripts/packs/rebuild-reviews';
import { restorePacks } from './fixtures/packs';
import { declare, loadReleaseAs, realHero, writeReviewedRelease, type Declared, type HeroTheme } from './fixtures/reviewed-release';

const UNREVIEWED = 'hasn’t been checked';
const CHANGED = 'differs from the one in its theme’s release';
const WHY = 'fades its photographs into each other on a timer, which a design of your own can’t do.';

let root: string;
/** Broadsheet 1.0.0 as installed, its split hero declared reviewed: read by the loader once, and copied by each test. */
let broadsheet: ThemePack;
let dir: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'so-rebuild-review-'));
  dir = writeReviewedRelease(root, { declared: 'reviewed' }).dir;
  broadsheet = await loadReleaseAs(dir);
});
afterEach(() => restorePacks());
afterAll(() => rmSync(root, { recursive: true, force: true }));

const heroOf = (pack: ThemePack, componentId = 'hero.split') => pack.components.find((c) => c.componentId === componentId)!;

/** A release like the loaded one, of `id` at `version`, its sections changed by `change`. */
function release(
  { id = 'broadsheet', version = '1.0.0', firstParty = true }: { id?: string; version?: string; firstParty?: boolean } = {},
  change: (c: ComponentDefinition) => ComponentDefinition = (c) => c
): ThemePack {
  const pack = structuredClone(broadsheet);
  return {
    ...pack,
    id,
    version,
    digest: rebuildImplementation({ ...heroOf(pack), source: `${id} ${version}` }),
    firstParty: firstParty || undefined,
    signed: firstParty || undefined,
    components: pack.components.map((c) =>
      change({ ...c, id: `${id}.${c.componentId}`, provenance: { ...c.provenance, pack: id, packVersion: version } })
    )
  } as ThemePack;
}
/** `change` made to the split hero alone. */
const hero =
  (change: (c: ComponentDefinition) => ComponentDefinition) =>
  (c: ComponentDefinition): ComponentDefinition =>
    c.componentId === 'hero.split' ? change(c) : c;
const ship = (theme: HeroTheme, declared?: Declared) => hero((c) => realHero(theme, c, declared));

const use = (pack: ThemePack, kept: ThemePack[] = []) => {
  registerPacks([...listThemes().filter((p) => p.id !== pack.id), pack], kept);
  return heroOf(pack);
};

describe('a section reviewed in its own theme’s release (#6330)', () => {
  it('is offered for Make it my own from its own declaration, whatever its theme, and no other section of the release is', () => {
    const def = use(broadsheet);
    expect(broadsheet).toMatchObject({ id: 'broadsheet', firstParty: true, signed: true });
    expect(rebuildRefusal(def)).toBeNull();
    // The rest are Foundation's own sections, reviewed there, under another theme's name: nothing comes with the code.
    const others = broadsheet.components.filter((c) => rebuildApplies(c) && c !== def);
    expect(others.length).toBeGreaterThan(50);
    for (const c of others) expect(rebuildRefusal(c), c.componentId).not.toBeNull();
    expect(rebuildRefusal(heroOf(broadsheet, 'hero.centered'))).toContain(UNREVIEWED);
  });

  it('is offered as a project holds it: installed from the release, until the project changes it or takes it as its own', () => {
    use(broadsheet);
    const s = applyOperations(createStarterState('blank', 'Review', false), [{ type: 'theme.apply', themeId: 'broadsheet' }]).state;
    const held = s.components[installComponent(s, 'hero.split')];
    expect(held.id).toBe('broadsheet.hero.split');
    expect(rebuildRefusal(held)).toBeNull();
    // Its keys written in another order, as a hand-edited or merged file may have them.
    expect(rebuildRefusal(Object.fromEntries(Object.entries(held).reverse()) as unknown as ComponentDefinition)).toBeNull();
    const edits: Array<(c: ComponentDefinition) => ComponentDefinition> = [
      (c) => ({ ...c, source: `${c.source}\n<!-- changed -->\n` }),
      (c) => ({ ...c, name: 'Our hero' }),
      (c) => ({ ...c, properties: { ...c.properties, extra: { type: 'string', label: 'Extra', default: '' } } }),
      // With a review of the changed code beside it, which only a release can give.
      (c) => declare({ ...c, source: `${c.source}\n<!-- changed -->\n` }, 'reviewed')
    ];
    for (const edit of edits) expect(rebuildRefusal(edit(held))).toContain(CHANGED);
    // A fork is the project's own code.
    expect(rebuildRefusal({ ...held, id: 'proj.hero', owner: 'project' })).toContain('not a theme’s code component');
  });

  it('cannot be granted by a theme’s name, a component ID or a copied declaration', () => {
    const def = use(broadsheet);
    // Claimed by a definition of a theme that isn't here, or of Foundation.
    for (const pack of ['nowhere', 'foundation'])
      expect(rebuildRefusal({ ...def, provenance: { ...def.provenance, pack } })).toContain(UNREVIEWED);
    expect(rebuildRefusal({ ...def, id: 'foundation.hero.split', provenance: { ...def.provenance, pack: 'foundation' } })).toContain(
      CHANGED
    );
    // Another theme's section under the same component ID, with Broadsheet's declaration on it.
    const copied = use(release({ id: 'tenure' }, ship('tenure', { as: def.rebuildReview })));
    expect(copied).toMatchObject({ componentId: def.componentId, rebuildReview: def.rebuildReview });
    expect(rebuildRefusal(copied)).toContain(UNREVIEWED);
    // Foundation's reviewed section, shipped by another first-party theme that says nothing of it.
    const renamed = release({ id: 'repack' });
    use(renamed);
    expect(rebuildRefusal(heroOf(renamed, 'hero.centered'))).toContain(UNREVIEWED);
    expect(rebuildRefusal(heroOf(getTheme('foundation'), 'hero.centered'))).toBeNull();
  });

  it('says why a section someone read can’t be reproduced, in the words its theme gives', () => {
    const def = use(release({ id: 'tenure' }, ship('tenure', { refused: WHY })));
    expect(def.source).toContain('setInterval');
    expect(rebuildRefusal(def)).toBe(`“Plaque hero” ${WHY}`);
    expect(rebuildRefusal(use(release({ id: 'tenure' }, ship('tenure'))))).toContain(UNREVIEWED);
  });

  it('is not offered from an unsigned release or a development build, whatever it declares', async () => {
    const unsigned = use(release({ firstParty: false }));
    expect(unsigned.rebuildReview).toBeDefined();
    expect(rebuildRefusal(unsigned)).toContain(UNREVIEWED);
    const dev = await loadReleaseAs(dir, 'dev');
    expect(dev.firstParty).toBeUndefined();
    expect(rebuildRefusal(use(dev))).toContain(UNREVIEWED);
  });

  it('ends with the release that changes the section, and stands for a version that leaves it as it was', () => {
    expect(rebuildRefusal(use(release({ version: '1.1.0' })))).toBeNull();
    // The code changes, and the declaration beside it doesn't.
    const changed = release(
      { version: '2.0.0' },
      hero((c) => ({ ...c, source: c.source!.replace('text-wrap: balance', 'text-wrap: pretty') }))
    );
    expect(heroOf(changed).source).not.toBe(heroOf(broadsheet).source);
    expect(rebuildRefusal(use(changed))).toContain(UNREVIEWED);
    // Nor does the engine take a design made from it, whoever asks.
    const s = applyOperations(createStarterState('blank', 'Review', false), [{ type: 'theme.apply', themeId: 'broadsheet' }]).state;
    const made = {
      type: 'component.upsert',
      name: 'My hero',
      insertAs: 'section',
      properties: {},
      nodes: [{ kind: 'element', id: 'root', tag: 'section', children: [] }],
      rebuiltFrom: 'broadsheet.hero.split'
    } as unknown as EditOperation;
    expect(() => applyOperations(s, [made])).toThrow(UNREVIEWED);
    use(broadsheet);
    expect(() => applyOperations(s, [made])).not.toThrow();
    // Its contract, with the code as it was.
    const contract = release(
      { version: '2.0.0' },
      hero((c) => ({ ...c, variantAxes: {} }))
    );
    expect(rebuildRefusal(use(contract))).toContain(UNREVIEWED);
  });

  it('is decided by the release a project is on: one kept for it beside a newer one, with that release’s own source', () => {
    const older = release();
    const newer = release(
      { version: '2.0.0' },
      hero((c) => ({ ...c, source: c.source!.replace('hero__lead', 'hero__standfirst') }))
    );
    use(newer, [older]);
    expect(rebuildRefusal(heroOf(older))).toBeNull();
    expect(rebuildRefusal(heroOf(newer))).toContain(UNREVIEWED);
    // What the run is given to match is the section the project has, not the theme's newer one.
    const s = applyOperations(createStarterState('blank', 'Review', false), [{ type: 'theme.apply', themeId: 'broadsheet' }]).state;
    s.components[heroOf(older).id] = structuredClone(heroOf(older));
    const held = s.components[heroOf(older).id];
    expect(releasedSource(s, held)).toEqual({ source: heroOf(older).source, differs: false });
    const structure = JSON.stringify((JSON.parse(rebuildBrief(s, held)!.reference) as { structure: unknown }).structure);
    expect(structure).toContain('hero__lead');
    expect(structure).not.toContain('hero__standfirst');
    // Once that release is gone, the project's copy matches none here.
    use(newer);
    expect(rebuildRefusal(held)).toContain(CHANGED);
  });

  it('keeps each release to its own decision, when two ship the same section and say different things of it', () => {
    const approves = release();
    const refuses = release(
      { version: '2.0.0' },
      hero((c) => declare(c, { refused: WHY }))
    );
    expect(rebuildImplementation(heroOf(approves))).toBe(rebuildImplementation(heroOf(refuses)));
    use(refuses, [approves]);
    expect(rebuildRefusal(heroOf(approves))).toBeNull();
    expect(rebuildRefusal(heroOf(refuses))).toContain(WHY);
  });

  it('never offers what no design can be, whatever its release declares', () => {
    const pack = release({}, (c) => (c.kind === 'code' ? declare(c, 'reviewed') : c));
    use(pack);
    for (const [componentId, reason] of [
      ['shell.footer', 'shared footer'],
      ['contact.form', 'form’s service'],
      ['block.table', 'block used inside sections'],
      ['blog.posts', 'as they change'],
      ['media.video', 'in its own player'],
      ['shop.product-grid', 'live products']
    ])
      expect(rebuildRefusal(heroOf(pack, componentId)), componentId).toContain(reason);
    // A recording or a product in each item of a list, or in a group, is played or sold there all the same.
    const inside = (field: object, type = 'list') =>
      use(
        release(
          {},
          hero((c) =>
            declare(
              {
                ...c,
                properties: { ...c.properties, inside: { type, label: 'Inside', fields: { field } } }
              } as unknown as ComponentDefinition,
              'reviewed'
            )
          )
        )
      );
    expect(rebuildRefusal(inside({ type: 'string', label: 'Words', default: '' }))).toBeNull();
    expect(rebuildRefusal(inside({ type: 'audio', label: 'Recording', default: null }))).toContain('in its own player');
    expect(rebuildRefusal(inside({ type: 'video', label: 'Video', default: null }, 'object'))).toContain('in its own player');
    expect(rebuildRefusal(inside({ type: 'shopify', label: 'Product', bindingKind: 'product', default: null }))).toContain('live products');
    const group = { type: 'object', label: 'Group', default: {}, fields: { clip: { type: 'audio', label: 'Recording', default: null } } };
    expect(rebuildRefusal(inside(group))).toContain('in its own player');
    // Only a list and an object have fields, whatever else a manifest says of another.
    expect(rebuildRefusal(inside({ type: 'string', label: 'Words', default: '', fields: null }))).toBeNull();
    use(pack);
    // The same declaration counts on a section one can be.
    expect(rebuildRefusal(heroOf(pack, 'hero.centered'))).toBeNull();
  });
});

describe('what a review names (#6330)', () => {
  const def = () => structuredClone(heroOf(broadsheet));

  it('is the code and the contract, and not whose they are or how the section is listed', () => {
    const was = rebuildImplementation(def());
    const { rebuildReview: _review, ...undeclared } = def();
    const same: ComponentDefinition[] = [
      undeclared,
      { ...def(), id: 'other.hero.split', provenance: { pack: 'other', packVersion: '9.9.9', componentId: 'hero.split' }, license: 'MIT' },
      { ...def(), name: 'Front page', description: 'Another line.', tags: ['lead'], icon: 'star' },
      Object.fromEntries(Object.entries(def()).reverse()) as unknown as ComponentDefinition
    ];
    for (const d of same) expect(rebuildImplementation(d)).toBe(was);
    const d = def();
    const [first, ...rest] = Object.entries(d.properties);
    const other: ComponentDefinition[] = [
      { ...d, source: `${d.source} ` },
      { ...d, componentId: 'hero.other' },
      { ...d, contractVersion: d.contractVersion! + 1 },
      // The order the editor offers its properties in is part of the contract.
      { ...d, properties: Object.fromEntries([...rest, first]) },
      { ...d, copyFields: [] },
      { ...d, parts: {} },
      // A field no one thought of yet.
      { ...d, laterField: true } as unknown as ComponentDefinition
    ];
    for (const o of other) expect(rebuildImplementation(o)).not.toBe(was);
  });

  it('is refused malformed, when the theme loads, and is only stale when the code moved on', async () => {
    const implementation = rebuildImplementation(def());
    const malformed: Array<[unknown, RegExp]> = [
      [true, /must name the implementation it reviewed/],
      [[implementation], /must name the implementation it reviewed/],
      [{}, /must be the SHA-256/],
      [{ implementation: implementation.toUpperCase() }, /must be the SHA-256/],
      [{ implementation, refused: '  ' }, /one line of at most/],
      [{ implementation, refused: 'two\nlines' }, /one line of at most/],
      [{ implementation, refused: 'x'.repeat(REBUILD_REASON_MAX + 1) }, /one line of at most/],
      [{ implementation, approved: true }, /has no “approved”/]
    ];
    for (const [rebuildReview, reason] of malformed) {
      const d = { ...def(), rebuildReview } as unknown as ComponentDefinition;
      expect(rebuildReviewProblems(d).join(' '), JSON.stringify(rebuildReview)).toMatch(reason);
      expect(declaredVerdict(d)).toEqual({ state: 'unreviewed' });
    }
    expect(rebuildReviewProblems({ kind: 'managed', rebuildReview: { implementation } })).toHaveLength(1);
    // What it depends on is code the hash doesn't read.
    const depends = { ...def(), dependencies: ['broadsheet.block.slideshow'] };
    expect(declaredVerdict(declare(depends, 'reviewed'))).toEqual({ state: 'unreviewed' });
    expect(rebuildReviewProblems(declare(depends, 'reviewed')).join(' ')).toContain('depends on other components');
    expect(declaredVerdict(def())).toEqual({ state: 'offered' });
    expect(declaredVerdict({ ...def(), source: 'other' })).toEqual({ state: 'stale' });

    const bad = writeReviewedRelease(join(root, 'bad'), { declared: { as: { implementation: 'yes' } } });
    await expect(loadReleaseAs(bad.dir)).rejects.toThrow(/hero\.split: rebuildReview\.implementation must be the SHA-256/);
    // One of other code loads: the theme works, and the section waits to be read again.
    const stale = writeReviewedRelease(join(root, 'stale'), { declared: { as: { implementation: '0'.repeat(64) } } });
    expect(rebuildRefusal(use(await loadReleaseAs(stale.dir)))).toContain(UNREVIEWED);
  });
});

describe('what a theme’s author is told of its reviews (#6330)', () => {
  it('says of each section whether it is offered, why not, and what to declare', () => {
    const rows = rebuildRows(broadsheet);
    const row = (componentId: string) => rows.find((r) => r.componentId === componentId)!;
    expect(row('hero.split')).toMatchObject({
      state: 'offered',
      declared: true,
      implementation: rebuildImplementation(heroOf(broadsheet))
    });
    expect(row('hero.centered')).toMatchObject({ state: 'unreviewed', declared: false });
    expect(row('shell.header')).toMatchObject({ state: 'excluded', reason: expect.stringContaining('shared header') });
    expect(rebuildReviewStops(broadsheet)).toEqual([]);
    const tenure = release({ id: 'tenure' }, ship('tenure', { refused: WHY }));
    expect(rebuildRows(tenure).find((r) => r.componentId === 'hero.split')).toMatchObject({
      state: 'refused',
      reason: `“Plaque hero” ${WHY}`
    });
    expect(rebuildReviewStops(tenure)).toEqual([]);
  });

  it('stops a release whose section changed since it was read, or that offers one no design can be', () => {
    const stale = release(
      {},
      hero((c) => ({ ...c, source: `${c.source}\n` }))
    );
    expect(rebuildReviewStops(stale)).toEqual([
      `broadsheet's hero.split changed since its rebuildReview: read it again, then declare ${rebuildImplementation(heroOf(stale))}.`
    ]);
    const excluded = release({}, (c) => (c.componentId === 'shell.footer' ? declare(c, 'reviewed') : c));
    expect(rebuildReviewStops(excluded)).toEqual([
      expect.stringMatching(/^broadsheet's shell\.footer declares a rebuildReview that can't apply: “.+” is the site’s shared footer/)
    ]);
    // One that says itself why it is refused is held to its code all the same.
    const footer = (change: (c: ComponentDefinition) => ComponentDefinition) =>
      rebuildReviewStops(release({}, (c) => (c.componentId === 'shell.footer' ? change(declare(c, { refused: WHY })) : c)));
    expect(footer((c) => c)).toEqual([]);
    expect(footer((c) => ({ ...c, source: `${c.source}\n` }))).toEqual([
      expect.stringContaining('shell.footer changed since its rebuildReview')
    ]);
  });

  it('reports the declaration to paste for a named section, and an error while one is stale or the section isn’t there', () => {
    const undeclared = release({}, ship('broadsheet'));
    const { lines, errors } = rebuildReport(undeclared, ['hero.split']);
    // What it prints is what makes the section count.
    expect(lines).toEqual([
      `${broadsheet.name} 1.0.0`,
      '  hero.split: not reviewed',
      `    "rebuildReview": { "implementation": "${heroOf(broadsheet).rebuildReview!.implementation}" }`
    ]);
    expect(errors).toEqual([]);
    // A refusal is printed with its reason, never as a declaration that would offer the section.
    const refused = rebuildReport(release({ id: 'tenure' }, ship('tenure', { refused: WHY })), ['hero.split']).lines.at(-1)!;
    expect(JSON.parse(`{${refused}}`).rebuildReview).toEqual({ implementation: expect.stringMatching(/^[0-9a-f]{64}$/), refused: WHY });
    // Nor is one printed that the loader would refuse.
    const depends = release(
      {},
      hero(({ rebuildReview: _review, ...c }) => ({ ...c, dependencies: ['broadsheet.block.slideshow'] }))
    );
    expect(rebuildReport(depends, ['hero.split']).lines.at(-1)).toContain('depends on other components');
    const all = rebuildReport(broadsheet).lines;
    expect(all).toHaveLength(1 + rebuildRows(broadsheet).length);
    expect(all).toContain('  hero.split: offered');
    const stale = rebuildReport(
      release(
        {},
        hero((c) => ({ ...c, source: `${c.source}\n` }))
      )
    );
    expect(stale.lines).toContain('  hero.split: changed since it was reviewed');
    expect(stale.errors).toHaveLength(1);
    expect(rebuildReport(broadsheet, ['hero.nope'])).toEqual({
      lines: [],
      errors: [`${broadsheet.name} 1.0.0 has no code section hero.nope.`]
    });
  });
});
