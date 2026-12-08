/**
 * Previews of a media host's files in the editor (#4644). The editor's content security policy lets it load pictures
 * and media only from this computer, never from the web, so a file is previewed through a loopback address that reads
 * it from its host with the connection's own credentials (a private bucket previews too). Each preview is a ticket: a
 * random address that serves one file, and only while its preview is open. Byte ranges go through to the host, so a
 * long video starts and seeks without being read whole.
 *
 * The listener answers only on 127.0.0.1, only by that name (a name of the web resolved to it is refused), only GET
 * and HEAD, and only for a ticket it gave. What it serves is the type the file's name says, never sniffed and never a
 * page: a file opened on its own is sandboxed.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { discard, type MediaResponse } from './net';

/** How long a preview's address keeps working once nothing has asked for it: a preview left open past it shows nothing new. */
export const MEDIA_HOST_PREVIEW_IDLE_MS = 30 * 60_000;

/** Reads the file of a preview: the host's reply to a read of `range` (all of it without one). */
export type PreviewRead = (range: string | undefined, signal: AbortSignal) => Promise<MediaResponse>;

interface Ticket {
  /** The connection it reads with: removing the connection ends it. */
  connection: string;
  read: PreviewRead;
  contentType: string;
  /** When it stops working, unless it is asked for again first. */
  expires: number;
  /** The reads under way, ended with the ticket. */
  reads: Set<AbortController>;
}

/** A range of bytes as a player asks for one: one range, in numbers alone. */
const RANGE_RE = /^bytes=\d*-\d*$/;
const CONTENT_RANGE_RE = /^bytes (?:\d+-\d+|\*)\/(?:\d+|\*)$/;

export class MediaHostPreviews {
  private server: Server | null = null;
  private listening: Promise<number> | null = null;
  /** Ends a start of the listener under way, when the project closes before it is listening. */
  private abandon: ((e: Error) => void) | null = null;
  /** Bumped by stop, so a preview opened as the project closed is never handed out. */
  private generation = 0;
  /** Connections removed while the project is open: a preview of one that was on its way when it went is refused. */
  private readonly removed = new Set<string>();
  /** Lapses the previews nobody asks for, while any are open. */
  private sweeper: ReturnType<typeof setInterval> | null = null;
  private readonly tickets = new Map<string, Ticket>();
  private readonly now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
  }

  /** A preview of the file `read` reads, served as `contentType`: its address, and the ticket that ends it. */
  async open(read: PreviewRead, contentType: string, name: string, connection: string): Promise<{ url: string; ticket: string }> {
    this.sweep();
    // The file's name ends the address, so a player or a saved copy knows what it is; only the ticket is read.
    const tail = encodeURIComponent(name);
    const generation = this.generation;
    const port = await this.listen();
    if (generation !== this.generation) throw new Error('The previews were stopped.');
    if (this.removed.has(connection)) throw new Error('That media host is no longer connected.');
    const ticket = randomBytes(24).toString('hex');
    this.tickets.set(ticket, { connection, read, contentType, expires: this.now() + MEDIA_HOST_PREVIEW_IDLE_MS, reads: new Set() });
    this.sweeper ??= setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref?.();
    return { url: `http://127.0.0.1:${port}/${ticket}/${tail}`, ticket };
  }

  /** End every preview read with connection `id`: it was removed, and its credentials with it. */
  releaseConnection(id: string): void {
    this.removed.add(id);
    for (const [ticket, t] of [...this.tickets]) if (t.connection === id) this.release(ticket);
  }

  /** End a preview: its address stops working, and any read of it under way stops. */
  release(ticket: unknown): void {
    if (typeof ticket !== 'string') return;
    const t = this.tickets.get(ticket);
    if (!t) return;
    this.tickets.delete(ticket);
    for (const c of t.reads) c.abort();
    if (!this.tickets.size && this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  /** End every preview and stop listening: the project closed. */
  stop(): void {
    for (const ticket of [...this.tickets.keys()]) this.release(ticket);
    this.generation++;
    this.abandon?.(new Error('The previews were stopped.'));
    this.abandon = null;
    const server = this.server;
    this.server = null;
    this.listening = null;
    if (server) {
      server.closeAllConnections();
      server.close();
    }
  }

  /** How many previews are open: for tests. */
  get size(): number {
    return this.tickets.size;
  }

  private sweep() {
    const now = this.now();
    for (const [ticket, t] of [...this.tickets]) if (t.expires < now && !t.reads.size) this.release(ticket);
  }

  private listen(): Promise<number> {
    if (this.listening) return this.listening;
    const server = createServer((req, res) => void this.answer(req, res, server));
    this.server = server;
    const listening = new Promise<number>((done, fail) => {
      this.abandon = fail;
      server.once('error', fail);
      server.listen(0, '127.0.0.1', () => done((server.address() as AddressInfo).port));
    });
    this.listening = listening;
    listening.then(
      () => {
        if (this.listening === listening) this.abandon = null;
      },
      () => undefined
    );
    listening.catch(() => {
      if (this.listening === listening) {
        this.listening = null;
        this.server = null;
      }
    });
    return listening;
  }

  private async answer(req: IncomingMessage, res: ServerResponse, server: Server) {
    const refuse = (status: number) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end();
    };
    const port = (server.address() as AddressInfo | null)?.port;
    // Only by this computer's own address: a web name that resolves here (DNS rebinding) is not one of the editor's.
    if (!port || req.headers.host !== `127.0.0.1:${port}`) return refuse(421);
    if (req.method !== 'GET' && req.method !== 'HEAD') return refuse(405);
    const ticket = /^\/([0-9a-f]{48})\/[^/]*$/.exec((req.url ?? '').split('?')[0])?.[1];
    const t = ticket ? this.tickets.get(ticket) : undefined;
    if (!t || t.expires < this.now()) {
      if (ticket && t) this.release(ticket);
      return refuse(404);
    }
    t.expires = this.now() + MEDIA_HOST_PREVIEW_IDLE_MS;
    const range = typeof req.headers.range === 'string' && RANGE_RE.test(req.headers.range.trim()) ? req.headers.range.trim() : undefined;
    const controller = new AbortController();
    t.reads.add(controller);
    // The player let go (it seeked, or the preview closed): the read from the host stops with it.
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
      t.reads.delete(controller);
      // Idle time counts from when the last read ended, not when it began.
      t.expires = this.now() + MEDIA_HOST_PREVIEW_IDLE_MS;
    });
    let reply: MediaResponse;
    try {
      reply = await t.read(range, controller.signal);
    } catch {
      t.reads.delete(controller);
      return res.headersSent || res.destroyed ? undefined : refuse(502);
    }
    if (controller.signal.aborted || res.destroyed) return reply.body.destroy();
    if (reply.status !== 200 && reply.status !== 206 && reply.status !== 416) {
      if (req.method === 'HEAD') reply.body.destroy();
      else discard(reply);
      return refuse(reply.status === 404 ? 404 : 502);
    }
    const headers: Record<string, string> = {
      'content-type': t.contentType,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'accept-ranges': 'bytes'
    };
    // A refused range's own words are not sent, so it says it holds nothing.
    const length = reply.status === 416 ? '0' : reply.headers['content-length'];
    if (length && /^\d+$/.test(length)) headers['content-length'] = length;
    const contentRange = reply.headers['content-range'];
    if (contentRange && CONTENT_RANGE_RE.test(contentRange)) headers['content-range'] = contentRange;
    res.writeHead(reply.status, headers);
    if (req.method === 'HEAD' || reply.status === 416) {
      // Never read through: a HEAD of a long video would otherwise download it all.
      reply.body.destroy();
      return res.end();
    }
    // Ending the preview (or the player letting go) ends the stream too, whatever the host's reply does.
    await pipeline(reply.body, res, { signal: controller.signal }).catch(() => {
      reply.body.destroy();
      res.destroy();
    });
  }
}
