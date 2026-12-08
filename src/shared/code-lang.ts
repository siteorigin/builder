/** A language name a block of code can carry: what follows a fence's backticks, one word of letters, digits and `_+#.-`. */
const CODE_LANG_RE = /^[\w+#.-]{1,40}$/;
/**
 * `v` as a block of code's language, or undefined when it is none (empty, or not a language name). A module of its own,
 * so the preview bridge's Markdown paste (via markdown-html) bundles it without the rich text model's imports.
 */
export const codeLang = (v: unknown): string | undefined => (typeof v === 'string' && CODE_LANG_RE.test(v) ? v : undefined);
