/**
 * Reading a newsletter provider's pasted embed code for where its form posts. Nothing of the code is kept or written
 * into the website.
 */

/** A tag's attributes, a `>` inside a quoted value included. An unclosed tag ends at the next `<`, so a paste is read fast. */
const ATTRIBUTES = String.raw`((?:[^<>"']|"[^"]*"|'[^']*')*)`;
/**
 * Embed code, read a piece at a time: a comment, an element whose text is not markup (a script, a style, a frame's
 * fallback), or an opening or closing tag, so a form only written inside one of the first two, or inside another tag's
 * attribute, is none.
 */
const PIECE = new RegExp(
  String.raw`<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|iframe|noscript|noembed|noframes|xmp)(?=[\s/>])${ATTRIBUTES}>[\s\S]*?(?:</\1(?=[\s/>])[^<>]*>|$)|<(/?[a-z][^\s/<>]*)(?![^\s/<>])${ATTRIBUTES}>`,
  'gi'
);
/** One attribute of a tag: its name, and its value however it is quoted. Only HTML's own spaces part them. */
const ATTRIBUTE = /([^\t\n\f\r />=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]+)))?/g;

/**
 * The `action` of the one form in pasted embed code, as written, or undefined: no form, several, a `formaction` that
 * would post somewhere else, or a `<template>`, whose form is not on the page.
 */
export function embedFormAction(html: string): string | undefined {
  const tags = [...html.matchAll(PIECE)].filter((piece) => piece[3]);
  if (tags.some((tag) => tag[3].toLowerCase() === 'template' || /(?:^|[\s/"'])formaction\b/i.test(tag[4]))) return undefined;
  const forms = tags.filter((tag) => tag[3].toLowerCase() === 'form');
  if (forms.length !== 1) return undefined;
  // The first `action`, as a browser reads a tag that says it twice.
  const action = [...forms[0][4].matchAll(ATTRIBUTE)].find((a) => a[1].toLowerCase() === 'action');
  return action ? (action[2] ?? action[3] ?? action[4] ?? '').trim() : undefined;
}
