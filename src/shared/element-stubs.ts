/**
 * The words a basic element is inserted with (pipeline/apply.ts, primitiveNode), so a new heading or paragraph shows on
 * the canvas before anything is written in it. Project health names one the published site still shows
 * (pipeline/sample-content.ts), until it is written over or kept as it is.
 */
export const ELEMENT_STUBS = {
  heading: 'New heading',
  /** A paragraph's words, and a rich text block's one paragraph. */
  paragraph: 'Write something here.',
  /** A badge's label. */
  badge: 'New',
  /** A figure's caption. */
  caption: 'Add a caption.',
  button: 'Button',
  /** An expandable section's title, the words a visitor clicks to open it. */
  summary: 'More information'
} as const;

/**
 * How wide each slide of a content carousel starts (`primitive: 'carousel'`, and a slide the Inspector adds to one): most
 * of the list on phones, under half of it from tablets up, so the next slide always peeks in and even three empty slides
 * scroll, which is when the carousel shows its Previous and Next buttons.
 */
export const SLIDE_WIDTHS = { base: { width: '85%' }, tablet: { width: '45%' } } as const;
