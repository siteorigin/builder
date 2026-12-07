/**
 * The project CLI as a process (#4576): the theme releases it checks projects against registered, the command run with
 * the process's own input and output, and its exit code set. A signal that arrived while files were being written
 * waited for the write to finish or be put back, and is said in the exit code (130 for SIGINT, 143 for SIGTERM).
 */
import { registerPacks, type ThemePack } from '@catalogue/index';
import { runCli } from './cli';
import { signalDuringWrite } from './transaction';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function main(argv: readonly string[], packs: ThemePack[]): Promise<void> {
  registerPacks(packs);
  const code = await runCli(argv, {
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t),
    stdin: readStdin
  });
  const signal = signalDuringWrite();
  process.exitCode = signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : code;
}
