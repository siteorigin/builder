/**
 * Foundation's Contact form, Signup form and Site search take style changes like every other section (#4177): each
 * root declares its controls, so the Inspector offers Style and Hidden at each size, and each declares parts for its
 * intro text, its fields and its button, styled through the placement and written into the website's stylesheet.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { placementStyleControls } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { codeTakesOverrides } from '@engine/tree';
import { installComponent, makeInstance } from '@engine/install';
import { generateProject } from '@generator/index';

const TEXT = ['textStyle', 'color'];
const FIELD = ['textStyle', 'color', 'background', 'border', 'radius', 'paddingBlock', 'paddingInline'];
const FORM_TAIL: Record<string, [string, string[]]> = {
  eyebrow: ['Eyebrow', TEXT],
  heading: ['Heading', TEXT],
  lead: ['Supporting text', TEXT],
  label: ['Field labels', TEXT],
  field: ['Fields', FIELD],
  submit: ['Send button', [...FIELD.slice(0, 5), 'shadow', 'paddingBlock', 'paddingInline']]
};
/** Each component's parts: its label and the controls it declares (the Inspector adds Hidden to each). */
const PARTS: Record<string, Record<string, [string, string[]]>> = {
  'contact.form': { root: ['Form section', ['paddingBlock', 'background']], ...FORM_TAIL },
  'block.signup': {
    root: ['Form card', ['background', 'border', 'radius', 'shadow']],
    inner: ['Card padding', ['paddingBlock', 'paddingInline', 'gap']],
    ...FORM_TAIL
  },
  'site.search': {
    root: ['Search section', ['paddingBlock', 'background']],
    eyebrow: ['Eyebrow', TEXT],
    heading: ['Heading', TEXT],
    lead: ['Supporting text', TEXT],
    label: ['Search box label', TEXT],
    field: ['Search box', ['background', 'border', 'radius', 'shadow', 'paddingBlock', 'paddingInline']],
    query: ['Search text', TEXT],
    submit: ['Search button', ['textStyle', 'color', 'background', 'border', 'radius']]
  }
};

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const place = (s: ProjectState, componentId: string) => {
  const def = s.components[installComponent(s, componentId)];
  const node = makeInstance(def, { eyebrow: 'Eyebrow', heading: 'Heading', lead: 'Lead' });
  home(s).nodes[node.id] = node;
  home(s).rootIds.push(node.id);
  return { def, node };
};
/** Every `so_o` map the page passes, in order. */
const maps = (page: string) => [...page.matchAll(/so_o=\{(\{[^}]*\})\}/g)].map((m) => JSON.parse(m[1]) as Record<string, string>);
const tokens = (cls: string | undefined) => (cls ?? '').split(/\s+/).filter(Boolean);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('Contact form, Signup form and Site search have a Style section (#4177)', () => {
  for (const themeId of ['foundation', 'foundation-alt'])
    for (const [componentId, parts] of Object.entries(PARTS))
      it(`declares its parts and their controls, Hidden included (${themeId} ${componentId})`, () => {
        const s = createStarterState('business', 'Forms Studio', false, themeId);
        const { def } = place(s, componentId);
        expect(codeTakesOverrides(def)).toBe(true);
        expect(Object.keys(def.parts).sort()).toEqual(Object.keys(parts).sort());
        for (const [id, [label, controls]] of Object.entries(parts)) {
          expect(def.parts[id], id).toEqual({ nodeId: id, label, styleControls: controls });
          expect(placementStyleControls(def, id, true), id).toEqual([...controls, 'hidden']);
        }
        // Every part's class reaches an element of the component's own markup.
        for (const id of Object.keys(parts)) expect(def.source, id).toMatch(new RegExp(`so_o\\?\\.${id}\\b`));
      });

  for (const componentId of Object.keys(PARTS))
    it(`styles its parts through the placement, marks them in the preview, and hides it at phone size (${componentId})`, () => {
      const s = createStarterState('business', 'Forms Studio', false);
      const { node } = place(s, componentId);
      const at = { owner: owner(s), nodeId: node.id };
      const set = (partId: string, property: string, value: unknown, scope = 'base') =>
        ({ type: 'node.setStyle', ...at, ...(partId === 'root' ? {} : { partId }), scope, property, value }) as EditOperation;
      const { state } = applyOperations(s, [
        set('root', 'background', '#102030'),
        set('root', 'hidden', true, 'phone'),
        set('heading', 'color', '#203040'),
        set('field', 'background', '#304050'),
        set('submit', 'radius', '0px')
      ]);

      const preview = maps(generateProject(state, { instrument: true }).get('src/routes/+page.svelte')!);
      const marks = preview.find((m) => Object.hasOwn(m, 'submit'))!;
      expect(Object.keys(marks).sort()).toEqual(Object.keys(PARTS[componentId]).sort());
      for (const id of Object.keys(PARTS[componentId]).filter((p) => p !== 'root'))
        expect(tokens(marks[id]), id).toContain(`so-part--${id}`);

      const site = generateProject(state, { instrument: false });
      const page = site.get('src/routes/+page.svelte')!;
      expect(page).not.toContain('so-part--');
      const map = maps(page).find((m) => Object.hasOwn(m, 'submit'))!;
      expect(Object.keys(map).sort()).toEqual(['field', 'heading', 'root', 'submit']);
      const css = [...site.entries()]
        .filter(([p]) => p.endsWith('.css'))
        .map(([, c]) => c)
        .join('\n');
      const cls = (part: string) => tokens(map[part])[0];
      /** A rule for exactly this part's override (three classes, as a code part's) setting this. */
      const rule = (part: string, decl: string) =>
        new RegExp(`(?:^|[\\s,}])\\.${escape(cls(part))}\\.${escape(cls(part))}\\.${escape(cls(part))} \\{[^}]*${decl} !important;`, 'm');
      expect(css).toMatch(rule('root', 'background: #102030'));
      expect(css).toMatch(rule('root', 'display: none'));
      expect(css).toMatch(rule('heading', 'color: #203040'));
      expect(css).toMatch(rule('field', 'background: #304050'));
      expect(css).toMatch(rule('submit', 'border-radius: 0px'));
    });
});
