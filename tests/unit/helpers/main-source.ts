import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const APP = 'src/main/app';

/** Every file the main process's own wiring is written in: its start (src/main/index.ts), then its parts (src/main/app/). */
export const mainFiles = (): string[] => [
  'src/main/index.ts',
  ...readdirSync(APP, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => join(APP, f))
];

/** The text of all of them, one after the other: for what must be somewhere in the wiring, there once, or nowhere in it. */
export const mainSource = (): string =>
  mainFiles()
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');

/**
 * Every `handle(…)` call a launch makes, as often as it makes it: from the one `registerIpc()` in the app's start, through
 * each `register…()` it calls in src/main/app/ipc/. A group nothing registers is left out, and one registered twice is
 * there twice.
 */
export function registeredHandlers(): { call: ts.CallExpression; source: ts.SourceFile }[] {
  const registrars = new Map<string, { body: ts.Block; source: ts.SourceFile }>();
  const sources = mainFiles().map((f) => ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
  for (const source of sources)
    for (const s of source.statements)
      if (
        source.fileName.startsWith(join(APP, 'ipc')) &&
        ts.isFunctionDeclaration(s) &&
        s.name &&
        s.body &&
        /^register[A-Z]/.test(s.name.text)
      )
        registrars.set(s.name.text, { body: s.body, source });
  const out: { call: ts.CallExpression; source: ts.SourceFile }[] = [];
  const visit = (node: ts.Node, source: ts.SourceFile) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === 'handle') out.push({ call: node, source });
      const registrar = registrars.get(node.expression.text);
      if (registrar) visit(registrar.body, registrar.source);
    }
    ts.forEachChild(node, (child) => visit(child, source));
  };
  visit(sources[0], sources[0]);
  return out;
}
