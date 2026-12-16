/**
 * The code block of a reply, and its property schema when it has one, or why there is none to use. A fence is a whole
 * line of three or more backticks, closed by one at least as long (a ``` inside a line of code, as in a template
 * literal, never ends a block); the code is the one svelte block, or with none the one unlabelled or html block. A
 * reply with more than one, more than one schema, or a block left open is refused rather than guessed at.
 */
export function readCodeReply(
  text: string,
  componentOnly = false
): { source: string; properties?: Record<string, unknown>; note: string } | { error: string } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Array<{ lang: string; body: string }> = [];
  let open: { lang: string; fence: number; lines: string[] } | null = null;
  let first = -1;
  for (const [i, line] of lines.entries()) {
    if (!open) {
      const opener = /^ {0,3}(`{3,})([\w-]*)[ \t]*$/.exec(line);
      if (opener) {
        open = { lang: opener[2].toLowerCase(), fence: opener[1].length, lines: [] };
        if (first < 0) first = i;
      }
      continue;
    }
    const closer = /^ {0,3}(`{3,})[ \t]*$/.exec(line);
    if (closer && closer[1].length >= open.fence) {
      blocks.push({ lang: open.lang, body: open.lines.join('\n') });
      open = null;
    } else open.lines.push(line);
  }
  // A schema or code cut short is never taken as left out.
  if (open) return { error: 'It left a code block unfinished.' };
  const before = (first < 0 ? lines : lines.slice(0, first)).join('\n').trim().split('\n')[0] ?? '';
  // A whole reply wrapped in one outer fence (```` around ```svelte) is read inside it, never saved with its fences.
  const only = blocks.length === 1 ? blocks[0] : undefined;
  if (only && ['', 'md', 'markdown'].includes(only.lang) && /^ {0,3}`{3,}/m.test(only.body)) {
    const inner = readCodeReply(only.body, componentOnly);
    return 'error' in inner ? inner : { ...inner, note: inner.note || before.slice(0, 300) };
  }
  if (componentOnly && blocks.length > 1) return { error: 'Send the complete component in one code block with no other blocks.' };
  if (blocks.some((b) => /^(?:css|scss|sass|less|postcss|ts|typescript|js|javascript)$/.test(b.lang)))
    return { error: 'Keep the script and styles inside the Svelte block. A separate block would be lost.' };
  const svelte = blocks.filter((b) => b.lang === 'svelte');
  const code = svelte.length ? svelte : blocks.filter((b) => b.lang === '' || b.lang === 'html');
  if (code.length > 1) return { error: 'It returned more than one block of code, not one component.' };
  if (!code[0]?.body.trim()) return { error: 'It returned no component code.' };
  const schemas = blocks.filter((b) => b.lang === 'json');
  if (schemas.length > 1) return { error: 'It returned more than one property schema.' };
  const json = schemas[0]?.body;
  let properties: Record<string, unknown> | undefined;
  if (json !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return { error: 'Its property schema was not valid JSON.' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'Its property schema was not a JSON object.' };
    properties = parsed as Record<string, unknown>;
  }
  return { source: `${code[0].body.trimEnd()}\n`, ...(properties ? { properties } : {}), note: before.slice(0, 300) };
}
