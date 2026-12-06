import type { PropSchema } from './types';

/**
 * Whether a code component receives a rich text property or list field as blocks, declared with `codeForm`, for its
 * RichText helper to render with links, lists and headings. Otherwise it gets the paragraph strings code components
 * have always been given.
 */
export const codeTakesBlocks = (schema: PropSchema | undefined): boolean => schema?.type === 'richtext' && schema.codeForm === 'blocks';

/**
 * The property that names a link and decides whether it shows: `ctaLabel` for `ctaLink`, `linkLabel` for `link`.
 * Code reads it the way the generated components do, so a link whose label is empty does not render.
 */
export const labelKeyFor = (key: string) => (key.endsWith('Link') ? `${key.slice(0, -4)}Label` : `${key}Label`);
