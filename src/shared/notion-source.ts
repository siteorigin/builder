/**
 * A Notion data source as a source (#5367): what its settings name it by, and the version of Notion's API it is read
 * as, pinned so a change Notion makes to its replies never reaches a sync unasked.
 */

/** The version of Notion's API every request names (`Notion-Version`). */
export const NOTION_VERSION = '2026-03-11';

/**
 * A data source's ID as Notion's API takes it (`1f2e…` with its hyphens), from how an author may paste one: with or
 * without hyphens, in any case, or as Notion copies it (`collection://…`). Null when it is none.
 */
export function notionDataSourceId(text: string): string | null {
  const t = text.trim().replace(/^collection:\/\//i, '');
  const m = /^([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})$/i.exec(t);
  return m ? m.slice(1).join('-').toLowerCase() : null;
}
