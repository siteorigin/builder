/**
 * How the code editor shows what TypeScript says about the project's code (#4628), apart from the editor itself: where a
 * diagnostic's mark goes, which parameter signature help picks out, and how a completion's kind reads.
 */
import type { CodeIntelCompletion, CodeIntelDiagnostic, CodeIntelSignature } from '@shared/code-intel';

/** TypeScript's kinds as a person reads them beside the name. */
const KIND_WORDS: Record<string, string> = {
  var: 'variable',
  'local var': 'variable',
  using: 'variable',
  'await using': 'variable',
  'local function': 'function',
  'local class': 'class',
  'primitive type': 'type',
  'external module name': 'module',
  script: 'module',
  'JSX attribute': 'attribute'
};

/** What a completion is, in words: its kind, and that it is deprecated when it is. */
export function completionDetail(entry: Pick<CodeIntelCompletion, 'kind' | 'kindModifiers'>): string {
  const kind = KIND_WORDS[entry.kind] ?? entry.kind;
  const deprecated = (entry.kindModifiers ?? '').split(',').includes('deprecated');
  return deprecated ? `${kind}, deprecated` : kind;
}

/** Which overload, and which of its parameters the caret is on: a variadic one's last parameter takes the rest. */
export function activeParameter(signature: CodeIntelSignature) {
  const item = signature.items[Math.min(Math.max(0, signature.selectedItem), signature.items.length - 1)];
  const last = item.parameters.length - 1;
  const index = item.isVariadic ? Math.min(signature.argumentIndex, last) : signature.argumentIndex;
  return { item, parameter: index >= 0 ? item.parameters[index] : undefined };
}

/** A diagnostic as the editor marks it: where in the text, and how bad. Suggestions and messages are not shown. */
export interface IntelFinding {
  from: number;
  to: number;
  message: string;
  severity: 'error' | 'warning';
}

/**
 * TypeScript's diagnostics as marks on `doc`, the text they were found in: an exact span, across lines if need be,
 * clamped to the text; a problem with the file as a whole at its start.
 */
export function intelFindings(doc: { length: number }, diagnostics: CodeIntelDiagnostic[]): IntelFinding[] {
  const out: IntelFinding[] = [];
  for (const d of diagnostics) {
    if (d.severity !== 'error' && d.severity !== 'warning') continue;
    const from = d.span ? Math.min(Math.max(0, d.span.start), doc.length) : 0;
    const to = d.span ? Math.min(Math.max(from, d.span.start + d.span.length), doc.length) : 0;
    out.push({ from, to, message: d.message, severity: d.severity });
  }
  return out;
}
