// All Studio One sizes ship the same model notice, followed by the native engine licences.
// Preserve Qwen's copyright line, which differs from the generic Apache appendix.
import { readFileSync } from 'node:fs';

const normalise = (text) => text.replaceAll('\r\n', '\n').trim();
const licence = normalise(readFileSync(new URL('../../build/licences/qwen3.5.LICENSE', import.meta.url), 'utf8'));

export function checkModelNotices(text) {
  const all = normalise(text);
  const start = all.indexOf(licence);
  const model = all.slice(0, start);
  if (
    start < 0 ||
    !model.includes('Qwen/Qwen3.5-0.8B') ||
    !model.includes('Qwen/Qwen3.5-2B') ||
    !model.includes('Qwen/Qwen3.5-4B') ||
    !model.includes('SiteOrigin adapted the language weights') ||
    !model.includes('quantized')
  ) {
    throw new Error('Model notices must identify all three Qwen bases and the changes, and include the full upstream license.');
  }
}
