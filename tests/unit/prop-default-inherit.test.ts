// A placement of a project component keeps only the values set on it: the rest follow the component's current
// defaults, so a changed default reaches every placement that never set its own (#2831).
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { inheritsDefault } from '@engine/install';
import { contentModeRefusal } from '@pipeline/content-mode';
import { canEditOperation } from '@shared/live/capabilities';
import { agentProps, inheritedProps } from '../../src/agent/context';
import { rowsFromProperties, sourceDefaults } from '../../src/renderer/src/lib/prop-schema';
import type { CodePropsTaken } from '@shared/api';
import { validateState } from '@pipeline/validate';
import { homeHeading } from '@shared/first-steps';
import { formToolDescription } from '@generator/webmcp';

const SOURCE = "<script>\n  let { label = 'CUSTOM_EXTENSION_V1' } = $props();\n</script>\n\n<p>{label}</p>\n";
const SOURCE_V2 = SOURCE.replace('CUSTOM_EXTENSION_V1', 'CUSTOM_EXTENSION_V2');
const properties = (value: string) => ({ label: { type: 'string', label: 'Label', default: value } });

const pageFile = (s: ProjectState, pageId: string) =>
  s.pages[pageId].route === '/' ? 'src/routes/+page.svelte' : `src/routes${s.pages[pageId].route}+page.svelte`;

function setup() {
  let s: ProjectState = createStarterState('blank', 'Test Studio', false);
  const home = s.site.homePageId;
  s = applyOperations(s, [{ type: 'page.create', title: 'Methods', route: '/methods/' }]).state;
  const methods = Object.keys(s.pages).find((id) => id !== home)!;
  const made = applyOperations(s, [
    { type: 'component.createCode', name: 'BuildStamp', source: SOURCE, properties: properties('CUSTOM_EXTENSION_V1') }
  ]);
  s = made.state;
  const defId = made.results[0].definitionId as string;
  const placed = applyOperations(s, [
    { type: 'node.insert', owner: { kind: 'page', id: home }, definitionId: defId },
    { type: 'node.insert', owner: { kind: 'page', id: methods }, definitionId: defId }
  ]);
  s = placed.state;
  return { s, home, methods, defId, homeNode: placed.results[0].nodeId as string, methodsNode: placed.results[1].nodeId as string };
}

const props = (s: ProjectState, pageId: string, nodeId: string) => (s.pages[pageId].nodes[nodeId] as InstanceNode).props;

describe('component property defaults on placements (#2831)', () => {
  it('stores no copy of the defaults on a new placement', () => {
    const { s, home, homeNode } = setup();
    expect(Object.hasOwn(props(s, home, homeNode), 'label')).toBe(false);
  });

  it('shows a changed default on untouched placements and keeps overrides', () => {
    let { s, home, methods, defId, homeNode, methodsNode } = setup();
    s = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: homeNode, prop: 'label', value: 'HOME_OVERRIDE_KEEP' }
    ]).state;
    s = applyOperations(s, [
      { type: 'component.updateSource', definitionId: defId, source: SOURCE_V2, properties: properties('CUSTOM_EXTENSION_V2') }
    ]).state;
    expect(props(s, home, homeNode).label).toBe('HOME_OVERRIDE_KEEP');
    expect(Object.hasOwn(props(s, methods, methodsNode), 'label')).toBe(false);
    const files = generateProject(s, { instrument: false });
    expect(files.get(pageFile(s, methods))).toContain('CUSTOM_EXTENSION_V2');
    expect(files.get(pageFile(s, methods))).not.toContain('CUSTOM_EXTENSION_V1');
    expect(files.get(pageFile(s, home))).toContain('HOME_OVERRIDE_KEEP');
    expect(files.get(pageFile(s, home))).not.toContain('CUSTOM_EXTENSION_V2');
  });

  it('follows a default set in Properties (component.setPropDefault)', () => {
    let { s, methods, defId, methodsNode } = setup();
    s = applyOperations(s, [{ type: 'component.setPropDefault', definitionId: defId, prop: 'label', value: 'FROM_PROPERTIES' }]).state;
    expect(generateProject(s, { instrument: false }).get(pageFile(s, methods))).toContain('FROM_PROPERTIES');
    expect(Object.hasOwn(props(s, methods, methodsNode), 'label')).toBe(false);
  });

  it('resets an override so the placement follows the default again', () => {
    let { s, home, defId, homeNode } = setup();
    const owner = { kind: 'page' as const, id: home };
    s = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: homeNode, prop: 'label', value: 'HOME_OVERRIDE_KEEP' }]).state;
    s = applyOperations(s, [{ type: 'instance.resetProp', owner, nodeId: homeNode, prop: 'label' }]).state;
    expect(Object.hasOwn(props(s, home, homeNode), 'label')).toBe(false);
    s = applyOperations(s, [{ type: 'component.setPropDefault', definitionId: defId, prop: 'label', value: 'CUSTOM_EXTENSION_V2' }]).state;
    expect(generateProject(s, { instrument: false }).get(pageFile(s, home))).toContain('CUSTOM_EXTENSION_V2');
  });

  it('refuses to reset a property the component does not have', () => {
    const { s, home, homeNode } = setup();
    expect(() =>
      applyOperations(s, [{ type: 'instance.resetProp', owner: { kind: 'page', id: home }, nodeId: homeNode, prop: 'nope' }])
    ).toThrow(/no property "nope"/);
  });

  it('keeps an override that equals the old default when the default changes', () => {
    let { s, home, defId, homeNode } = setup();
    s = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: homeNode, prop: 'label', value: 'CUSTOM_EXTENSION_V1' }
    ]).state;
    s = applyOperations(s, [{ type: 'component.setPropDefault', definitionId: defId, prop: 'label', value: 'CUSTOM_EXTENSION_V2' }]).state;
    expect(props(s, home, homeNode).label).toBe('CUSTOM_EXTENSION_V1');
    expect(generateProject(s, { instrument: false }).get(pageFile(s, home))).toContain('CUSTOM_EXTENSION_V1');
  });

  it('keeps a list on each placement and refuses to reset one', () => {
    let s: ProjectState = createStarterState('blank', 'Test Studio', false);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const listed = {
      title: { type: 'string', label: 'Title', default: 'Hi' },
      items: {
        type: 'list',
        label: 'Items',
        itemLabel: 'Item',
        fields: { text: { type: 'string', label: 'Text', default: '' } },
        default: [{ id: 'i_one', text: 'One' }]
      }
    };
    const made = applyOperations(s, [{ type: 'component.createCode', name: 'Listed', source: '<p>x</p>\n', properties: listed }]);
    s = made.state;
    const placed = applyOperations(s, [{ type: 'node.insert', owner, definitionId: made.results[0].definitionId as string }]);
    s = placed.state;
    const nodeId = placed.results[0].nodeId as string;
    const own = props(s, owner.id, nodeId);
    expect(Object.keys(own)).toEqual(['items']);
    expect((own.items as Array<{ text: string }>).map((it) => it.text)).toEqual(['One']);
    // New items still land on the placement's own list.
    s = applyOperations(s, [{ type: 'instance.listInsert', owner, nodeId, prop: 'items', item: { text: 'Two' } }]).state;
    expect((props(s, owner.id, nodeId).items as Array<{ text: string }>).map((it) => it.text)).toEqual(['One', 'Two']);
    expect(() => applyOperations(s, [{ type: 'instance.resetProp', owner, nodeId, prop: 'items' }])).toThrow(/is a list/);
  });

  it('still copies a theme section’s sample content onto its placement', () => {
    const s: ProjectState = createStarterState('business', 'Test Studio', false);
    const def = Object.values(s.components).find(
      (d) => d.owner === 'theme' && d.category !== 'shell' && Object.values(d.properties).some((p) => p.type === 'string')
    );
    expect(def).toBeDefined();
    const placed = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, definitionId: def!.id }]);
    const node = placed.state.pages[s.site.homePageId].nodes[placed.results[0].nodeId as string] as InstanceNode;
    const scalar = Object.entries(def!.properties).find(([, p]) => p.type === 'string')![0];
    expect(Object.hasOwn(node.props, scalar)).toBe(true);
    expect(inheritsDefault(def!, scalar, node.props)).toBe(false);
  });

  it('says which properties follow the component default', () => {
    const { s, defId } = setup();
    const def = s.components[defId];
    expect(inheritsDefault(def, 'label', {})).toBe(true);
    expect(inheritsDefault(def, 'label', { label: 'Mine' })).toBe(true);
    expect(inheritsDefault(def, 'label', { label: { $prop: 'outer' } })).toBe(false);
    expect(inheritsDefault(def, 'missing', {})).toBe(false);
  });

  it('lets Content mode and collaborators reset, never copy editors', () => {
    let { s, home, homeNode } = setup();
    const owner = { kind: 'page' as const, id: home };
    s = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: homeNode, prop: 'label', value: 'HOME_OVERRIDE_KEEP' }]).state;
    const content: ProjectState = { ...s, manifest: { ...s.manifest, editingMode: 'content' } };
    expect(contentModeRefusal(content, [{ type: 'instance.resetProp', owner, nodeId: homeNode, prop: 'label' }])).toBeNull();
    // Content mode keeps shown text from being emptied: a reset to an empty default is the same change, refused.
    const emptyDefault: ProjectState = structuredClone(content);
    (
      emptyDefault.components[(s.pages[home].nodes[homeNode] as InstanceNode).definitionId].properties.label as { default: unknown }
    ).default = '';
    expect(contentModeRefusal(emptyDefault, [{ type: 'instance.resetProp', owner, nodeId: homeNode, prop: 'label' }])).not.toBeNull();
    expect(canEditOperation('collaborator', 'instance.resetProp')).toBe(true);
    expect(canEditOperation('copy-editor', 'instance.resetProp')).toBe(false);
  });

  it('shows the assistant the default a placement inherits', () => {
    const { s, home, defId, homeNode } = setup();
    expect(agentProps(s.components[defId], props(s, home, homeNode), s.pages, true)).toEqual({ label: 'CUSTOM_EXTENSION_V1' });
    expect(inheritedProps(s.components[defId], props(s, home, homeNode))).toEqual(['label']);
    // A design read as stored leaves inherited values out, so writing it back keeps them following the default.
    expect(agentProps(s.components[defId], props(s, home, homeNode), s.pages, false, false)).toEqual({});
  });

  describe('a default changed in the code alone', () => {
    const taken = (label: unknown): CodePropsTaken => ({ props: [{ name: 'label', default: { value: label } }], handed: false, axes: [] });
    const rows = (value: string) => rowsFromProperties(properties(value));
    const saved = (value: string): Record<string, unknown> => properties(value);

    it('moves the property default with the literal the code writes', () => {
      const next = sourceDefaults(
        rows('CUSTOM_EXTENSION_V1'),
        saved('CUSTOM_EXTENSION_V1'),
        taken('CUSTOM_EXTENSION_V1'),
        taken('CUSTOM_EXTENSION_V2')
      );
      expect(next[0].schema.default).toBe('CUSTOM_EXTENSION_V2');
    });

    it('follows a property renamed with the prop it reads, and a choice the code picks', () => {
      const renamed = rowsFromProperties(properties('CUSTOM_EXTENSION_V1')).map((r) => ({ ...r, name: 'title' }));
      const next = sourceDefaults(renamed, saved('CUSTOM_EXTENSION_V1'), taken('CUSTOM_EXTENSION_V1'), {
        props: [{ name: 'title', default: { value: 'CUSTOM_EXTENSION_V2' } }],
        handed: false,
        axes: []
      });
      expect(next[0].schema.default).toBe('CUSTOM_EXTENSION_V2');
      const tone = {
        label: {
          type: 'enum',
          label: 'Tone',
          default: 'light',
          options: [
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' }
          ]
        }
      };
      expect(sourceDefaults(rowsFromProperties(tone), tone, taken('light'), taken('dark'))[0].schema.default).toBe('dark');
      const unknown = rowsFromProperties(tone);
      expect(sourceDefaults(unknown, tone, taken('light'), taken('neon'))).toBe(unknown);
      // A date property takes a calendar date from the code, never other text.
      const when = { label: { type: 'string', label: 'When', format: 'date', default: '2026-01-01' } };
      const dated = rowsFromProperties(when);
      expect(sourceDefaults(dated, when, taken('2026-01-01'), taken('TBD'))).toBe(dated);
      expect(sourceDefaults(dated, when, taken('2026-01-01'), taken('2026-02-30'))).toBe(dated);
      expect(sourceDefaults(dated, when, taken('2026-01-01'), taken('2026-03-01'))[0].schema.default).toBe('2026-03-01');
    });

    it('leaves the rows alone when the code’s default did not change, or Properties already disagreed', () => {
      const same = rows('CUSTOM_EXTENSION_V1');
      const was = saved('CUSTOM_EXTENSION_V1');
      expect(sourceDefaults(same, was, taken('CUSTOM_EXTENSION_V1'), taken('CUSTOM_EXTENSION_V1'))).toBe(same);
      // Properties edited in the same save: its default wins.
      const edited = rows('FROM_PROPERTIES');
      expect(sourceDefaults(edited, was, taken('CUSTOM_EXTENSION_V1'), taken('CUSTOM_EXTENSION_V2'))).toBe(edited);
      // Already apart from the code, even when edited back to the old literal in the same save: Properties wins.
      const back = rows('CUSTOM_EXTENSION_V1');
      expect(sourceDefaults(back, saved('FROM_PROPERTIES'), taken('CUSTOM_EXTENSION_V1'), taken('CUSTOM_EXTENSION_V2'))).toBe(back);
      // A default of another kind, or one the code works out, is for Declare from code to report.
      expect(sourceDefaults(same, was, taken('CUSTOM_EXTENSION_V1'), taken(7))).toBe(same);
      expect(
        sourceDefaults(same, was, taken('CUSTOM_EXTENSION_V1'), { props: [{ name: 'label', computed: true }], handed: false, axes: [] })
      ).toBe(same);
      expect(sourceDefaults(same, was, null, taken('CUSTOM_EXTENSION_V2'))).toBe(same);
    });

    it('reaches the placements that follow the default once saved', () => {
      let { s, home, methods, defId, homeNode } = setup();
      s = applyOperations(s, [
        { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: homeNode, prop: 'label', value: 'HOME_OVERRIDE_KEEP' }
      ]).state;
      const synced = sourceDefaults(
        rowsFromProperties(s.components[defId].properties),
        s.components[defId].properties,
        taken('CUSTOM_EXTENSION_V1'),
        taken('CUSTOM_EXTENSION_V2')
      );
      const schema = Object.fromEntries(synced.map((r) => [r.name, r.schema]));
      s = applyOperations(s, [{ type: 'component.updateSource', definitionId: defId, source: SOURCE_V2, properties: schema }]).state;
      const files = generateProject(s, { instrument: false });
      expect(files.get(pageFile(s, methods))).toContain('CUSTOM_EXTENSION_V2');
      expect(files.get(pageFile(s, home))).toContain('HOME_OVERRIDE_KEEP');
    });
  });

  describe('other ways a placement comes to be, and what reads it', () => {
    const code = (s: ProjectState, name: string, props: Record<string, unknown>) => {
      const made = applyOperations(s, [{ type: 'component.createCode', name, source: '<p>x</p>\n', properties: props }]);
      return { s: made.state, id: made.results[0].definitionId as string };
    };

    it('leaves a property nothing carries into following the default after a design change', () => {
      let { s, home, homeNode } = setup();
      const other = code(s, 'Notice', { note: { type: 'string', label: 'Note', default: 'Welcome' } });
      s = applyOperations(other.s, [
        { type: 'instance.swapComponent', owner: { kind: 'page', id: home }, nodeId: homeNode, definitionId: other.id, allowDrops: true }
      ]).state;
      const node = s.pages[home].nodes[homeNode] as InstanceNode;
      expect(node.definitionId).toBe(other.id);
      expect(Object.hasOwn(node.props, 'note')).toBe(false);
      s = applyOperations(s, [{ type: 'component.setPropDefault', definitionId: other.id, prop: 'note', value: 'Hello' }]).state;
      expect(generateProject(s, { instrument: false }).get(pageFile(s, home))).toContain('Hello');
    });

    it('checks an inherited picture for its description, and reads an inherited heading', () => {
      let s: ProjectState = createStarterState('business', 'Test Studio', false);
      const home = s.site.homePageId;
      const image = {
        id: 'a_room',
        name: 'Room',
        file: 'static/assets/room.jpg',
        mime: 'image/jpeg',
        bytes: 1,
        width: 10,
        height: 10,
        hash: 'x',
        kind: 'image' as const,
        createdAt: ''
      };
      s.assets.assets[image.id] = image;
      const made = code(s, 'Banner', {
        heading: { type: 'string', label: 'Heading', default: 'Welcome aboard' },
        picture: { type: 'image', label: 'Picture', default: { assetId: image.id, alt: '' } }
      });
      const placed = applyOperations(made.s, [{ type: 'node.insert', owner: { kind: 'page', id: home }, definitionId: made.id, index: 0 }]);
      s = placed.state;
      const nodeId = placed.results[0].nodeId as string;
      expect(Object.keys((s.pages[home].nodes[nodeId] as InstanceNode).props)).toEqual([]);
      expect(validateState(s).filter((d) => d.code === 'ALT_MISSING' && d.nodeId === nodeId)).toHaveLength(1);
      // Leading the page: the kit's hero, whose heading is the page's H1, would lead before it (#6420).
      const alone = { ...s, pages: { ...s.pages, [home]: { ...s.pages[home], rootIds: [nodeId] } } };
      expect(homeHeading(alone)).toMatchObject({ nodeId, value: 'Welcome aboard' });
      expect(formToolDescription(s, s.pages[home].nodes[nodeId] as InstanceNode)).toContain('Welcome aboard');
    });
  });
});
