/**
 * The ready-made layouts a collection's index and its category and tag archives can take: which shared options each one
 * uses, and what a collection's choice comes to. A layout sets structure only; the site's styles apply to every one.
 * A layout of the collection's own (`archiveTemplate`) takes the place of all of them.
 */
import { collectionHasBody, collectionKind } from './collections';

export const ARCHIVE_LAYOUTS = [
  'standard',
  'image-left',
  'image-right',
  'alternating',
  'grid',
  'masonry',
  'featured',
  'full',
  'text'
] as const;
export type ArchiveLayoutId = (typeof ARCHIVE_LAYOUTS)[number];

/** The shape every picture is cropped to, width to height. */
export const ARCHIVE_IMAGE_SHAPES = ['16/9', '3/2', '4/3', '1/1', '3/4'] as const;
export type ArchiveImageShape = (typeof ARCHIVE_IMAGE_SHAPES)[number];

export const ARCHIVE_COLUMNS = [2, 3, 4] as const;
export type ArchiveColumns = (typeof ARCHIVE_COLUMNS)[number];

/** The parts of each post an author can show or leave out, beside its title and its picture. */
export const ARCHIVE_SHOWN = ['excerpt', 'date', 'author', 'categories', 'readMore'] as const;
export type ArchiveShown = (typeof ARCHIVE_SHOWN)[number];

/** A collection's chosen layout, as stored (`archivePreset`). An option left out takes the layout's own default. */
export interface ArchivePreset {
  layout: ArchiveLayoutId;
  /** Grid, Masonry and Featured first: how many columns on a wide screen. */
  columns?: ArchiveColumns;
  /** The layouts that crop their pictures. */
  imageShape?: ArchiveImageShape;
  /** What each post shows. */
  show?: Partial<Record<ArchiveShown, boolean>>;
}

export const ARCHIVE_DEFAULT_LAYOUT: ArchiveLayoutId = 'featured';

interface LayoutOptions {
  label: string;
  /** Whether it is laid out in columns. */
  columns: boolean;
  /** The shape it crops pictures to unless told otherwise; absent when it crops none. */
  shape?: ArchiveImageShape;
  /** The parts it can show or leave out, and whether each shows unless told otherwise. */
  show: Partial<Record<ArchiveShown, boolean>>;
}

const EVERY_PART = { excerpt: true, date: true, author: true, categories: true, readMore: false } as const;

export const ARCHIVE_LAYOUT_OPTIONS: Record<ArchiveLayoutId, LayoutOptions> = {
  standard: { label: 'Standard', columns: false, shape: '16/9', show: EVERY_PART },
  'image-left': { label: 'Image left', columns: false, shape: '3/2', show: EVERY_PART },
  'image-right': { label: 'Image right', columns: false, shape: '3/2', show: EVERY_PART },
  alternating: { label: 'Alternating', columns: false, shape: '3/2', show: EVERY_PART },
  grid: { label: 'Grid', columns: true, shape: '3/2', show: EVERY_PART },
  masonry: { label: 'Masonry', columns: true, show: EVERY_PART },
  featured: { label: 'Featured first', columns: true, shape: '3/2', show: EVERY_PART },
  // The whole post is there: it needs no summary of it, and no way on to the rest.
  full: { label: 'Full post', columns: false, show: { date: true, author: true, categories: true } },
  // A title, date and excerpt; the rest only when asked for.
  text: { label: 'Text only', columns: false, show: { excerpt: true, date: true, author: false, categories: false, readMore: false } }
};

/** What a collection's index and archives show: the layout drawn, and every option it uses settled. */
export interface ResolvedArchivePreset {
  /** The layout chosen. */
  chosen: ArchiveLayoutId;
  /** The layout drawn: Full post in a collection whose entries have no text of their own is drawn as Standard. */
  layout: ArchiveLayoutId;
  columns: ArchiveColumns;
  /** The shape pictures are cropped to; absent when they keep their own. */
  shape?: ArchiveImageShape;
  show: Record<ArchiveShown, boolean>;
}

const one = <T>(list: readonly T[], value: unknown): T | undefined => (list.includes(value as T) ? (value as T) : undefined);

/** Whether the index's cards have anything to show for `part` in this collection: its entries' groupings are only read from `categories`. */
export function archivePartOffered(settings: { kind?: unknown; taxonomies?: unknown }, part: ArchiveShown): boolean {
  if (collectionKind(settings) === 'structured' && (part === 'date' || part === 'author')) return false;
  if (part !== 'categories') return true;
  const t = settings.taxonomies;
  return (
    !!t &&
    typeof t === 'object' &&
    !!(t as Record<string, unknown>).categories &&
    typeof (t as Record<string, unknown>).categories === 'object'
  );
}

export function resolveArchivePreset(settings: { archivePreset?: unknown; hasBody?: unknown; kind?: unknown }): ResolvedArchivePreset {
  const stored = (
    settings.archivePreset && typeof settings.archivePreset === 'object' ? settings.archivePreset : {}
  ) as Partial<ArchivePreset>;
  const chosen = one(ARCHIVE_LAYOUTS, stored.layout) ?? ARCHIVE_DEFAULT_LAYOUT;
  const layout = chosen === 'full' && !collectionHasBody(settings) ? 'standard' : chosen;
  const options = ARCHIVE_LAYOUT_OPTIONS[layout];
  // A record has no date or author of its own to show: its facts stand there.
  const records = collectionKind(settings) === 'structured';
  const show = Object.fromEntries(
    ARCHIVE_SHOWN.map((part) => {
      if (!(part in options.show) || (records && (part === 'date' || part === 'author'))) return [part, false];
      const said = stored.show?.[part];
      return [part, typeof said === 'boolean' ? said : options.show[part]!];
    })
  ) as Record<ArchiveShown, boolean>;
  return {
    chosen,
    layout,
    columns: one(ARCHIVE_COLUMNS, stored.columns) ?? 3,
    ...(options.shape ? { shape: one(ARCHIVE_IMAGE_SHAPES, stored.imageShape) ?? options.shape } : {}),
    show
  };
}

/** What is wrong with a stored choice, or null. */
export function archivePresetProblem(value: unknown): string | null {
  if (value === undefined) return null;
  const bad = 'its index layout choice is damaged.';
  if (!value || typeof value !== 'object' || Array.isArray(value)) return bad;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => k !== 'layout' && k !== 'columns' && k !== 'imageShape' && k !== 'show')) return bad;
  if (!one(ARCHIVE_LAYOUTS, v.layout)) return `its index layout is not one of ${ARCHIVE_LAYOUTS.join(', ')}.`;
  if (v.columns !== undefined && !one(ARCHIVE_COLUMNS, v.columns)) return `its index columns are not ${ARCHIVE_COLUMNS.join(', ')}.`;
  if (v.imageShape !== undefined && !one(ARCHIVE_IMAGE_SHAPES, v.imageShape))
    return `its index image shape is not one of ${ARCHIVE_IMAGE_SHAPES.join(', ')}.`;
  if (v.show === undefined) return null;
  if (!v.show || typeof v.show !== 'object' || Array.isArray(v.show)) return bad;
  return Object.entries(v.show).every(([part, on]) => one(ARCHIVE_SHOWN, part) && typeof on === 'boolean') ? null : bad;
}
