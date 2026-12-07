/** HTML character references, read as a browser reads them, for the post import and the writer's Markdown paste. */
import { replaceInPieces, SHORT } from './replace-in-pieces';

/** HTML's names for U+00A0 to U+00FF, in order. */
const LATIN1 =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(
    ' '
  );
const NAMED: Record<string, number> = {
  amp: 38,
  lt: 60,
  gt: 62,
  quot: 34,
  apos: 39,
  ...Object.fromEntries(LATIN1.map((n, i) => [n, 0xa0 + i])),
  OElig: 338,
  oelig: 339,
  Scaron: 352,
  scaron: 353,
  Yuml: 376,
  fnof: 402,
  circ: 710,
  tilde: 732,
  ensp: 8194,
  emsp: 8195,
  thinsp: 8201,
  zwnj: 8204,
  zwj: 8205,
  lrm: 8206,
  rlm: 8207,
  ndash: 8211,
  mdash: 8212,
  lsquo: 8216,
  rsquo: 8217,
  sbquo: 8218,
  ldquo: 8220,
  rdquo: 8221,
  bdquo: 8222,
  dagger: 8224,
  Dagger: 8225,
  bull: 8226,
  hellip: 8230,
  permil: 8240,
  prime: 8242,
  Prime: 8243,
  lsaquo: 8249,
  rsaquo: 8250,
  euro: 8364,
  trade: 8482,
  larr: 8592,
  uarr: 8593,
  rarr: 8594,
  darr: 8595,
  harr: 8596,
  minus: 8722,
  infin: 8734,
  ne: 8800,
  le: 8804,
  ge: 8805,
  hearts: 9829
};

const REFERENCE = /&(#[xX][0-9a-fA-F]{1,8}|#[0-9]{1,10}|[A-Za-z][A-Za-z0-9]{1,31});?/g;

/**
 * Text with its character references read; a name HTML does not have stays as written. `strict` reads a name only
 * with its semicolon, as an address needs (`?a=1&copy=2` keeps its `&copy`).
 */
export function decodeEntities(s: string, strict = false): string {
  if (!s.includes('&')) return s;
  const read = (whole: string, ref: string): string => {
    if (strict && !whole.endsWith(';')) return whole;
    if (ref[0] === '#') {
      const n = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�';
    }
    // A name only counts with its semicolon, except the oldest few that browsers read without one.
    if (!whole.endsWith(';') && (strict || !['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg'].includes(ref))) return whole;
    return Object.hasOwn(NAMED, ref) ? String.fromCodePoint(NAMED[ref]) : whole;
  };
  // Long text in pieces: a whole page of references, read on a task thread, would otherwise take more memory than it has.
  return s.length <= SHORT ? s.replace(REFERENCE, read) : replaceInPieces(s, REFERENCE, ([whole, ref]) => read(whole, ref));
}
