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
import { STYLE_PROP_MAP } from '@shared/styles';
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
      { kind: 'styles', part: part.label, controls: [STYLE_PROP_MAP[dropped].label] },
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

  it('says a new version changes how its sections look when its code, design or variant styles change, and not for its details', () => {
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
  });
});

describe('the offer', () => {
  it('lists each update with what it changes and the version it would take', () => {
    const s = beforeActionStyle();
    const offer = themeUpdates(s).available.find((u) => u.id === HEADER);
    expect(offer).toEqual({
      id: HEADER,
      name: s.components[HEADER].name,
      hash: definitionHash(current(HEADER)),
      changes: { adds: [{ kind: 'setting', label: 'Action style', options: ['Filled button', 'Outlined button'] }], redesigned: false }
    });
  });

  it('takes the version it was listed with, and refuses one its theme has changed since', () => {
    const s = beforeActionStyle();
    const offer = themeUpdates(s).available.find((u) => u.id === HEADER)!;
    const taken = applyOperations(s, [{ type: 'theme.refresh', definitionIds: [HEADER], expected: { [HEADER]: offer.hash } }]);
    expect(taken.results[0].updated).toEqual([HEADER]);
    expect(definitionHash(taken.state.components[HEADER])).toBe(offer.hash);

    // A release installed after the list was shown ships another header: what it changes was never shown, so it waits.
    const foundation = getTheme('foundation');
    const later = {
      ...foundation,
      version: '9.0.0',
      components: foundation.components.map((c) => (c.id === HEADER ? { ...c, description: `${c.description} Newer.` } : c))
    };
    registerPacks([...listThemes().filter((p) => p.id !== 'foundation'), later]);
    expect(themeUpdates(s).available.find((u) => u.id === HEADER)?.hash).not.toBe(offer.hash);
    expect(() => applyOperations(s, [{ type: 'theme.refresh', definitionIds: [HEADER], expected: { [HEADER]: offer.hash } }])).toThrow(
      /has changed in its theme since its update was listed/
    );
    // Without a version named (the assistant, which reads the newer version as it calls), it takes the one there now.
    expect(applyOperations(s, [{ type: 'theme.refresh', definitionIds: [HEADER] }]).results[0].updated).toEqual([HEADER]);
  });
});
