import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { join } from 'node:path';
import { EDITOR_CONTEXT, EDITOR_OUTPUT, type EditorBackend } from '@shared/editor-models';
import type { EditorPlan } from './catalogue';
import { QWEN35_EOS, QWEN35_EOT } from './qwen35-wire';

const failure = () => new Error('The on-device engine stopped. Reload the model in Settings and try again.');

export type ToolContext = 'start' | 'continue';
export type NativeReply = { tokens: number[]; stop: 'eos' | 'limit' | 'repeat' };
export interface NativeSession {
  backend: EditorBackend;
  generate(tokens: number[], limit: number, signal: AbortSignal, toolContext?: ToolContext): Promise<NativeReply>;
  close(): Promise<void>;
  readonly ended: boolean;
}

export function parseFrame(raw: string, id: number, limit: number): NativeReply {
  let frame: unknown;
  try {
    frame = JSON.parse(raw);
  } catch {
    throw failure();
  }
  if (
    !frame ||
    typeof frame !== 'object' ||
    !('id' in frame) ||
    frame.id !== id ||
    !('stop' in frame) ||
    typeof frame.stop !== 'string' ||
    !['eos', 'limit', 'repeat'].includes(frame.stop) ||
    !('tokens' in frame) ||
    !Array.isArray(frame.tokens) ||
    frame.tokens.length > limit ||
    frame.tokens.some((t) => !Number.isInteger(t) || t < 0 || t > 248069 || t === QWEN35_EOT || t === QWEN35_EOS)
  )
    throw failure();
  return { tokens: frame.tokens, stop: frame.stop as NativeReply['stop'] };
}

/** One verified helper. No server, inherited credentials, prompt on the command line or stderr log. */
class NativePipe implements NativeSession {
  private child: ChildProcessByStdio<Writable, Readable, null>;
  private sequence = 0;
  private buffer = '';
  private pending?: { resolve: (s: string) => void; reject: (e: Error) => void };
  private readonly closed: Promise<void>;
  ended = false;
  backend!: EditorBackend;

  constructor(
    dir: string,
    plan: EditorPlan,
    private cpu: boolean
  ) {
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMDATA'])
      if (process.env[key]) env[key] = process.env[key];
    const args = plan.platform === 'darwin-arm64' ? [dir] : [join(dir, 'model.gguf'), ...(cpu ? ['--cpu'] : [])];
    if (plan.buffers !== 'balanced') args.push(plan.buffers === 'compact' ? '--compact' : '--fast');
    const p = (this.child = spawn(join(dir, plan.executable), args, {
      cwd: dir,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      env
    }));
    this.closed = new Promise((resolve) =>
      p.once('close', () => {
        this.fail();
        resolve();
      })
    );
    p.on('error', () => this.fail());
    p.stdin.on('error', () => this.fail());
    p.stdout.on('error', () => this.fail());
    p.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const line = this.buffer + chunk;
      const split = line.indexOf('\n');
      if (!this.pending || line.length > 16384 || (split >= 0 && split !== line.length - 1)) return this.fail();
      if (split === -1) {
        this.buffer = line;
        return;
      }
      this.buffer = '';
      this.pending.resolve(line);
      this.pending = undefined;
    });
  }
  private fail() {
    if (this.ended) return;
    this.ended = true;
    this.pending?.reject(failure());
    this.pending = undefined;
    this.buffer = '';
    if (this.child.exitCode === null && !this.child.killed) this.child.kill();
  }
  async close() {
    this.fail();
    await this.closed;
  }
  private async exchange(signal: AbortSignal, request?: string) {
    if (this.ended || this.pending) throw failure();
    signal.throwIfAborted();
    const abort = () => this.fail();
    signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, request ? 180_000 : 90_000);
    try {
      return await new Promise<string>((resolve, reject) => {
        this.pending = { resolve, reject };
        if (request) this.child.stdin.write(request + '\n');
      });
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    }
  }
  async load(plan: EditorPlan, signal: AbortSignal) {
    const hello = JSON.parse(await this.exchange(signal));
    const expected = plan.platform === 'darwin-arm64' ? ['mlx'] : plan.platform === 'win32-x64' && !this.cpu ? ['cpu', 'vulkan'] : ['cpu'];
    if (hello?.ready !== true || hello.context !== EDITOR_CONTEXT || !expected.includes(hello.backend)) throw failure();
    this.backend = hello.backend;
    // A cold Vulkan driver can spend a minute compiling shaders on the first
    // dispatch. Exercise one batch of newline tokens and two decode steps
    // while still loading. The helper destroys that context before replying.
    if (this.backend === 'vulkan') await this.generate(Array<number>(512).fill(198), 2, signal);
  }
  async generate(prompt: number[], limit: number, signal: AbortSignal, toolContext?: ToolContext) {
    const id = ++this.sequence;
    try {
      if (!prompt.length || limit <= 0 || limit > EDITOR_OUTPUT || prompt.length + limit > EDITOR_CONTEXT) throw failure();
      const context = this.backend === 'cpu' && toolContext ? { toolContext } : {};
      const raw = await this.exchange(signal, JSON.stringify({ id, prompt, limit, ...context }));
      return parseFrame(raw, id, limit);
    } catch {
      await this.close();
      throw failure();
    }
  }
}

export async function openNative(dir: string, plan: EditorPlan, cpu: boolean, signal: AbortSignal): Promise<NativeSession> {
  signal.throwIfAborted();
  let session: NativePipe | undefined;
  try {
    session = new NativePipe(dir, plan, cpu);
    await session.load(plan, signal);
    signal.throwIfAborted();
    return session;
  } catch {
    await session?.close();
    throw failure();
  }
}
