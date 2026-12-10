/**
 * What a theme component's update changes, as Project health lists it before the author takes it (#5358): what it adds,
 * by the labels the Inspector shows, whether it changes how its sections look, and the version it would take, worked
 * out with the offer itself. Taking it names that version, so a theme that ships another meanwhile is refused.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { definitionHash } from '@shared/definition-hash';
import { STYLE_PROP_MAP, styleControlLabel } from '@shared/styles';
import { applyOperations } from '@pipeline/apply';
import { themeUpdates } from '@engine/theme-updates';
import { themeUpdatePreview } from '@engine/theme-update-changes';
import { restorePacks } from './fixtures/packs';

const HEADER = getTheme('foundation').components.find((c) => c.componentId === 'shell.header')!.id;
const current = (id: string) => getTheme('foundation').components.find((c) => c.id === id)!;
const HERO = 'foundation.hero.split';

/** A business site whose header was installed before it had its Action style, as the theme shipped it then. */
function beforeActionStyle(): ProjectState {
  const s = structuredClone(createStarterState('business', 'Test', false));
  const header = s.components[HEADER];
  delete (header.properties as Record<string, unknown>).ctaStyle;
  delete (s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode).props.ctaStyle;
  s.themeLock.components[HEADER].hash = definitionHash(header);
  return s;
}

afterEach(() => restorePacks());

describe('what an update changes, by the labels the author sees', () => {
  it('names a new setting with its choices', () => {
    const s = beforeActionStyle();
    const preview = themeUpdatePreview(s.components[HEADER], current(HEADER));
    expect(preview.adds).toEqual([{ kind: 'setting', label: 'Action style', options: ['Filled button', 'Outlined button'] }]);
    // The header's code is the same: only the setting is new.
    expect(preview.redesigned).toBe(false);
  });

  it('names new choices, item fields, parts, style controls, variants and slots by their labels', () => {
    const was = structuredClone(current(HERO));
    const next = structuredClone(was);
    const [, schema] = Object.entries(next.properties).find(([, p]) => p.type === 'enum')! as [
      string,
      Extract<(typeof next.properties)[string], { type: 'enum' }>
    ];
    schema.options = [...schema.options, { value: 'extra', label: 'Extra choice' }];
    next.parts = { ...next.parts, badge: { nodeId: next.parts.root.nodeId, label: 'Badge' } };
    next.slots = { ...next.slots, aside: { label: 'Aside' } };
    next.variantAxes = {
      ...next.variantAxes,
      density: { label: 'Density', default: 'roomy', options: { roomy: { label: 'Roomy' }, tight: { label: 'Tight' } } }
    } as never;
    const [partId, part] = Object.entries(next.parts).find(([, p]) => (p.styleControls?.length ?? 0) > 1)!;
    const dropped = part.styleControls!.find((c) => c !== 'background' && c !== 'aspectRatio' && Object.hasOwn(STYLE_PROP_MAP, c))!;
    was.parts[partId].styleControls = part.styleControls!.filter((c) => c !== dropped);
    const adds = themeUpdatePreview(was, next).adds;
    expect(adds).toEqual([
      { kind: 'options', setting: schema.label, options: ['Extra choice'] },
      { kind: 'parts', labels: ['Badge'] },
      { kind: 'styles', part: part.label, controls: [styleControlLabel(dropped)] },
      { kind: 'variants', axis: 'Density', options: ['Roomy', 'Tight'], added: true },
      { kind: 'slots', labels: ['Aside'] }
    ]);

    // A grid's cards gain a field with its choices, and one they have gains a choice.
    const grid = structuredClone(current('foundation.features.grid'));
    const newer = structuredClone(grid);
    const [list, listSchema] = Object.entries(newer.properties).find(([, p]) => p.type === 'list' && !p.feed)! as [
      string,
      Extract<(typeof newer.properties)[string], { type: 'list' }>
    ];
    listSchema.fields.tone = {
      type: 'enum',
      label: 'Tone',
      default: 'calm',
      options: [
        { value: 'calm', label: 'Calm' },
        { value: 'loud', label: 'Loud' }
      ]
    } as never;
    const older = structuredClone(newer);
    (older.properties[list] as typeof listSchema).fields.tone = {
      type: 'enum',
      label: 'Tone',
      default: 'calm',
      options: [{ value: 'calm', label: 'Calm' }]
    } as never;
    expect(themeUpdatePreview(grid, newer).adds).toEqual([
      { kind: 'field', setting: listSchema.label, label: 'Tone', each: true, options: ['Calm', 'Loud'] }
    ]);
    expect(themeUpdatePreview(older, newer).adds).toEqual([
      { kind: 'options', setting: listSchema.label, field: 'Tone', options: ['Loud'] }
    ]);
  });

  it('names new options on variants the installed version has', () => {
    const was = structuredClone(current(HERO));
    was.variantAxes = { tone: { label: 'Tone', default: 'light', options: { light: { label: 'Light' } } } } as never;
    const next = structuredClone(was);
    next.variantAxes!.tone.options.dark = { label: 'Dark' };
    expect(themeUpdatePreview(was, next).adds).toEqual([{ kind: 'variants', axis: 'Tone', options: ['Dark'], added: false }]);
  });

  it('names a new field of an object setting, and style controls as the Inspector names them', () => {
    const was = structuredClone(current(HERO));
    was.properties.details = { type: 'object', label: 'Image details', default: {}, fields: {} } as never;
    was.parts.root.styleControls = ['color'];
    const next = structuredClone(was);
    (next.properties.details as unknown as { fields: Record<string, unknown> }).fields.caption = {
      type: 'enum',
      label: 'Caption',
      default: 'below',
      options: [{ value: 'below', label: 'Below' }]
    };
    next.parts.root.styleControls = ['color', 'fontSize'];
    expect(themeUpdatePreview(was, next).adds).toEqual([
      { kind: 'field', setting: 'Image details', label: 'Caption', each: false, options: ['Below'] },
      { kind: 'styles', part: next.parts.root.label, controls: ['Text size'] }
    ]);
  });

  it('describes a release whose choices or style controls hold something unreadable by the rest, rather than failing', () => {
    const was = structuredClone(current(HERO));
    const next = structuredClone(was);
    next.properties.shade = {
      type: 'enum',
      label: 'Shade',
      default: 'dark',
      options: [null, { value: 'dark', label: 'Dark' }, { value: 3 }]
    } as never;
    expect(themeUpdatePreview(was, next).adds).toEqual([{ kind: 'setting', label: 'Shade', options: ['Dark'] }]);
    const styled = structuredClone(was);
    styled.parts.root.styleControls = ['color'];
    const restyled = structuredClone(styled);
    restyled.parts.root.styleControls = ['color', 'fontSize', null] as never;
    expect(themeUpdatePreview(styled, restyled).adds).toEqual([{ kind: 'styles', part: styled.parts.root.label, controls: ['Text size'] }]);
    // Nothing it can name, nothing said.
    const unnamed = structuredClone(styled);
    unnamed.parts.root.styleControls = ['color', null] as never;
    expect(themeUpdatePreview(styled, unnamed).adds).toEqual([]);
  });

  it('says a new version changes how it looks when its code, design, variant styles or parts change, and not for its details', () => {
    const hero = current(HERO);
    expect(themeUpdatePreview(hero, { ...hero, source: `${hero.source ?? ''}\n<!-- newer -->\n` })).toEqual({ adds: [], redesigned: true });
    // Its description, tags and release say nothing about how it looks.
    expect(
      themeUpdatePreview(hero, {
        ...hero,
        description: 'A newer description',
        tags: [...hero.tags, 'newer'],
        provenance: { ...hero.provenance, packVersion: '9.0.0' }
      })
    ).toEqual({ adds: [], redesigned: false });
    const styled = structuredClone(hero);
    styled.variantAxes = { tone: { label: 'Tone', default: 'light', options: { light: { label: 'Light' } } } } as never;
    const restyled = structuredClone(styled);
    restyled.variantAxes!.tone.options.light.styles = { root: { base: { color: '#000' } } } as never;
    expect(themeUpdatePreview(styled, restyled).redesigned).toBe(true);
    // A variant's new label is not a new look.
    const relabelled = structuredClone(styled);
    relabelled.variantAxes!.tone.options.light.label = 'Pale';
    expect(themeUpdatePreview(styled, relabelled).redesigned).toBe(false);
    // A part drawn on another element takes its saved styles there; a new label for it changes nothing drawn.
    const moved = structuredClone(hero);
    moved.parts.root = { ...moved.parts.root, nodeId: `${moved.parts.root.nodeId}-moved` };
    expect(themeUpdatePreview(hero, moved).redesigned).toBe(true);
    const renamed = structuredClone(hero);
    renamed.parts.root = { ...renamed.parts.root, label: 'Whole section' };
    expect(themeUpdatePreview(hero, renamed).redesigned).toBe(false);
    // A layout value drawn from another default is a new look; its new label or quick choices are not.
    const split = structuredClone(hero);
    split.parts.root.variables = { split: { css: '--hero-split', kind: 'number', label: 'Split', min: 20, max: 80, default: 50 } };
    const wider = structuredClone(split);
    wider.parts.root.variables!.split.default = 60;
    expect(themeUpdatePreview(split, wider).redesigned).toBe(true);
    const narrower = structuredClone(split);
    narrower.parts.root.variables!.split.min = 30;
    expect(themeUpdatePreview(split, narrower).redesigned).toBe(true);
    const relabelledSplit = structuredClone(split);
    relabelledSplit.parts.root.variables!.split = {
      ...relabelledSplit.parts.root.variables!.split,
      label: 'Image width',
      presets: [{ value: 50, label: 'Even' }]
    };
    expect(themeUpdatePreview(split, relabelledSplit).redesigned).toBe(false);

    // A design's tree: what it draws is a new look, what Reset restores (startStyles) is not.
    const tree = (styles: object, startStyles?: object) =>
      ({
        ...hero,
        kind: 'managed',
        source: undefined,
        tree: { rootIds: ['a'], nodes: { a: { id: 'a', kind: 'element', tag: 'div', styles, startStyles } } }
      }) as never;
    const design = tree({ base: { color: '#111' } });
    expect(themeUpdatePreview(design, tree({ base: { color: '#222' } })).redesigned).toBe(true);
    expect(themeUpdatePreview(design, tree({ base: { color: '#111' } }, { base: { color: '#333' } })).redesigned).toBe(false);
    // So is the UI state a design reads.
    expect(
      themeUpdatePreview(design, { ...(design as object), state: { open: { type: 'boolean', default: false } } } as never).redesigned
    ).toBe(true);
  });
});

describe('the offer', () => {
  it('lists each update with what it changes, the version installed and the one it would take', () => {
    const s = beforeActionStyle();
    const offer = themeUpdates(s).available.find((u) => u.id === HEADER);
    expect(offer).toEqual({
      id: HEADER,
      name: s.components[HEADER].name,
      from: definitionHash(s.components[HEADER]),
      to: definitionHash(current(HEADER)),
      changes: { adds: [{ kind: 'setting', label: 'Action style', options: ['Filled button', 'Outlined button'] }], redesigned: false }
    });
  });

  it('takes the version it was listed with, and refuses one its theme has changed since', () => {
    const s = beforeActionStyle();
    const offer = themeUpdates(s).available.find((u) => u.id === HEADER)!;
    const listed = { [HEADER]: { from: offer.from, to: offer.to } };
    const taken = applyOperations(s, [{ type: 'theme.refresh', definitionIds: [HEADER], expected: listed }]);
    expect(taken.results[0].updated).toEqual([HEADER]);
    expect(definitionHash(taken.state.components[HEADER])).toBe(offer.to);

    // A release installed after the list was shown ships another header: what it changes was never shown, so it waits.
    const foundation = getTheme('foundation');
    const later = {
      ...foundation,
      version: '9.0.0',
      components: foundation.components.map((c) => (c.id === HEADER ? { ...c, description: `${c.description} Newer.` } : c))
    };
    registerPacks([...listThemes().filter((p) => p.id !== 'foundation'), later]);
    expect(themeUpdates(s).available.find((u) => u.id === HEADER)?.to).not.toBe(offer.to);
    expect(() => applyOperations(s, [{ type: 'theme.refresh', definitionIds: [HEADER], expected: listed }])).toThrow(
      /has changed since its update was listed/
    );
    // Without a version named (an operation that reads the newer version as it is sent), it takes the one there now.
    expect(applyOperations(s, [{ type: 'theme.refresh', definitionIds: [HEADER] }]).results[0].updated).toEqual([HEADER]);
  });

  it('refuses an update whose installed copy changed since it was listed', () => {
    const s = beforeActionStyle();
    const offer = themeUpdates(s).available.find((u) => u.id === HEADER)!;
    // Another checkout of the project brought in a header between the two, as the theme shipped it then.
    const other = structuredClone(s);
    other.components[HEADER].description = `${other.components[HEADER].description} In between.`;
    other.themeLock.components[HEADER].hash = definitionHash(other.components[HEADER]);
    expect(themeUpdates(other).available.find((u) => u.id === HEADER)?.to).toBe(offer.to);
    expect(() =>
      applyOperations(other, [
        { type: 'theme.refresh', definitionIds: [HEADER], expected: { [HEADER]: { from: offer.from, to: offer.to } } }
      ])
    ).toThrow(/has changed since its update was listed/);
  });

  it('holds an update whose newer version it cannot read, and offers the rest', () => {
    const s = beforeActionStyle();
    // The hero has an update too.
    s.components[HERO].description = 'An older description';
    s.themeLock.components[HERO].hash = definitionHash(s.components[HERO]);
    // The header's placement chose a logo size the newer header still offers, after an entry its manifest let through.
    const root = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    const sizes = (current(HEADER).properties.logoSize as { options: Array<{ value: string }> }).options;
    root.props.logoSize = sizes[sizes.length - 1].value;
    const foundation = getTheme('foundation');
    const later = {
      ...foundation,
      version: '9.0.0',
      components: foundation.components.map((c) =>
        c.id === HEADER ? { ...c, properties: { ...c.properties, logoSize: { ...c.properties.logoSize, options: [null, ...sizes] } } } : c
      )
    } as typeof foundation;
    registerPacks([...listThemes().filter((p) => p.id !== 'foundation'), later]);
    const updates = themeUpdates(s);
    expect(updates.kept.find((k) => k.id === HEADER)?.reason).toBe('What its theme’s newer version changes could not be read.');
    expect(updates.available.map((u) => u.id)).toContain(HERO);
    expect(updates.available.map((u) => u.id)).not.toContain(HEADER);
  });

  it('takes only the updates listed, each checked', () => {
    const s = beforeActionStyle();
    // The hero has an update too, which nobody was shown.
    s.components[HERO].description = 'An older description';
    s.themeLock.components[HERO].hash = definitionHash(s.components[HERO]);
    const all = themeUpdates(s).available;
    expect(all.map((u) => u.id)).toEqual(expect.arrayContaining([HEADER, HERO]));
    const header = all.find((u) => u.id === HEADER)!;
    const hero = all.find((u) => u.id === HERO)!;
    // Named by `expected` alone, only those: never the hero.
    const only = applyOperations(s, [{ type: 'theme.refresh', expected: { [HEADER]: { from: header.from, to: header.to } } }]);
    expect(only.results[0].updated).toEqual([HEADER]);
    // One named without what it was listed with is refused, and so is a batch where any one has changed.
    expect(() =>
      applyOperations(s, [
        { type: 'theme.refresh', definitionIds: [HEADER, HERO], expected: { [HEADER]: { from: header.from, to: header.to } } }
      ])
    ).toThrow(/was not among the updates listed/);
    expect(() =>
      applyOperations(s, [
        {
          type: 'theme.refresh',
          definitionIds: [HEADER, HERO],
          expected: { [HEADER]: { from: header.from, to: header.to }, [HERO]: { from: hero.from, to: header.to } }
        }
      ])
    ).toThrow(/has changed since its update was listed/);
  });
});
