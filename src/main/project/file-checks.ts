/**
 * The media worker's checks of imported files that are not pictures to decode (#4282): a desktop font made into a WOFF2
 * web font, a web font's family, weight and style read from its tables, and an SVG rebuilt from its allowlist. Each
 * reads untrusted bytes and can take a second or more (Brotli's best quality, a slow SVG), so none runs in the editor's
 * main process. A reason the file gives (it is damaged, it declares entities) comes back as it was thrown, `unreadable`;
 * anything else is the worker failing.
 */
import { runInNewContext } from 'node:vm';
import type { VariantReply, VariantRequest } from './media-client';
import { fontInfo } from './media';
import { sanitizeSvg } from './svg';
import { DesktopFontError, sfntToWoff2 } from './woff2';

/** Why a desktop font whose conversion threw something other than its own reason cannot be converted. */
export const DAMAGED_SFNT = 'it is damaged: its font tables cannot be read. Download the font again.';

const bytesOf = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

/** A file check's answer, or null when `m` is not one. */
export async function handleFileCheck(m: VariantRequest): Promise<VariantReply | null> {
  if (m.kind !== 'woff2' && m.kind !== 'font' && m.kind !== 'svg') return null;
  const buf = Buffer.from(m.data.buffer, m.data.byteOffset, m.data.byteLength);
  const refused = (error: string, extra?: { timedOut: true }) => ({ id: m.id, ok: false as const, error, unreadable: true, ...extra });
  if (m.kind === 'woff2') {
    const web = await sfntToWoff2(buf).catch((e: unknown) => e as Error);
    if (web instanceof Error) return refused(web instanceof DesktopFontError ? web.message : DAMAGED_SFNT);
    return { id: m.id, ok: true, variants: [], woff2: bytesOf(web) };
  }
  if (m.kind === 'font') {
    const info = await fontInfo(buf).catch((e: unknown) => e as Error);
    if (info instanceof Error) return refused(info.message);
    return { id: m.id, ok: true, variants: [], font: info };
  }
  let markup = '';
  try {
    // A time limit stops the check even inside a regular expression still running, and the worker carries on.
    if (m.checkMs) runInNewContext('check()', { check: () => void (markup = sanitizeSvg(buf)) }, { timeout: m.checkMs });
    else markup = sanitizeSvg(buf);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return refused('it is too complex', { timedOut: true });
    return refused((e as Error).message);
  }
  return { id: m.id, ok: true, variants: [], svg: markup };
}
