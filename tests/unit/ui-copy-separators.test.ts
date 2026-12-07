/**
 * The editor never joins facts with a middle dot (docs/ui-copy.md): its text says how they relate, uses a comma for a
 * short run of parallel facts, or lays them out with a badge, muted or code type, or the Facts component. A "·" in
 * the renderer's code, outside a comment, is one creeping back. The few left are not joiners in the editor's own text:
 * a preview of the exported site's real <title>, and code that reads names written elsewhere.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '../..');
const RENDERER = join(ROOT, 'src/renderer/src');

/** Lines that keep a "·" on purpose, by file, each with the text that must be on the line. */
const ALLOWED: Record<string, string[]> = {
  // The default <title> of an entry, as the exported site writes it.
  'src/renderer/src/panels/PostSearchFields.tsx': ['const defaultTitle'],
  // A sample search result whose title is written the way the exported site writes titles.
  'src/renderer/src/lib/serp-page.ts': ["title: 'Services and prices"],
  // Reading a title or a name that someone else wrote, which may use one.
  'src/renderer/src/components/ui.tsx': ['const past = '],
  'src/renderer/src/lib/chatMentions.ts': ['name.split(']
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return files(path);
    return /\.(tsx?|css)$/.test(e.name) ? [path] : [];
  });
}

/** The file with its comments blanked out (a comment may quote old wording), keeping line numbers. */
function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, lead: string) => lead + ' '.repeat(c.length - lead.length));
}

describe('separators in the editor', () => {
  it('joins no facts with a middle dot anywhere in the renderer', () => {
    const found: string[] = [];
    for (const path of files(RENDERER)) {
      const rel = relative(ROOT, path);
      withoutComments(readFileSync(path, 'utf8'))
        .split('\n')
        .forEach((line, i) => {
          if (!line.includes('·')) return;
          if (ALLOWED[rel]?.some((mark) => line.includes(mark))) return;
          found.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(found).toEqual([]);
  });

  it('keeps every allowed line, so the list never outlives what it allows', () => {
    for (const [rel, marks] of Object.entries(ALLOWED)) {
      const lines = readFileSync(join(ROOT, rel), 'utf8').split('\n');
      for (const mark of marks)
        expect(
          lines.some((l) => l.includes(mark) && l.includes('·')),
          `${rel}: ${mark}`
        ).toBe(true);
    }
  });
});
