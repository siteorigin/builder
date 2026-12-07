import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const compiler = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
const projects = [
  'tsconfig.node.json',
  'tests/tsconfig.json',
  'tsconfig.web.json',
  'relay/tsconfig.json',
  'relay/writer/tsconfig.json',
  'signin/tsconfig.json'
];

for (const project of projects) {
  const result = spawnSync(process.execPath, ['--max-old-space-size=8192', compiler, '--noEmit', '-p', project], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
