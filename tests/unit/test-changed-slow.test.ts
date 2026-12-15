import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

it('lists and runs imported and file-reading tests from a checkout with spaces and a literal percent', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'Studio 50% café '));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  try {
    git('init', '--quiet');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Studio test');
    const commit = () => git('commit-tree', git('write-tree'), '-m', 'Fixture');
    const base = commit();
    const panel = 'src/renderer/src/Panel.tsx';
    write(panel, 'export const Panel = 1;');
    git('add', panel);
    git('update-ref', 'HEAD', commit());
    mkdirSync(join(cwd, 'scripts'));
    for (const file of ['scripts/test-changed.mjs', 'scripts/renderer-tests.mjs']) copyFileSync(file, join(cwd, file));
    // This translation fits the scanner's character limit but exceeds a filename's byte limit on Linux.
    write('tests/unit/reader.test.ts', `read('${panel}'); const message = '${'ยามเช้า'.repeat(17)}';`);
    write('tests/unit/other.test.ts', 'export {};');
    // Supply only the list from Vitest. The local entry point must run without an npx shell shim.
    write('node_modules/vitest/vitest.mjs', "console.log('[unit] tests/unit/imported.test.ts');");
    const list = execFileSync(process.execPath, ['scripts/test-changed.mjs', '--list', '--base', base], {
      cwd,
      encoding: 'utf8',
      windowsHide: true
    });
    expect(list.trim().split(/\r?\n/)).toEqual(['tests/unit/imported.test.ts', 'tests/unit/reader.test.ts']);

    // Long lists of real-looking paths can exceed the Windows command line before the test runner starts.
    // Echo the arguments from a stand-in, so this checks every path exactly once without running any tests.
    const paths = Array.from({ length: 900 }, (_, i) => `tests/unit/project-content-update-${i}.test.ts`);
    write(
      'node_modules/vitest/vitest.mjs',
      `for (const path of ${JSON.stringify(paths)}) console.log('[unit] ' + path);
       if (!process.argv.includes('--changed')) console.log('[unit] tests/unit/reader.test.ts\\n[unit] tests/unit/other.test.ts');`
    );
    write('scripts/test-unit.mjs', "console.log(process.argv.slice(4).join('\\n'));");
    const tested = execFileSync(process.execPath, ['scripts/test-changed.mjs', '--base', base], {
      cwd,
      encoding: 'utf8',
      windowsHide: true
    });
    expect(tested.trim().split(/\r?\n/)).toEqual([...paths, 'tests/unit/reader.test.ts'].sort());
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30000);
