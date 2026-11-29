/**
 * Whether a request asks for a file to save (#1926): "a checklist I can download", "export the pages as a CSV", "a
 * Markdown copy deck", "the Team records as JSON", "save it as a text file". Only then is create_download offered, so
 * a run that never needs one keeps its room. A word that only might mean a file ("export the site") offers it too: the
 * tool changes nothing, and its description says when to use it.
 */
const ASKS_FOR_FILE =
  /\b(?:download(?:able|s|ed|ing)?|export(?:s|ed|ing)?|csv|tsv|json|markdown|md|txt|plain[\s-]?text|spreadsheets?|excel|text\s+files?|save\s+(?:it|this|that|them|these)\s+(?:as|to|in)\b|(?:as|into|in|to)\s+(?:a\s+|one\s+)?files?)\b/iu;

export function asksForDownload(text: unknown): boolean {
  return typeof text === 'string' && ASKS_FOR_FILE.test(text);
}
