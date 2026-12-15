/**
 * The editor's requests that the main process answers while the theme packs are still being verified (src/main/app/ipc/,
 * `handle(..., { anytime: true })`). Everything else waits for verification, since nothing may reach a pack before it is
 * verified. Welcome's own requests are among those that do not wait (#958): it shows, with its recent projects, while
 * the packs are verified, and none of them reaches a pack: the newest project's card reads the picture kept of its first
 * page (projects:recentPicture) from the app's own store of them, without checking it against the project or its theme.
 * A siteorigin:// link can arrive at app start, and a link held unanswered would drop every link after it, so its answer
 * (app:answerDeepLink, #4578) never waits either; it reaches no pack. Welcome showing (app:welcomeShown, #5138) starts
 * a theme catalogue check without waiting on it, and reaches no pack. Studio Help (help:*, #5805) reads only the app's own
 * documentation.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { registeredHandlers } from './helpers/main-source';

const parsed = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** Every channel registered with `handle`, and whether it answers before the packs are verified. */
function channels(): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const { call, source } of registeredHandlers()) {
    if (call.arguments.length < 2 || !ts.isStringLiteral(call.arguments[0])) continue;
    const opts = call.arguments[2];
    const anytime =
      !!opts &&
      ts.isObjectLiteralExpression(opts) &&
      opts.properties.some(
        (p) => ts.isPropertyAssignment(p) && p.name.getText(source) === 'anytime' && p.initializer.kind === ts.SyntaxKind.TrueKeyword
      );
    out.set(call.arguments[0].text, anytime);
  }
  return out;
}

describe('requests answered before the theme packs are verified', () => {
  it('are exactly the failure screens’, Welcome’s, Studio Help’s, the menu button’s and a deep link’s answer, none of which reaches a pack', () => {
    const all = channels();
    expect(all.size).toBeGreaterThan(50);
    expect(
      [...all]
        .filter(([, anytime]) => anytime)
        .map(([c]) => c)
        .sort()
    ).toEqual([
      'app:answerDeepLink',
      'app:buildDetails',
      'app:editorLocale',
      'app:info',
      'app:openExternal',
      'app:quit',
      'app:welcomeShown',
      'help:cancelSearch',
      'help:list',
      'help:read',
      'help:search',
      'menu:popup',
      'project:feed',
      'project:snapshot',
      'projects:recentPicture',
      'projects:recents'
    ]);
    // What reaches a pack, or opens a project that does, still waits.
    for (const channel of ['app:catalogue', 'packs:preview', 'projects:open', 'projects:create', 'projects:trustAndOpen'])
      expect(all.get(channel)).toBe(false);
  });

  it('verifies the packs on the task threads, set before the packs gate is made (#4289)', () => {
    const source = parsed('src/main/app/themes.ts');
    const top = source.statements.map((s) => s.getText(source).replace(/\s+/g, ' '));
    const threads = top.indexOf('usePackThreads({ run: runThreadTask, trim: trimThreadPool });');
    const gate = top.findIndex((s) => s.startsWith('export const packs = createPacksGate('));
    expect(threads).toBeGreaterThanOrEqual(0);
    expect(gate).toBeGreaterThan(threads);
  });

  it('keeps the editor’s compiled script between launches', () => {
    expect(readFileSync('src/main/app/launch.ts', 'utf8')).toMatch(
      /registerSchemesAsPrivileged\(\[\s*\{\s*scheme: 'app',\s*privileges: \{[^}]*\bcodeCache: true\b[^}]*\}\s*\}\s*\]\)/
    );
  });
});
