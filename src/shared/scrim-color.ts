/**
 * A background image's scrim: the overlays the Background image control starts from, and the one colour a scrim
 * paints, for reading it: the contrast check measures text over it (pipeline/element-contrast.ts), and the generator
 * tells an overlay that darkens a picture from one that doesn't (generator/photo-tone.ts).
 */
import type { TokenDef } from './types';
import { followedText, isScrim, tokenVar } from './styles';
import { parseColor, type Rgba } from './color';

/**
 * Overlays to start from: a colour or gradient over the picture, so text on top stays readable. Stored as its `scrim`.
 * Fading toward the page's background follows its colour into the dark palette, where the text turns light too, so
 * the site's own text stays readable on it in both (offered only on a site with that colour). A darkening one behind a
 * Centered hero shows the hero in its Dark tone, so its words turn light (generator/photo-tone.ts, #4089).
 */
export const SCRIM_PRESETS: Array<{ value: string; label: string }> = [
  { value: 'rgba(0, 0, 0, 0.45)', label: 'Darken' },
  { value: 'rgba(0, 0, 0, 0.65)', label: 'Darken strongly' },
  { value: `color-mix(in srgb, var(${tokenVar('color.background')}) 75%, transparent)`, label: 'Fade to the page background' },
  { value: 'linear-gradient(to bottom, rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.7))', label: 'Darken toward the bottom' },
  { value: 'linear-gradient(to right, rgba(0, 0, 0, 0.7), rgba(0, 0, 0, 0))', label: 'Darken from the left' }
];

/**
 * A scrim that is one colour, as it paints in this palette: a site colour's variable followed (to a colour written out
 * that a scrim takes: anything else may paint nothing), and a color-mix() worked out where it can be (one with
 * `transparent`, in any space, or two colours of srgb's own gamut in srgb, mixed as a browser does, with premultiplied
 * alpha). Null for anything else, which is then measured as an overlay that can't be known.
 */
export function scrimColor(scrim: string, tokens: TokenDef[]): Rgba | null {
  /** A colour as written, a site colour's variable followed. */
  const written = (text: string): string | null => {
    const v = /^var\(\s*(--so-color-[A-Za-z0-9-]+)\s*\)$/.exec(text.trim());
    if (!v) return text.trim();
    const t = tokens.find((x) => x.group === 'color' && tokenVar(x.id) === v[1]);
    const value = t ? followedText(tokens, t.id).trim() : '';
    return value && isScrim(value) && !/gradient\(|var\(|color-mix\(/i.test(value) ? value : null;
  };
  const color = (text: string): Rgba | null => {
    const w = written(text);
    return w === null ? null : parseColor(w);
  };
  const mix = /^color-mix\(\s*in\s+([a-z0-9-]+)\s*,(.*)\)$/is.exec(scrim.trim());
  if (!mix) return color(scrim);
  const sides = splitArgs(mix[2]).map((side) => {
    const m = /^(.*?)(?:\s+(\d+(?:\.\d+)?)%)?$/s.exec(side.trim())!;
    return { text: m[1].trim(), share: m[2] === undefined ? undefined : Number(m[2]) / 100 };
  });
  if (sides.length !== 2) return null;
  const [a, b] = sides;
  // Shares as CSS reads them: a missing one is what the other leaves, both missing are half each; a total under 100%
  // makes the mix see-through by that much.
  const pa = a.share ?? (b.share === undefined ? 0.5 : 1 - b.share);
  const pb = b.share ?? 1 - pa;
  const total = pa + pb;
  if (!(total > 0)) return null;
  const scale = Math.min(1, total);
  const clear = (x: { text: string }) => /^transparent$/i.test(x.text);
  if (clear(a) || clear(b)) {
    const [solid, share] = clear(a) ? [b, pb] : [a, pa];
    const c = color(solid.text);
    return c ? { ...c, a: c.a * (share / total) * scale } : null;
  }
  // A colour that may lie outside srgb (a wider space, an hsl() or rgb() past its range) is mixed by a browser from
  // channels this would have clipped: only hex, keywords and rgb() within range are mixed here.
  const narrow = (x: { text: string }) => {
    const w = written(x.text) ?? '(';
    if (/^(#[0-9a-f]+|[a-z]+)$/i.test(w)) return true;
    const m = /^rgba?\(([^()]*)\)$/i.exec(w);
    return (
      !!m &&
      m[1]
        .split(/[\s,/]+/)
        .filter(Boolean)
        .slice(0, 3)
        .every((c) => (c.endsWith('%') ? Number(c.slice(0, -1)) <= 100 : Number(c) <= 255) && !c.startsWith('-'))
    );
  };
  if (mix[1].toLowerCase() !== 'srgb' || !narrow(a) || !narrow(b)) return null;
  const [ca, cb] = [color(a.text), color(b.text)];
  if (!ca || !cb) return null;
  const [wa, wb] = [ca.a * (pa / total), cb.a * (pb / total)];
  const alpha = wa + wb;
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = (k: 'r' | 'g' | 'b') => (ca[k] * wa + cb[k] * wb) / alpha;
  return { r: ch('r'), g: ch('g'), b: ch('b'), a: alpha * scale };
}

/** A function's arguments, split at the commas outside any brackets. */
function splitArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0 && ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
