import type { CopyField, DocumentPageBrief, DocumentPageDraft, PageCopyBrief, PageCopyDraft } from '../../src/shared/editorial/briefs';
import { canonicalJson } from '../../src/shared/editorial/bytes';
import type { EditorialRichText, EditorialRun, ImageRef } from '../../src/shared/editorial/content';
import { contactInText, contactKey } from '../../src/shared/contact-links';
import { COPY_EDITOR_CELL_SOURCE } from '../../src/shared/live/copy-editor';
import { normalizeRoute, validateRoute } from '../../src/shared/routes';
import { TEXT_LIMITS } from '../../src/shared/text-limits';
import { blockRuns, cleanRichText, normalizeRun, runText } from '../../src/shared/editorial/runs';

/**
 * What the owner's Builder takes from a prose page or a page's copy (engine/editorial-pages.ts applies them, and
 * engine/copy-editor.ts holds a page's copy to a Copy Editor's rules), held here so the writer says what will not go
 * before it is sealed, rather than the owner finding a proposal that cannot be applied. The owner's Builder still checks
 * everything against the project as it is then; these are the rules a draft can be held to without the project.
 */

/** A page's own text, as engine/values.ts keeps a page's rich text: at most this many blocks and characters. */
export const PAGE_TEXT_BLOCKS = 500;
export const PAGE_TEXT_CHARS = 20_000;
/** A table cell's words, as engine/table.ts TABLE_LIMITS.cell counts them. */
export const CELL_WORDS = 300;

/**
 * Whether two values are the same, member order aside. Text the protocol cannot carry (a lone surrogate) makes them
 * differ, so the change is kept and sealing says what is wrong with it.
 */
function same(a: unknown, b: unknown): boolean {
  try {
    return canonicalJson(a) === canonicalJson(b);
  } catch {
    return false;
  }
}

/** The characters of rich text, as the page counts them: the words of every run. */
const textChars = (blocks: EditorialRichText) => blocks.reduce((n, b) => n + blockRuns(b).reduce((m, r) => m + runText(r).length, 0), 0);

/**
 * The longest a new page's section heading may be: a text section's heading is a line of text, which the engine holds
 * to 2,000 characters unless the design says less (engine/values.ts DEFAULT_TEXT_MAX).
 */
export const SECTION_HEADING_CHARS = 2000;

/** Whether a span shows anything: its marks and link go with it otherwise (shared/richtext.ts cleanSpans). */
const visible = (text: string) => /[^ \t\r\f\n]/.test(text);

/**
 * Why rich text cannot be a page's own text (shared/richtext.ts articleOnly), or null when it can: no pictures, code,
 * tables, dividers or lists inside lists, and section headings only where they start a new section of a new page.
 * `limits`: whether it must fit in one text property, as a revised part of a page must.
 */
export function pageTextProblem(blocks: EditorialRichText, options: { sectionHeadings: boolean; limits: boolean }): string | null {
  for (const b of blocks) {
    if (b.type === 'h2' && !options.sectionHeadings) return 'A heading of this level is the page’s own: use a subheading.';
    if (b.type === 'h2' && !options.limits) {
      // A new page's section heading becomes its section's heading, which is plain words on one line.
      if (b.spans.some((s) => visible(s.text) && (s.link || s.strong || s.em || s.code)))
        return 'A section heading is plain words: take its links and emphasis off.';
      if (runText(b.spans).replace(/\s+/g, ' ').trim().length > SECTION_HEADING_CHARS)
        return `A section heading is at most ${SECTION_HEADING_CHARS.toLocaleString('en')} characters.`;
      continue;
    }
    if (b.type === 'image') return 'A page’s text cannot hold photos.';
    if (b.type === 'pre') return 'A page’s text cannot hold blocks of code.';
    if (b.type === 'table') return 'A page’s text cannot hold tables.';
    if (b.type === 'hr') return 'A page’s text cannot hold dividers.';
    if ('items' in b && (b.depth ?? 1) > 1) return 'A page’s text cannot hold lists inside lists.';
    if (blockRuns(b).some((run) => run.some((s) => s.code))) return 'A page’s text cannot hold code.';
  }
  // A new page's prose goes on in a new section where a section is full, but only ever between blocks.
  if (!options.limits && blocks.some((b) => b.type !== 'h2' && textChars([b]) > PAGE_TEXT_CHARS))
    return `Too long: a paragraph or list holds at most ${PAGE_TEXT_CHARS.toLocaleString('en')} characters.`;
  if (options.limits && blocks.length > PAGE_TEXT_BLOCKS)
    return `Too long: a page’s text holds at most ${PAGE_TEXT_BLOCKS} paragraphs, headings and lists.`;
  if (options.limits && textChars(blocks) > PAGE_TEXT_CHARS)
    return `Too long: a page’s text holds at most ${PAGE_TEXT_CHARS.toLocaleString('en')} characters.`;
  return null;
}

// ---------------------------------------------------------------------------
// Prose pages
// ---------------------------------------------------------------------------

/** What a new prose page's suggested address becomes: `/` for none, which leaves the address to the owner's Builder. */
export const suggestedRoute = (typed: string): string => (typed.trim() ? normalizeRoute(typed) : '/');

/** Why a suggested address cannot be one, or null. Whether it is free is the owner's Builder's to say. */
export function routeProblem(route: string): string | null {
  if (route === '/') return null;
  // The protocol's own pattern (briefs.ts ROUTE_HINT_SCHEMA): plain lowercase letters, digits and hyphens.
  if (!/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)+$/.test(route)) return 'Use only the letters a to z, digits and hyphens.';
  return validateRoute(route);
}

/** The draft a prose page's brief starts the writer with: its title, address and search text, and no part changed. */
export function documentStart(brief: DocumentPageBrief): DocumentPageDraft {
  const { title, routeHint, seo } = brief.snapshot;
  return { title, routeHint, seo: { ...seo }, regions: [] };
}

/** Each part of the page as the writer starts it: as last saved, or as the brief gives it. */
export function regionStart(brief: DocumentPageBrief, draft: DocumentPageDraft): Map<string, EditorialRichText> {
  const saved = new Map(draft.regions.map((r) => [r.regionId, r.blocks]));
  return new Map(brief.snapshot.regions.map((r) => [r.regionId, saved.get(r.regionId) ?? r.blocks]));
}

/**
 * The parts of the page a draft changes, in the brief's order: each part as the writer left it (cleaned as the editor
 * hands it over), and only where that differs from the brief's. A part cleared is a change (`blocks: []`); one put
 * back as it was is none.
 */
export function changedRegions(brief: DocumentPageBrief, written: ReadonlyMap<string, EditorialRichText>): DocumentPageDraft['regions'] {
  return brief.snapshot.regions.flatMap((r) => {
    const blocks = written.get(r.regionId);
    return blocks && !same(cleanRichText(blocks), cleanRichText(r.blocks)) ? [{ regionId: r.regionId, blocks: cleanRichText(blocks) }] : [];
  });
}

/** One problem a prose page's draft has: on which of its fields, and why. */
export interface PageIssue {
  /** `title`, `route`, `seoTitle`, `description`, or a part's region ID. */
  at: string;
  message: string;
}

/** What stops a prose page's draft from being applied as it stands, field by field. */
export function documentIssues(brief: DocumentPageBrief, draft: DocumentPageDraft): PageIssue[] {
  const out: PageIssue[] = [];
  const create = brief.mode === 'create';
  // A new page's title falls back to the brief's; a revision's blank title leaves the page's as it is.
  const title = create ? draft.title.trim() || brief.snapshot.title.trim() || brief.title : draft.title.trim();
  if (title.length > TEXT_LIMITS.pageTitle) out.push({ at: 'title', message: `At most ${TEXT_LIMITS.pageTitle} characters.` });
  if (create) {
    const problem = routeProblem(draft.routeHint);
    if (problem) out.push({ at: 'route', message: problem });
  }
  if (draft.seo.title.length > TEXT_LIMITS.seoTitle) out.push({ at: 'seoTitle', message: `At most ${TEXT_LIMITS.seoTitle} characters.` });
  if (draft.seo.description.length > TEXT_LIMITS.pageDescription)
    out.push({ at: 'description', message: `At most ${TEXT_LIMITS.pageDescription} characters.` });
  for (const r of draft.regions) {
    // A new page splits its prose into a section at each section heading, as many as it needs.
    const problem = pageTextProblem(r.blocks, { sectionHeadings: create, limits: !create });
    if (problem) out.push({ at: r.regionId, message: problem });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Page copy
// ---------------------------------------------------------------------------

/** Every field of a worksheet, in the order the page shows them. */
export const copyFieldsOf = (brief: PageCopyBrief): CopyField[] => brief.sections.flatMap((s) => s.fields);

/** A field's value in the form the writer compares and sends it: rich text and a cell's run cleaned as the editor hands them over. */
export function copyValue(field: CopyField, value: unknown): unknown {
  if (field.kind === 'richtext') return cleanRichText(value as EditorialRichText);
  if (field.kind === 'cell') return normalizeRun(value as EditorialRun);
  return value;
}

/** Each field's value as the writer starts it: as last saved, or as the brief gives it. */
export function copyStart(brief: PageCopyBrief, draft: PageCopyDraft): Map<string, unknown> {
  const saved = new Map(draft.changes.map((c) => [c.fieldId, c.value]));
  return new Map(copyFieldsOf(brief).map((f) => [f.fieldId, saved.has(f.fieldId) ? saved.get(f.fieldId) : f.value]));
}

/**
 * The changes a worksheet's values make, by field ID in the page's order: only the fields whose value differs from
 * the brief's, so a field put back as it was is no change.
 */
export function copyChanges(brief: PageCopyBrief, values: ReadonlyMap<string, unknown>): PageCopyDraft['changes'] {
  return copyFieldsOf(brief).flatMap((f) => {
    if (!values.has(f.fieldId)) return [];
    const now = copyValue(f, values.get(f.fieldId));
    return same(now, copyValue(f, f.value)) ? [] : [{ fieldId: f.fieldId, value: now }];
  });
}

/** Whether rich text says anything, as a page shows it: a word or a picture. */
const richShows = (blocks: EditorialRichText) => cleanRichText(blocks).length > 0;

/**
 * What rich text holds besides its words and their emphasis, in order, as engine/copy-editor.ts richFixtures reads it:
 * each linked span, each picture, and every block but a paragraph or a bulleted or numbered list, with its count of
 * runs. A page's copy rewords text and adds or drops paragraphs, list items and lists; the rest stays as it was.
 */
export function richFixtures(blocks: EditorialRichText): unknown[] {
  const out: unknown[] = [];
  for (const b of cleanRichText(blocks)) {
    if (b.type === 'image') {
      out.push(b);
      continue;
    }
    const runs = blockRuns(b);
    if (b.type !== 'p' && b.type !== 'ul' && b.type !== 'ol') out.push(`${b.type}:${runs.length}`);
    for (const run of runs) for (const span of run) if (span.link && visible(span.text)) out.push(span.link);
  }
  return out;
}

/** A run's links in order, each linked span one, as a table shows them. */
export const runLinks = (run: EditorialRun): unknown[] => normalizeRun(run).flatMap((s) => (s.link && visible(s.text) ? [s.link] : []));

/**
 * Why a field of a worksheet cannot take `value`, or null: what the owner's Builder holds a page's copy to. Copy on
 * the page (an element's words, a component's, a list item's) is reworded, never cleared; rich text keeps its links,
 * headings, quotes and checklists; a picture is replaced, keeping its description and whether it is decorative; a
 * cell keeps its links and its length, and a column keeps a name. The page's search text may be left blank.
 */
export function copyProblem(field: CopyField, value: unknown): string | null {
  const shown = field.locator.at === 'node' || field.locator.at === 'prop' || field.locator.at === 'list-item';
  switch (field.kind) {
    case 'text': {
      const text = typeof value === 'string' ? value : '';
      if ((shown || field.locator.at === 'table-column') && !text.trim())
        return field.locator.at === 'table-column'
          ? 'A column needs a name.'
          : 'Fill this in: the page’s copy can be reworded, not removed.';
      if (field.opens && text !== field.value) {
        const shows = contactInText(text);
        if (shows && contactKey(shows) !== field.opens)
          return 'These words show where the item’s link goes: show that address or number, or reword them as a label.';
      }
      return field.maxLength !== undefined && text.length > field.maxLength ? `At most ${field.maxLength} characters.` : null;
    }
    case 'richtext': {
      const blocks = cleanRichText(value as EditorialRichText);
      if (shown && !richShows(blocks)) return 'Fill this in: the page’s copy can be reworded, not removed.';
      if (!same(richFixtures(blocks), richFixtures(field.value as EditorialRichText)))
        return 'Reword the text only: its links, headings, quotes and checklists stay as they are.';
      return pageTextProblem(blocks, { sectionHeadings: true, limits: true });
    }
    case 'image': {
      const now = value as ImageRef;
      const was = field.value as ImageRef;
      if (!now.source) return 'Choose a photo: the page’s pictures can be replaced, not removed.';
      if (!!now.decorative !== !!was.decorative) return 'Whether the picture is decorative stays as it is.';
      if (!now.decorative && was.alt.trim() && !now.alt.trim()) return 'Describe the picture, for people who cannot see it.';
      return now.alt.length > TEXT_LIMITS.imageAlt ? `A description is at most ${TEXT_LIMITS.imageAlt} characters.` : null;
    }
    case 'cell': {
      const run = normalizeRun(value as EditorialRun);
      if (!same(runLinks(run), runLinks(field.value as EditorialRun))) return 'Reword the cell only: its links stay as they are.';
      if (runText(run).length > CELL_WORDS) return `A cell holds at most ${CELL_WORDS} characters.`;
      // As engine/copy-editor.ts bounds a cell's spans written out, with room for their marks and links.
      return JSON.stringify(run).length > COPY_EDITOR_CELL_SOURCE * 4 ? 'This cell has too much formatting.' : null;
    }
  }
}

/** One table of a worksheet: its columns and rows by ID, in order, and the fields that name its column names and cells. */
export interface CopyTable {
  /** The first of its fields in the page's order: where the table is shown. */
  first: string;
  columns: { columnId: string; field?: CopyField }[];
  rows: { rowId: string; cells: Map<string, CopyField> }[];
}

const tableKey = (l: { nodeId: string; prop: string }) => `${l.nodeId}\u0000${l.prop}`;

/**
 * The tables of a worksheet, each by its element and property: its column names and cells gathered from wherever the
 * brief carries them (a long table goes on in a section of its own), the columns in the order named, then any only a
 * cell names, and the rows in the order the cells come. Keyed by the field ID of each of its fields.
 */
export function copyTables(brief: PageCopyBrief): Map<string, CopyTable> {
  const tables = new Map<string, CopyTable>();
  const byField = new Map<string, CopyTable>();
  for (const f of copyFieldsOf(brief)) {
    const l = f.locator;
    if (l.at !== 'table-cell' && l.at !== 'table-column') continue;
    const key = tableKey(l);
    let table = tables.get(key);
    if (!table) tables.set(key, (table = { first: f.fieldId, columns: [], rows: [] }));
    byField.set(f.fieldId, table);
    let column = table.columns.find((c) => c.columnId === l.columnId);
    if (!column) table.columns.push((column = { columnId: l.columnId }));
    if (l.at === 'table-column') {
      column.field = f;
      continue;
    }
    let row = table.rows.find((r) => r.rowId === l.rowId);
    if (!row) table.rows.push((row = { rowId: l.rowId, cells: new Map() }));
    row.cells.set(l.columnId, f);
  }
  // Columns a cell named before its column's name came are put back in the order the names give.
  for (const table of tables.values()) {
    const named = table.columns.filter((c) => c.field);
    const unnamed = table.columns.filter((c) => !c.field);
    table.columns = [...named, ...unnamed];
  }
  return byField;
}
