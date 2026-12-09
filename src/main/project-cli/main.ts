/**
 * The project CLI as a process (#4576): the command run with the process's own input and output, and its exit code set,
 * with the theme releases a command on a project checks it against read from disk first (themes.ts). A signal that
 * arrived while files were being written waited for the write to finish or be put back, and is said in the exit code
 * (130 for SIGINT, 143 for SIGTERM). `siteorigin mcp` serves the same commands as a local MCP server (#4577, mcp.ts)
 * until its client goes.
 */
import { runCli } from './cli';
import { fetchPinnedTheme, type FetchThemeArgs } from './fetch-theme';
import { runMcp } from './mcp';
import { loadCliThemes } from './themes';
import { signalDuringWrite } from './transaction';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

interface MainOptions {
  /** The folder of the app the CLI came with, whose `resources/packs` hold the releases it ships, if it has one. */
  resources?: string;
  /** The app's version, which `siteorigin mcp` gives its clients. */
  version?: string;
}

export async function main(argv: readonly string[], { resources, version }: MainOptions = {}): Promise<void> {
  const loadThemes = (themesDir: string | undefined) => loadCliThemes({ resources, themesDir, env: process.env });
  if (argv[0] === 'mcp') {
    // Standard output carries the protocol and nothing else: anything logged goes to standard error.
    console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args);
    const code = await runMcp(
      argv.slice(1),
      { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, signals: process },
      { version, loadThemes }
    );
    // The client's input may still be open (a signal, a client that stopped reading): nothing is left to wait for.
    process.exit(code);
  }
  // `theme fetch` stops at a signal, and its download and staging are removed before the process ends.
  const stop = new AbortController();
  let stopped: NodeJS.Signals | null = null;
  const onSignal = (s: NodeJS.Signals) => {
    stopped ??= s;
    stop.abort();
  };
  const fetchTheme = async (args: FetchThemeArgs, themesDir: string | undefined) => {
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    try {
      return await fetchPinnedTheme(args, {
        version: version ?? '0.0.0',
        env: process.env,
        reload: () => loadThemes(themesDir),
        signal: stop.signal
      });
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  };
  const code = await runCli(
    argv,
    {
      stdout: (t) => process.stdout.write(t),
      stderr: (t) => process.stderr.write(t),
      stdin: readStdin
    },
    { loadThemes, fetchTheme }
  );
  const signal = signalDuringWrite() ?? stopped;
  process.exitCode = signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : code;
}
