// The exported site that tests/e2e/design/section-dividers.mjs captures: a blank site with a dark palette whose one
// page holds the divider shapes where authors put them, inside sections of every tone, in cards, and restyled,
// generated exactly as an export generates it. Run by that script through tsx; writes the generated files over the
// site folder it is given.
//
//   npx tsx --tsconfig tsconfig.node.json tests/e2e/design/section-dividers-site.ts /abs/site
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadBundledPacks } from '../../../src/main/packs/installed';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

await loadBundledPacks(resolve(import.meta.dirname, '..', '..', '..'));
const dir = process.argv[2];
if (!dir) throw new Error('usage: section-dividers-site.ts <site folder>');

let s: ProjectState = createStarterState('blank', 'Harbour Lane Studio', false);
const apply = (ops: EditOperation[]) => (s = applyOperations(s, ops).state);
const page = { kind: 'page' as const, id: 'pg_dividers' };
apply([
  { type: 'token.setColorScheme', mode: 'system' },
  { type: 'page.create', pageId: 'pg_dividers', title: 'Dividers', route: '/dividers/' }
]);

let n = 0;
const id = () => `n_dv${(n++).toString().padStart(4, '0')}`;
type Shape = 'line' | 'icon' | 'wave' | 'angle';
type Style = Record<string, unknown>;

/** A basic element inside `parent` (a section's content slot when `slot` is given), styled; returns its ID. */
function add(
  parent: string,
  primitive: 'heading' | 'paragraph' | 'divider' | 'row' | 'grid' | 'container',
  opts: { slot?: string; text?: string; shape?: Shape; styles?: Style } = {}
) {
  const nodeId = id();
  apply([
    {
      type: 'node.insert',
      owner: page,
      parentId: parent,
      newNodeId: nodeId,
      primitive,
      ...(opts.slot ? { slot: opts.slot } : {}),
      ...(opts.text !== undefined ? { text: opts.text } : {}),
      ...(opts.shape ? { shape: opts.shape } : {})
    } as EditOperation
  ]);
  for (const [property, value] of Object.entries(opts.styles ?? {}))
    apply([{ type: 'node.setStyle', owner: page, nodeId, scope: 'base', property, value } as EditOperation]);
  return nodeId;
}

/** A Section of a tone, its content filled by `fill`. */
function section(
  tone: 'default' | 'muted' | 'inverse' | 'brand',
  fill: (put: (primitive: Parameters<typeof add>[1], opts?: Parameters<typeof add>[2]) => string) => void
) {
  const nodeId = id();
  apply([{ type: 'node.insert', owner: page, newNodeId: nodeId, componentId: 'layout.section', variants: { tone } }]);
  fill((primitive, opts = {}) => add(nodeId, primitive, { slot: 'content', ...opts }));
}

/** A heading beside a paragraph, as the issue's section has them under its divider. */
function pair(put: (primitive: Parameters<typeof add>[1], opts?: Parameters<typeof add>[2]) => string, heading: string, body: string) {
  const row = put('row', { styles: { justify: 'space-between', align: 'start' } });
  add(row, 'heading', { text: heading, styles: { maxWidth: '36rem' } });
  add(row, 'paragraph', { text: body, styles: { maxWidth: '26rem' } });
}

// The issue's section: a lead, the divider, then a heading beside a paragraph. One for each decorative shape.
for (const shape of ['wave', 'angle'] as const) {
  section('default', (put) => {
    put('paragraph', {
      text: `In section: ${shape}. Every chassis is milled from a single block of 6063 aluminium and finished by hand.`,
      styles: { textStyle: { token: 'text.lead' }, maxWidth: '40rem' }
    });
    put('divider', { shape });
    pair(
      put,
      'Poron gasket isolation and a 2.2 kg brass internal weight',
      'Every chassis undergoes CMM dimensional verification in Munich before type-III hard anodisation.'
    );
  });
}

// The four shapes one above another, between short paragraphs, on each tone.
const FAMILY: Array<[Shape, string]> = [
  ['line', 'Line'],
  ['icon', 'Line with icon'],
  ['wave', 'Wave'],
  ['angle', 'Angle']
];
for (const tone of ['default', 'muted', 'inverse', 'brand'] as const) {
  section(tone, (put) => {
    put('heading', { text: `Shapes on ${tone}` });
    for (const [shape, label] of FAMILY) {
      put('paragraph', {
        text: `${label}. The workshop keeps a written record of every board it cuts, so a repair years from now can be matched to the same tree.`,
        styles: { maxWidth: '44rem' }
      });
      put('divider', { shape });
    }
    put('paragraph', { text: 'The last paragraph, after the last divider.', styles: { maxWidth: '44rem' } });
  });
}

// Three cards, each with a divider under its heading: a narrow column on a surface.
section('muted', (put) => {
  put('heading', { text: 'Dividers in cards' });
  const grid = put('grid');
  for (const [shape, title] of [
    ['wave', 'Wave card'],
    ['angle', 'Angle card'],
    ['line', 'Line card']
  ] as const) {
    const card = add(grid, 'container', {
      styles: { background: { token: 'color.surface' }, paddingInline: { token: 'space.lg' }, radius: { token: 'radius.md' } }
    });
    add(card, 'heading', { text: title, styles: { textStyle: { token: 'text.h3' } } });
    add(card, 'divider', { shape });
    add(card, 'paragraph', { text: 'Quarter-sawn oak, oiled twice and waxed once, with brass hardware we turn ourselves.' });
  }
});

// The decorative shapes restyled the ways the Inspector allows: another color, and taller.
section('default', (put) => {
  put('heading', { text: 'Restyled dividers' });
  put('paragraph', { text: 'Wave in the brand color.' });
  put('divider', { shape: 'wave', styles: { color: { token: 'color.brand' } } });
  put('paragraph', { text: 'Angle in the accent color.' });
  put('divider', { shape: 'angle', styles: { color: { token: 'color.accent' } } });
  put('paragraph', { text: 'Wave, 2rem tall.' });
  put('divider', { shape: 'wave', styles: { height: '2rem' } });
  put('paragraph', { text: 'Angle, 2rem tall.' });
  put('divider', { shape: 'angle', styles: { height: '2rem' } });
});

const files = generateProject(s);
for (const [path, content] of files) {
  const to = join(dir, path);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, content);
}
console.log(`generated ${files.size} files into ${dir}`);
