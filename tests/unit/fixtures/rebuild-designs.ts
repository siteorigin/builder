/**
 * Make it my own (#3478): upsert_managed_component arguments a model sends to rebuild two of Foundation's sections as
 * managed designs of the author's own, each with the release's properties and the change the tests ask for.
 */
const t = (token: string) => ({ token });
const HEADING_LEVELS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((value) => ({ value, label: `Heading ${value.slice(1)}` }));
const SHELL = [
  { property: 'paddingBlock', value: t('space.section') },
  { property: 'paddingInline', value: t('container.gutter') }
];
const INNER = [
  { property: 'layout', value: 'stack' },
  { property: 'gap', value: t('space.lg') },
  { property: 'width', value: 'fill' },
  { property: 'maxWidth', value: t('container.content') },
  { property: 'marginInline', value: 'auto' }
];

/** Centered hero, rebuilt dark: the release's text and two buttons, centred, on the dark tone by default. */
export const HERO_REBUILD = {
  name: 'Centered hero, dark',
  description: 'A centred heading, supporting text and up to two buttons, on a dark background.',
  category: 'hero',
  insertAs: 'section',
  properties: [
    { type: 'string', name: 'eyebrow', label: 'Eyebrow', default: 'Interior design studio' },
    { type: 'string', name: 'heading', label: 'Heading', default: 'Designed for living in, not just for photographs' },
    { type: 'enum', name: 'headingLevel', label: 'Heading level', options: HEADING_LEVELS, default: 'h1' },
    { type: 'string', name: 'lead', label: 'Supporting text', multiline: true, default: 'We plan homes and small workplaces around the way you use them.' },
    { type: 'string', name: 'primaryLabel', label: 'Primary button label', default: '' },
    { type: 'link', name: 'primaryLink', label: 'Primary button link', default: '' },
    { type: 'string', name: 'secondaryLabel', label: 'Secondary button label', default: '' },
    { type: 'link', name: 'secondaryLink', label: 'Secondary button link', default: '' },
    { type: 'string', name: 'note', label: 'Note', default: 'The first consultation is free.' }
  ],
  nodes: [
    { kind: 'element', id: 'root', tag: 'section', children: ['inner'], styles: [...SHELL, { property: 'background', value: t('color.inverse') }, { property: 'color', value: t('color.on-inverse') }] },
    { kind: 'element', id: 'inner', children: ['eyebrow', 'heading', 'lead', 'actions', 'note'], styles: [...INNER, { property: 'align', value: 'center' }, { property: 'textAlign', value: 'center' }] },
    { kind: 'text', id: 'eyebrow', tag: 'p', text: { $prop: 'eyebrow' }, when: { $prop: 'eyebrow' } },
    { kind: 'text', id: 'heading', tag: { $prop: 'headingLevel' }, text: { $prop: 'heading' }, styles: [{ property: 'textStyle', value: t('text.h1') }] },
    { kind: 'text', id: 'lead', tag: 'p', text: { $prop: 'lead' }, when: { $prop: 'lead' } },
    { kind: 'element', id: 'actions', children: ['primary', 'secondary'], styles: [{ property: 'layout', value: 'row' }, { property: 'gap', value: t('space.sm') }, { property: 'justify', value: 'center' }, { property: 'layout', value: 'stack', scope: 'phone' }] },
    { kind: 'link', id: 'primary', link: { $prop: 'primaryLink' }, label: { $prop: 'primaryLabel' }, appearance: 'primary', when: { $prop: 'primaryLabel' } },
    { kind: 'link', id: 'secondary', link: { $prop: 'secondaryLink' }, label: { $prop: 'secondaryLabel' }, appearance: 'secondary', when: { $prop: 'secondaryLabel' } },
    { kind: 'text', id: 'note', tag: 'p', text: { $prop: 'note' }, when: { $prop: 'note' } }
  ],
  parts: [
    { id: 'heading', nodeId: 'heading', label: 'Heading', styleControls: ['textStyle', 'color'] },
    { id: 'actions', nodeId: 'actions', label: 'Actions' }
  ]
};

/** Services grid (Foundation's features.grid), rebuilt with two columns: the release's cards as a list shown by a repeat. */
export const GRID_REBUILD = {
  name: 'Services grid, two columns',
  description: 'A heading over cards in two columns, each with an icon, a title, a description and a link.',
  category: 'content',
  insertAs: 'section',
  properties: [
    { type: 'string', name: 'eyebrow', label: 'Eyebrow', default: 'What we do' },
    { type: 'string', name: 'heading', label: 'Heading', default: 'Services shaped around your project' },
    { type: 'enum', name: 'headingLevel', label: 'Heading level', options: HEADING_LEVELS, default: 'h2' },
    { type: 'string', name: 'lead', label: 'Supporting text', multiline: true, default: 'Take one service on its own or the whole project.' },
    {
      type: 'list',
      name: 'items',
      label: 'Cards',
      itemLabel: 'Card',
      titleField: 'title',
      fields: [
        { type: 'icon', name: 'icon', label: 'Icon', default: 'sparkles' },
        { type: 'string', name: 'title', label: 'Title', default: 'Service' },
        { type: 'string', name: 'description', label: 'Description', multiline: true, default: 'Describe what this service includes.' },
        { type: 'string', name: 'linkLabel', label: 'Link label', default: '' },
        { type: 'link', name: 'link', label: 'Link', default: '' }
      ],
      default: [
        { values: [{ field: 'icon', value: 'compass' }, { field: 'title', value: 'Design consultation' }, { field: 'description', value: 'A two-hour visit to your home.' }] },
        { values: [{ field: 'icon', value: 'ruler' }, { field: 'title', value: 'Space planning' }, { field: 'description', value: 'Measured drawings and furniture layouts.' }] },
        { values: [{ field: 'icon', value: 'pen-tool' }, { field: 'title', value: 'Interior design' }, { field: 'description', value: 'Materials, colours and furniture chosen with you.' }] }
      ]
    }
  ],
  nodes: [
    { kind: 'element', id: 'root', tag: 'section', children: ['inner'], styles: SHELL },
    { kind: 'element', id: 'inner', children: ['intro', 'grid'], styles: INNER },
    { kind: 'element', id: 'intro', children: ['eyebrow', 'heading', 'lead'], styles: [{ property: 'layout', value: 'stack' }, { property: 'gap', value: t('space.sm') }] },
    { kind: 'text', id: 'eyebrow', tag: 'p', text: { $prop: 'eyebrow' }, when: { $prop: 'eyebrow' } },
    { kind: 'text', id: 'heading', tag: { $prop: 'headingLevel' }, text: { $prop: 'heading' }, styles: [{ property: 'textStyle', value: t('text.h2') }] },
    { kind: 'text', id: 'lead', tag: 'p', text: { $prop: 'lead' }, when: { $prop: 'lead' } },
    {
      kind: 'element',
      id: 'grid',
      tag: 'ul',
      children: ['cards'],
      styles: [
        { property: 'layout', value: 'grid' },
        { property: 'columns', value: 1 },
        { property: 'gap', value: t('space.lg') },
        { property: 'columns', value: 2, scope: 'tablet' }
      ]
    },
    { kind: 'repeat', id: 'cards', list: 'items', children: ['card'] },
    { kind: 'element', id: 'card', tag: 'li', children: ['icon', 'title', 'description', 'more'], styles: [{ property: 'layout', value: 'stack' }, { property: 'gap', value: t('space.sm') }, { property: 'paddingBlock', value: t('space.xl') }, { property: 'paddingInline', value: t('space.xl') }, { property: 'background', value: t('color.surface') }, { property: 'radius', value: t('radius.lg') }] },
    { kind: 'icon', id: 'icon', icon: { $item: 'icon' }, styles: [{ property: 'color', value: t('color.brand') }] },
    { kind: 'text', id: 'title', tag: 'h3', text: { $item: 'title' }, styles: [{ property: 'textStyle', value: t('text.h3') }] },
    { kind: 'text', id: 'description', tag: 'p', text: { $item: 'description' }, when: { $item: 'description' } },
    { kind: 'link', id: 'more', link: { $item: 'link' }, label: { $item: 'linkLabel' }, appearance: 'link', when: { $item: 'linkLabel' } }
  ],
  parts: [
    { id: 'heading', nodeId: 'heading', label: 'Heading', styleControls: ['textStyle', 'color'] },
    { id: 'card', nodeId: 'card', label: 'Card', styleControls: ['background', 'border', 'radius', 'shadow'] }
  ]
};

/**
 * Broadsheet's split hero (reviewed-sections/broadsheet), rebuilt with the change asked for, the picture first: the
 * release's words and picture, one column on a phone and two equal ones from desktop, the standfirst in italics.
 */
export const SPLIT_REBUILD = {
  name: 'Split hero, picture first',
  description: 'A picture beside a lead story: a kicker, a headline, an italic standfirst and up to two buttons.',
  category: 'hero',
  insertAs: 'section',
  properties: [
    { type: 'string', name: 'eyebrow', label: 'Kicker', default: '' },
    { type: 'string', name: 'heading', label: 'Headline', default: 'What the river keeps: a year on the lower Wye with the people who mend its banks' },
    { type: 'enum', name: 'headingLevel', label: 'Heading level', options: HEADING_LEVELS, default: 'h1' },
    { type: 'string', name: 'lead', label: 'Standfirst', multiline: true, default: 'Ruth Ainsley spent four seasons with the volunteers who rebuild the banks by hand, and found a town rebuilding itself.' },
    { type: 'string', name: 'primaryLabel', label: 'Primary button label', default: '' },
    { type: 'link', name: 'primaryLink', label: 'Primary button link', default: '' },
    { type: 'string', name: 'secondaryLabel', label: 'Secondary button label', default: '' },
    { type: 'link', name: 'secondaryLink', label: 'Secondary button link', default: '' },
    { type: 'image', name: 'image', label: 'Picture', default: { assetId: null, alt: '' } },
    { type: 'string', name: 'caption', label: 'Caption', default: '' }
  ],
  nodes: [
    { kind: 'element', id: 'root', tag: 'section', children: ['inner'], styles: [...SHELL, { property: 'background', value: t('color.background') }, { property: 'color', value: t('color.text') }] },
    { kind: 'element', id: 'inner', children: ['figure', 'copy'], styles: [{ property: 'layout', value: 'grid' }, { property: 'columns', value: 2 }, { property: 'columns', value: 1, scope: 'tablet' }, { property: 'columns', value: 1, scope: 'phone' }, { property: 'gap', value: t('space.2xl') }, { property: 'align', value: 'center' }, { property: 'width', value: 'fill' }, { property: 'maxWidth', value: t('container.content') }, { property: 'marginInline', value: 'auto' }] },
    { kind: 'element', id: 'figure', tag: 'figure', children: ['picture', 'caption'], styles: [{ property: 'layout', value: 'stack' }, { property: 'gap', value: t('space.sm') }] },
    { kind: 'image', id: 'picture', image: { $prop: 'image' }, styles: [{ property: 'width', value: 'fill' }, { property: 'aspectRatio', value: '1 / 1' }, { property: 'objectFit', value: 'cover' }] },
    { kind: 'text', id: 'caption', tag: 'figcaption', text: { $prop: 'caption' }, when: { $prop: 'caption' } },
    { kind: 'element', id: 'copy', children: ['eyebrow', 'heading', 'lead', 'actions'], styles: [{ property: 'layout', value: 'stack' }, { property: 'gap', value: t('space.md') }] },
    { kind: 'text', id: 'eyebrow', tag: 'p', text: { $prop: 'eyebrow' }, when: { $prop: 'eyebrow' } },
    { kind: 'text', id: 'heading', tag: { $prop: 'headingLevel' }, text: { $prop: 'heading' }, styles: [{ property: 'textStyle', value: t('text.h1') }] },
    { kind: 'text', id: 'lead', tag: 'p', text: { $prop: 'lead' }, when: { $prop: 'lead' }, styles: [{ property: 'textStyle', value: t('text.lead') }, { property: 'fontStyle', value: 'italic' }] },
    { kind: 'element', id: 'actions', children: ['primary', 'secondary'], styles: [{ property: 'layout', value: 'row' }, { property: 'gap', value: t('space.sm') }, { property: 'layout', value: 'stack', scope: 'phone' }] },
    { kind: 'link', id: 'primary', link: { $prop: 'primaryLink' }, label: { $prop: 'primaryLabel' }, appearance: 'primary', when: { $prop: 'primaryLabel' } },
    { kind: 'link', id: 'secondary', link: { $prop: 'secondaryLink' }, label: { $prop: 'secondaryLabel' }, appearance: 'secondary', when: { $prop: 'secondaryLabel' } }
  ],
  parts: [
    { id: 'heading', nodeId: 'heading', label: 'Headline', styleControls: ['textStyle', 'color'] },
    { id: 'picture', nodeId: 'picture', label: 'Picture' }
  ]
};
