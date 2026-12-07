// The code editor's side of TypeScript code intelligence (#4628): where a diagnostic's mark goes in the text, which
// parameter signature help picks out, and how an entry's kind reads beside its name.
import { describe, expect, it } from 'vitest';
import { Text } from '@codemirror/state';
import type { CodeIntelDiagnostic, CodeIntelSignature } from '@shared/code-intel';
import { activeParameter, completionDetail, intelFindings } from '../../src/renderer/src/lib/code-intel';

const diag = (
  span: CodeIntelDiagnostic['span'],
  severity: CodeIntelDiagnostic['severity'] = 'error',
  message = 'm'
): CodeIntelDiagnostic => ({
  span,
  message,
  severity,
  code: 1
});

describe('the code editor’s TypeScript diagnostics', () => {
  const doc = Text.of(['const a = 1;', 'call(', '  b);']);

  it('marks exactly the span reported, across lines, clamped to the text', () => {
    expect(intelFindings(doc, [diag({ start: 6, length: 1 })])).toEqual([{ from: 6, to: 7, message: 'm', severity: 'error' }]);
    // From line 2 into line 3.
    expect(intelFindings(doc, [diag({ start: 13, length: 9 })])[0]).toMatchObject({ from: 13, to: 22 });
    // Past the end (the text grew shorter since): kept inside it.
    expect(intelFindings(doc, [diag({ start: 20, length: 50 })])[0]).toMatchObject({ from: 20, to: doc.length });
    expect(intelFindings(doc, [diag({ start: 500, length: 2 })])[0]).toMatchObject({ from: doc.length, to: doc.length });
    expect(intelFindings(doc, [diag({ start: -5, length: 7 })])[0]).toMatchObject({ from: 0, to: 2 });
    // A point (a missing bracket at the end, or a missing comma inside) stays a point.
    expect(intelFindings(doc, [diag({ start: doc.length, length: 0 })])[0]).toMatchObject({ from: doc.length, to: doc.length });
    expect(intelFindings(doc, [diag({ start: 3, length: 0 })])[0]).toMatchObject({ from: 3, to: 3 });
    // Each keeps its own message.
    expect(intelFindings(doc, [diag({ start: 0, length: 1 }, 'error', 'one'), diag({ start: 2, length: 1 }, 'warning', 'two')])).toEqual([
      { from: 0, to: 1, message: 'one', severity: 'error' },
      { from: 2, to: 3, message: 'two', severity: 'warning' }
    ]);
  });

  it('puts a problem with the whole file at its start, and leaves suggestions and messages out', () => {
    expect(intelFindings(doc, [diag(null, 'warning')])).toEqual([{ from: 0, to: 0, message: 'm', severity: 'warning' }]);
    expect(intelFindings(doc, [diag(null)])).toEqual([{ from: 0, to: 0, message: 'm', severity: 'error' }]);
    expect(intelFindings(doc, [diag({ start: 0, length: 5 }, 'suggestion'), diag({ start: 0, length: 5 }, 'message')])).toEqual([]);
  });
});

describe('the code editor’s signature help', () => {
  const sig = (argumentIndex: number, isVariadic: boolean, selectedItem = 0): CodeIntelSignature => ({
    items: [
      {
        label: 'f(a: number, ...b: string[]): void',
        isVariadic,
        parameters: [
          { label: 'a: number', labelSpan: { start: 2, length: 9 } },
          { label: '...b: string[]', labelSpan: { start: 13, length: 14 } }
        ]
      },
      { label: 'f(): void', isVariadic: false, parameters: [] }
    ],
    selectedItem,
    argumentIndex,
    span: { start: 0, length: 0 }
  });

  it('picks the parameter the caret is on, the last one for every argument past it in a variadic call', () => {
    expect(activeParameter(sig(0, true)).parameter?.label).toBe('a: number');
    expect(activeParameter(sig(1, true)).parameter?.label).toBe('...b: string[]');
    expect(activeParameter(sig(4, true)).parameter?.label).toBe('...b: string[]');
    // Too many arguments for a fixed list: none is picked out.
    expect(activeParameter(sig(4, false)).parameter).toBeUndefined();
    // The overload TypeScript chose, kept in range.
    expect(activeParameter(sig(0, false, 1)).item.label).toBe('f(): void');
    expect(activeParameter(sig(0, false, 7)).item.label).toBe('f(): void');
    expect(activeParameter(sig(0, false, -1)).item.label).toBe('f(a: number, ...b: string[]): void');
    // Before the first argument TypeScript can place: none is picked out.
    expect(activeParameter(sig(-1, true)).parameter).toBeUndefined();
  });
});

describe('the code editor’s completions', () => {
  it('says what each entry is in words, and that it is deprecated', () => {
    expect(completionDetail({ kind: 'local var' })).toBe('variable');
    expect(completionDetail({ kind: 'method', kindModifiers: 'public,deprecated' })).toBe('method, deprecated');
    expect(completionDetail({ kind: 'const', kindModifiers: 'export' })).toBe('const');
    expect(completionDetail({ kind: 'function', kindModifiers: 'deprecated' })).toBe('function, deprecated');
    expect(completionDetail({ kind: 'function', kindModifiers: 'undeprecated' })).toBe('function');
  });
});
