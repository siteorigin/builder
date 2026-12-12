/**
 * The import corpus harness for a section copied in Webflow's Designer (#5609), which reaches a project by a paste
 * rather than a file. A case is what the system clipboard held: Designer's JSON as its plain text (a `.json` file), or
 * Chromium's web custom data entry holding it as `application/json` (any other file, as captured from the clipboard).
 * It is read from a stand-in clipboard by the main process's reader, as ⌘V on the canvas reads it, then by the paste's
 * own reader, and inserted on the home page of a project made from a starter, its pictures standing in as library
 * images of their own, so nothing is fetched from Webflow's CDN. The checks are those of the corpus's in-memory cases
 * (import-harness.ts):
 *
 * 1. the read ends with a section, or a refusal saying why: the clipboard holding nothing of Webflow's, a payload too
 *    large, or one the paste's reader refuses. A reader that throws is a failure, never a refusal: the clipboard reader
 *    answers "unread" for anything thrown while it reads, which a stand-in clipboard never does of its own;
 * 2. reading and planning finish within a time limit;
 * 3. the paste adds no diagnostic that blocks saving, and the session takes every operation it plans.
 *
 * Pasting the same section again adds it again, as a paste does: there is no check 4.
 */
import { extname } from 'node:path';
import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import type { OwnerRef, ProjectState } from '@shared/types';
import { validateOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import {
  placeWebflowImages,
  readWebflow,
  skippedText,
  WEBFLOW_TOO_LARGE,
  WEBFLOW_UNREAD,
  webflowImages,
  webflowOps
} from '@engine/webflow-paste';
import { readWebflowClipboard, type ClipboardReader } from '../../../src/main/webflow-clipboard';
import { caseProject, HarnessFailure, READ_LIMIT_MS } from './import-harness';
import { standInPicture } from './import-harness-sources';

/** Chromium's web custom data entry, as Electron's clipboard lists it on macOS. */
export const WEB_CUSTOM_DATA = 'electron application/osclipboard;format="org.chromium.web-custom-data"';

/** What a paste brought, as the corpus manifest records it. */
export interface PasteSummary {
  /** The nodes it added to the page: its elements, the container around them and the section holding it. */
  elements: number;
  /** The pictures it would download into Assets, each address once: counted, never fetched. */
  pictures: number;
  /** What it says it left out, as it says it beside its Undo. */
  skipped: string;
}

/** The kind of the system clipboard file `file` holds: Designer's JSON as plain text, or Chromium's web custom data. */
export const clipboardKind = (file: string) => (extname(file).toLowerCase() === '.json' ? 'text/plain' : WEB_CUSTOM_DATA);

/** A system clipboard holding `bytes` as one entry's `kind`, answering as Electron's clipboard does. */
const clipboardOf = (kind: string, bytes: Uint8Array): ClipboardReader => ({
  read: async () => [
    {
      types: [kind],
      getType: async (type: string) => (type === kind ? new Blob([bytes] as ConstructorParameters<typeof Blob>[0]) : null)
    }
  ]
});

const SYNCED_AT = '2026-12-11T10:00:00.000Z';

/**
 * Paste what file `file` holds (clipboardKind) from the system clipboard, as ⌘V on the canvas pastes a Designer copy,
 * with checks 1 to 3. Says why it was refused, or what it came to.
 */
export async function checkWebflowPaste(
  file: string,
  label: string
): Promise<{ refused: string } | { ok: true; summary: PasteSummary; state: ProjectState }> {
  const started = performance.now();
  const elapsed = () => expect(performance.now() - started, `reading and planning ${label}`).toBeLessThan(READ_LIMIT_MS);
  const refused = (why: string) => (elapsed(), { refused: why });
  const got = await readWebflowClipboard(clipboardOf(clipboardKind(file), new Uint8Array(readFileSync(file))), READ_LIMIT_MS);
  // Check 1: the reader answers "unread" for whatever it threw, which a stand-in clipboard never throws of its own.
  if (got.stamp === WEBFLOW_UNREAD) throw new HarnessFailure(`${label} crashed the clipboard’s reader, or it never answered.`);
  // An HTML snippet, whatever its size, is pasted by its own reader (#5512), only when no entry holds Designer's copy.
  if (got.kind === 'html') return refused('The clipboard holds an HTML snippet rather than Designer’s copy.');
  if (got.tooLarge) return refused(WEBFLOW_TOO_LARGE);
  if (got.text === null) return refused('The clipboard holds nothing copied from Webflow’s Designer.');
  const read = readWebflow(got.text);
  if (!read.ok) return refused(read.error);
  const state = caseProject();
  // Each picture stands in as a library image of its own, as the paste adds the ones it downloads before its section.
  const urls = webflowImages(read.blocks);
  const ids = new Map(urls.map((url, i) => [url, `a_paste${i}`]));
  const withPictures = applyOperations(
    state,
    urls.map((_, i) => standInPicture(`paste${i}`, SYNCED_AT))
  ).state;
  const placed = placeWebflowImages(read.blocks, (url) => ids.get(url));
  expect(placed.missing, `pictures of ${label} with no library image`).toBe(0);
  if (!placed.blocks.length) return refused('Nothing in the copied section can be pasted.');
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const ops = webflowOps(withPictures, { owner, parentId: null }, placed.blocks, 'n_corpuspaste').map((op) => {
    const v = validateOperation(op);
    if (!v.ok) throw new Error(`${label} planned an operation the session refuses: ${JSON.stringify(v)}`);
    return v.op;
  });
  elapsed();
  const { state: after } = applyOperations(withPictures, ops);
  const nodes = (s: typeof after) => Object.keys(s.pages[owner.id].nodes).length;
  const blocking = introducedDiagnostics(validateState(withPictures), validateState(after)).filter(blocksSaving);
  expect(blocking, `diagnostics pasting ${label} added`).toEqual([]);
  return {
    ok: true,
    summary: {
      elements: nodes(after) - nodes(withPictures),
      pictures: urls.length,
      skipped: skippedText(read.skipped)
    },
    state: after
  };
}
