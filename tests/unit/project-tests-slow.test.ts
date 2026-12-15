import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runProjectTests } from '../../src/main/runtime/project-tests';

// Exercise both Windows process launches. npm must start in the project, and cmd.exe must then
// find the app's own Node even when its name can't be written in the console's code page.
it.runIf(process.platform === 'win32')(
  'runs a deep site’s tests with a Unicode app path, a semicolon in TEMP and no system Node',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'so-test-script-'));
    try {
      // The folder containing node.cmd has to reach cmd.exe as a single Path entry.
      const temp = join(root, 'Studio; temporary files');
      mkdirSync(temp);
      vi.stubEnv('TEMP', temp);
      vi.stubEnv('TMP', temp);
      const execPath = join(root, 'Zoë 50% 例', 'SiteOrigin Studio.exe');
      mkdirSync(dirname(execPath));
      copyFileSync(process.execPath, execPath);
      const dir = join(root, 'Client work/Current projects/'.repeat(11), 'Site');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'site', private: true, scripts: { test: 'node check.mjs' } }));
      writeFileSync(
        join(dir, 'check.mjs'),
        `import { realpathSync, writeFileSync } from 'node:fs';
       writeFileSync('result.json', JSON.stringify([realpathSync('.'), realpathSync(process.execPath)]));
       console.log('PASS site checks');`
      );
      const system = process.env.SystemRoot!;
      const bin = join(system, 'System32');
      let output: string[] = [];
      const result = await runProjectTests({
        dir,
        execPath,
        npmCli: join(dirname(createRequire(import.meta.url).resolve('npm/package.json')), 'bin', 'npm-cli.js'),
        env: {
          SystemRoot: system,
          ComSpec: join(bin, 'cmd.exe'),
          PATH: bin,
          HOME: root,
          USERPROFILE: root,
          TEMP: temp,
          TMP: temp,
          APPDATA: root,
          LOCALAPPDATA: root,
          npm_config_offline: 'true'
        },
        signal: new AbortController().signal,
        timeoutMs: 30_000,
        onOutput: (lines) => {
          output = lines;
        }
      });
      expect(result, output.join('\n')).toMatchObject({ status: 'passed', exitCode: 0 });
      expect(output).toContain('PASS site checks');
      expect(JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))).toEqual([realpathSync(dir), realpathSync(execPath)]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  45_000
);
