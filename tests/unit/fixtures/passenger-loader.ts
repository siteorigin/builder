/**
 * An app's startup file loaded the way cPanel's Setup Node.js App starts it (#3337): Phusion Passenger's node-loader.js
 * (5.3 and 6.0) takes over the first http.Server#listen() before it `require()`s the file, ignoring the port and
 * options the app asks for and binding a socket of its own; a second listen() throws. LiteSpeed's lsnode.js, which
 * cPanel hosts on LiteSpeed start apps with, does the same, and then calls the file's exported listen(3000) when it has
 * not listened by the time require() returns: the loader holds a startup file to exporting none, which it exits 3 on.
 * Run as `node <loader> <startup file> <socket>`.
 */
import { spawn } from 'node:child_process';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:net';

export const PASSENGER_LOADER = `'use strict';
const http = require('node:http');
const [startupFile, socket] = process.argv.slice(2);
const originalListen = http.Server.prototype.listen;
let installed = false;
http.Server.prototype.listen = function (...args) {
	if (installed) throw new Error('http.Server.listen() was called more than once, which is not allowed because Phusion Passenger is in auto-install mode.');
	installed = true;
	if (typeof args[args.length - 1] === 'function') this.once('listening', args[args.length - 1]);
	return originalListen.call(this, socket);
};
const app = require(startupFile);
if (!installed && app && typeof app.listen === 'function') {
	console.error('The startup file exports listen(), which LiteSpeed calls on port 3000 in place of its own socket.');
	process.exit(3);
}
`;

/** A socket a loader can bind, unique to `name`: a Unix socket in `dir`, or a named pipe on Windows. */
export const loaderSocket = (dir: string, name: string): string => (process.platform === 'win32' ? `\\\\.\\pipe\\so-${name}-${process.pid}-${Date.now()}` : `${dir}/${name}.sock`);

/**
 * What a server bound to `socket` answers at `path`, as the host's web server would ask it, within five seconds: a GET,
 * or `ask`'s method with its headers, and the response's headers too.
 */
export function askSocket(socket: string, path: string, ask: { method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; type: string | undefined; body: string; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path, method: ask.method ?? 'GET', headers: { host: 'books.example', ...ask.headers }, signal: AbortSignal.timeout(5_000) }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, type: res.headers['content-type'], body, headers: res.headers }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * The environment a host gives the app: this computer's PATH and temporary folder, and `extra`, never this test run's
 * own (its NODE_OPTIONS, or a PORT or HOST of the shell it was started from).
 */
export function hostEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && ['PATH', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT'].includes(k.toUpperCase())) env[k] = v;
  return { ...env, ...extra };
}

/** A Node.js process a test started: what it has said, its exit code once it has exited, and a way to stop it. */
export interface StartedNode {
  said: () => string;
  /** undefined while it runs. */
  exitCode: () => number | null | undefined;
  /** Ask it to stop, and end it outright if it hasn't a few seconds on; settles once it has gone. */
  stop: () => Promise<void>;
}

export function startNode(args: string[], cwd: string, env: NodeJS.ProcessEnv): StartedNode {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  let code: number | null | undefined;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (said += d));
  child.on('error', (e) => (said += `\n${e.stack ?? e.message}`));
  const closed = new Promise<void>((done) =>
    child.once('close', (c) => {
      code = c;
      done();
    })
  );
  return {
    said: () => said,
    exitCode: () => code,
    stop: async () => {
      if (code !== undefined) return;
      child.kill();
      const stuck = setTimeout(() => child.kill('SIGKILL'), 3_000);
      await closed;
      clearTimeout(stuck);
    }
  };
}

/** What `check` gives once it gives anything without throwing, asked again until `ms` pass; it fails, with what the process said, once the process has exited. */
export async function whenReady<T>(started: StartedNode, check: () => T | Promise<T>, ms = 30_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    try {
      return await check();
    } catch (e) {
      if (started.exitCode() !== undefined) throw new Error(`It exited (${started.exitCode()}) before it answered: ${started.said()}`);
      if (Date.now() > until) throw new Error(`It didn't answer within ${ms} ms (${e instanceof Error ? e.message : String(e)}): ${started.said()}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/** The port a server started by hand says it listens on, as adapter-node says it: `Listening on http://<host>:<port>`. */
export const listeningPort = (said: string): number => {
  const port = /Listening on http:\/\/[^\s:]+:(\d+)/.exec(said)?.[1];
  if (!port) throw new Error('not listening yet');
  return Number(port);
};

/** A port nothing listens on just now, on loopback, for a server started by hand to be given. */
export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
    probe.on('error', reject);
  });
