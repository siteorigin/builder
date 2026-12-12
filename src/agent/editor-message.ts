import type { CanonicalItem } from './types';

/** Compact prompts leave the request last. Share the delimiters with the router dataset so it can
 * recover the context verbatim, even if the author's own text contains a delimiter. */
function boundaries(text: string, requestLast: boolean): [string, string] {
  const start = '<editor_context>\n';
  const end = '\n</editor_context>';
  return requestLast ? [start, `${end}\n\nRequest:\n${text}`] : [`${text}\n\n${start}`, end];
}

export function editorRequest(text: string, json: string, requestLast: boolean): string {
  const [prefix, suffix] = boundaries(text, requestLast);
  return prefix + json.replace(/<(?=\/editor_context\b)/gi, '\\u003c') + suffix;
}

/** Null for a plain request. Undefined if the recording doesn't contain a readable match. */
export function recordedEditorContext(items: readonly CanonicalItem[], text: string): unknown {
  if (!text.trim()) return undefined;
  const forms = [boundaries(text, false), boundaries(text, true)];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== 'user') continue;
    if (item.text === text) return null;
    for (const [prefix, suffix] of forms) {
      if (!item.text.startsWith(prefix) || !item.text.endsWith(suffix)) continue;
      try {
        return JSON.parse(item.text.slice(prefix.length, -suffix.length));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
