/**
 * What the app does at the author's own web server, written to the main process's log (#3334, main-log.ts): each Test
 * and connect, browse and publish says which server, port and folder it is for, its stages and how long each took, how
 * signing in went, how many files and bytes went, and what the server replied when something failed, so a report from
 * someone else's hosting can be read back. Every line carries the operation's name and number, and the time since it
 * began, as a browse may run beside a publish: `publish #3 +812ms sign in: done in 240ms`.
 *
 * All of it goes through one cleaning (`clean`), so whatever is logged of a server, a host report or a command run over
 * SSH included (`output`), never holds the password, private key or passphrase signed in with, nor can a reply write a
 * line of its own. A file's contents are never logged: of a reply to a request that carried one, which may quote it,
 * only its code and well-known words are written (KNOWN_WORDS). Logging never throws, and never changes what an operation does.
 */
import { REDACTED } from '../sources/redact';
import { MIN_SECRET_LENGTH, secretForms } from '@shared/sources';
import {
  ConnectionLost,
  credentialSecrets,
  normalizeFolder,
  privateKeyLines,
  WebServerError,
  type RemoteFolder,
  type WebServerTarget
} from './web-server';

/** Takes one entry for the log file. */
export type WebServerLogWrite = (entry: string) => void;

/** One operation's log. */
export interface WebServerLog {
  /** Something worth knowing, as it happens; `words` are ones that may repeat the server's, left out once it refused a request that carried a file. */
  note(text: string, words?: string): void;
  /** A stage begins: call what it returns once it is done. One still open when the operation stops is said to have stopped. */
  stage(name: string, detail?: string): (detail?: string) => void;
  /** What the server answered a request it refused, or how the connection failed under it. The first few of each `kind` are written, the rest counted. */
  reply(kind: string, what: string, e: unknown, carriedFile?: boolean): void;
  /** The operation (or one connection of it) stopped: `why` in words of the app's own, or the error that stopped it. */
  stopped(why: unknown): void;
  /** Text from the server, over as many lines as it has (a command's output, a host report). Given whole: a secret cut in two between calls would not be found. */
  output(what: string, text: string): void;
  /** `remote`, with what it refuses written here, and how many requests and bytes it took once it is closed. */
  watch(remote: RemoteFolder): RemoteFolder;
}

/** The longest text of one line, once the secrets are out of it. */
const MAX_TEXT = 1000;
/** The longest name of a request (its path), so a long one never leaves the reply out of the line. */
const MAX_WHAT = 400;
/** The longest output written of one command. */
const MAX_OUTPUT = 6000;
/** How many replies of one kind are written before the rest are only counted: a publish of thousands of files stays short. */
const MAX_REPLIES = 5;

const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EHOSTDOWN',
  'ENETDOWN',
  'EPIPE',
  'EADDRNOTAVAIL'
]);
/** SFTP's status for a request the account may not make. */
const SFTP_PERMISSION_DENIED = 3;

const messageOf = (e: unknown): string => {
  const message = e instanceof Error ? e.message : String(e);
  // A server tried at several addresses fails with no message of its own, only each address's.
  const each = (e as { errors?: unknown } | null)?.errors;
  return (
    message ||
    (Array.isArray(each) ? each.map((x) => (x instanceof Error ? x.message : String(x))).join('; ') : '') ||
    'no reason was given'
  );
};

/** The same without the code an FTP reply begins with, which is written beside it. */
const wordsOf = (e: unknown): string => {
  const code = String((e as { code?: unknown } | null)?.code ?? '');
  const message = messageOf(e);
  return /^\d+$/.test(code) && message.startsWith(code) ? message.slice(code.length).replace(/^[- ]/, '') : message;
};

/** What kind of failure `e` is, when it can be told: a timeout, a connection, a refused sign-in or a permission. */
export function failureKind(e: unknown): 'timeout' | 'connection failed' | 'sign-in refused' | 'permission denied' | null {
  if (e instanceof WebServerError) return e.code === 'auth-rejected' ? 'sign-in refused' : null;
  const { code, level } = (e ?? {}) as { code?: unknown; level?: unknown };
  const message = messageOf(e);
  // ssh2's errors of the connection itself have a level, and numbers of their own.
  if (code === SFTP_PERMISSION_DENIED && level === undefined) return 'permission denied';
  if (code === 'ETIMEDOUT' || level === 'client-timeout' || /\btime(d )?-?out\b|\bETIMEDOUT\b/i.test(message)) return 'timeout';
  if (level === 'client-authentication' || code === 530 || code === 430) return 'sign-in refused';
  if (
    e instanceof ConnectionLost ||
    level === 'client-socket' ||
    level === 'client-dns' ||
    code === 421 ||
    code === 425 ||
    code === 426 ||
    (typeof code === 'string' && CONNECTION_CODES.has(code))
  )
    return 'connection failed';
  if (/permission denied|access (is )?denied|not permitted|\bEACCES\b|\bEPERM\b/i.test(message)) return 'permission denied';
  return null;
}

/** What servers say of a file they won't take, the only words written of a reply to a request that carried one. */
const KNOWN_WORDS =
  /disk quota exceeded|quota exceeded|exceeded storage allocation|no space left(?: on device)?|permission denied|access (?:is )?denied|operation not permitted|not allowed|no such file(?: or directory)?|file (?:name )?too (?:long|large)|read-only file ?system|file exists|is a directory|not a directory|failure|timeout|timed out|connection (?:was )?closed|connection reset|broken pipe/i;

/** A terminal's colors and cursor moves, taken out whole: one in the middle of a secret would hide it. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\^_])/g;
/** A secret as a page of HTML may write it. */
const inHtml = (v: string) => {
  const escaped = v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return ['&#39;', '&#x27;', '&apos;', "'"].flatMap((quote) =>
    ['&quot;', '&#34;', '"'].map((double) => escaped.replace(/'/g, quote).replace(/"/g, double))
  );
};
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The least shift that lays `f` over itself (abab: 2): finds of it that overlap are each a whole number of these on. */
function period(f: string): number {
  const border = new Int32Array(f.length);
  for (let i = 1, k = 0; i < f.length; i++) {
    while (k && f[i] !== f[k]) k = border[k - 1];
    if (f[i] === f[k]) k++;
    border[i] = k;
  }
  return f.length - border[f.length - 1];
}
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
/** Characters that could end a line, or be acted on by what shows the log: all but a newline, when `lines` are kept. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;
// eslint-disable-next-line no-control-regex
const CONTROL_BUT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;

/** Takes a credential out of text, however a server may write it, and anything that could forge a line. */
function cleaner(credential: Pick<WebServerTarget, 'password' | 'privateKey' | 'passphrase'>) {
  // An escape in either case is the same character (%2b, %2B). Text is searched as it is and with each of its escapes in
  // capitals, which keeps every character where it was, so what either finds comes out of the text as it is.
  const upperEscapes = (text: string) => text.replace(/%[0-9a-f]{2}/gi, (x) => x.toUpperCase());
  const values = new Set<string>();
  const short: RegExp[] = [];
  const add = (v: string) => {
    if (v.length >= MIN_SECRET_LENGTH) values.add(v);
    // A secret this short is in half the words there are: only where it stands alone.
    else if (v)
      for (const s of new Set([v, upperEscapes(v)])) short.push(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(s)}(?![\\p{L}\\p{N}])`, 'gu'));
  };
  for (const v of credentialSecrets(credential)) {
    add(v);
    for (const form of [
      v.replace(/\r\n/g, '\n'),
      v.replace(/\s+/g, ' ').trim(),
      Buffer.from(v).toString('base64').replace(/=+$/, ''),
      Buffer.from(v).toString('base64url'),
      ...inHtml(v)
    ])
      if (form !== v) add(form);
  }
  if (credential.privateKey) add(privateKeyLines(credential.privateKey).join(''));
  // As an address or a JSON body would carry each, its escapes in either case, so escaped again it is found either way (%252b).
  for (const v of [...values])
    for (const form of secretForms(v)) values.add(form).add(form.replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase()));
  const forms = [...new Set([...values].flatMap((v) => secretForms(v)).flatMap((v) => [v, upperEscapes(v)]))].map(
    (f) => [f, period(f)] as const
  );
  const redact = (input: string) => {
    const text = input.replace(PRIVATE_KEY, '[private key]');
    const upper = upperEscapes(text);
    // How far a find starting at each place reaches, every find counted where finds overlap.
    let reach: Int32Array | undefined;
    for (const within of new Set([text, upper])) {
      for (const [f, p] of forms)
        for (let at = within.indexOf(f); at !== -1; at = within.indexOf(f, at + 1)) {
          // A run of finds each `p` on from the last is followed in one pass, to the last whole find in it.
          const first = at;
          for (let end = at + f.length; end < within.length && within[end] === within[end - p];) if (++end - at - p >= f.length) at += p;
          reach ??= new Int32Array(text.length + 1);
          reach[first] = Math.max(reach[first], at + f.length);
        }
      for (const re of short)
        for (const m of within.matchAll(re)) {
          reach ??= new Int32Array(text.length + 1);
          reach[m.index] = Math.max(reach[m.index], m.index + m[0].length);
        }
    }
    if (!reach) return text;
    // Where finds overlap they are one secret, gone whole.
    let out = '';
    let shown = 0;
    for (let i = 0, start = 0, end = 0; i <= text.length; i++) {
      if (i === end && end > start) [out, shown] = [`${out}${text.slice(shown, start)}${REDACTED}`, end];
      if (reach[i] > Math.max(i, end)) [start, end] = [i < end ? start : i, reach[i]];
    }
    return out + text.slice(shown);
  };
  // A secret's start, with its escapes in capitals as far as they go (%2F%C of %2f%c3).
  const escapesUp = (text: string) => text.replace(/%[0-9a-f]{1,2}/gi, (x) => x.toUpperCase());
  const starts = [...values].map((v) => [v, escapesUp(v)] as const);
  /** Words of the app's own may carry a reply already cut short (reasonOf), and with it the start of a secret's other form. */
  const redactCut = (text: string) => {
    const parts = text.split('…');
    return parts
      .map((part, i) => {
        if (i === parts.length - 1) return part;
        const up = escapesUp(part);
        let cut = 0;
        for (const [v, vUp] of starts)
          for (let n = Math.min(v.length, part.length); n > cut && n >= MIN_SECRET_LENGTH; n--)
            if (part.endsWith(v.slice(0, n)) || up.endsWith(vUp.slice(0, n))) cut = n;
        return cut ? `${part.slice(0, -cut)}[secret]` : part;
      })
      .join('…');
  };
  return {
    /** The text with the credential taken out in each form above, and nothing else changed. */
    redact: (text: string) => redact(redact(text)),
    /** Secrets go before the text is folded or cut, so none is left in part, and once more as folding may join one. */
    clean(text: string, max: number, lines = false): string {
      const folded = redactCut(
        redact(redact(text.replace(ANSI, '').replace(/\r\n?/g, '\n')).replace(lines ? CONTROL_BUT_NEWLINE : CONTROL, ' '))
      );
      return folded.length > max ? `${folded.slice(0, max)}… (${folded.length - max} more characters)` : folded;
    }
  };
}

/** Takes `credential` out of text in every form the log takes it out of: for text that goes elsewhere (a host report, #3336). */
export const credentialRedactor = (
  credential: Pick<WebServerTarget, 'password' | 'privateKey' | 'passphrase'>
): ((text: string) => string) => cleaner(credential).redact;

let operations = 0;

/** The log of one operation (`name`: Test and connect, browse, publish) at `target`, written through `write`; none without it. */
export function openWebServerLog(write: WebServerLogWrite | null, name: string, target: WebServerTarget): WebServerLog | undefined {
  if (!write) return undefined;
  const began = performance.now();
  const since = (from: number) => `${Math.round(performance.now() - from)}ms`;
  const operation = `${name} #${++operations}`;
  const { clean } = cleaner(target);
  /** A request that carried a file was refused: the app's own errors may repeat the reply, and it the file, so their words are left out from then on. */
  let fileRefused = false;
  const wordsOrNone = (words: string) => (fileRefused ? '(what the server replied is above)' : words);
  /** Logging never throws: a line that can't be written is dropped. */
  const safely = (run: () => void) => {
    try {
      run();
    } catch {
      // Dropped.
    }
  };
  const line = (text: string) => write(`${operation} +${since(began)} ${clean(text, MAX_TEXT)}`);
  const open = new Set<{ name: string; from: number }>();
  const replies = new Map<string, { count: number; last: string | null }>();
  const said = (e: unknown, carriedFile = false) => {
    if (e instanceof WebServerError) return `${failureKind(e) ?? e.code} (${e.step}): ${wordsOrNone(e.message)}`;
    const { code } = (e ?? {}) as { code?: unknown };
    const kind = failureKind(e);
    return `${kind ? `${kind}: ` : ''}${typeof code === 'number' || typeof code === 'string' ? `[${code}] ` : ''}${carriedFile ? (KNOWN_WORDS.exec(messageOf(e))?.[0] ?? '(other words left out, as they may quote the file)') : wordsOf(e)}`;
  };

  /** The replies only counted so far, and the last of each kind, which may be what stopped the operation. */
  const flush = () => {
    for (const [kind, { count, last }] of replies)
      if (last) line(`${kind}: ${count - MAX_REPLIES} more refused or failed, the last ${last}`);
    replies.clear();
  };

  const log: WebServerLog = {
    note: (text, words) => safely(() => line(words === undefined ? text : `${text}: ${wordsOrNone(words)}`)),
    stage(stage, detail) {
      const at = { name: stage, from: performance.now() };
      safely(() => {
        open.add(at);
        line(`${stage}: ${detail ?? 'started'}`);
      });
      return (outcome) =>
        safely(() => {
          if (open.delete(at)) line(`${stage}: done in ${since(at.from)}${outcome ? `, ${outcome}` : ''}`);
        });
    },
    reply: (kind, what, e, carriedFile = false) =>
      safely(() => {
        if (carriedFile) fileRefused = true;
        const seen = replies.get(kind) ?? { count: 0, last: null };
        replies.set(kind, seen);
        const text = `${clean(what, MAX_WHAT)}: ${said(e, carriedFile)}`;
        seen.last = ++seen.count > MAX_REPLIES ? text : null;
        if (!seen.last) line(text);
      }),
    stopped: (why) =>
      safely(() => {
        flush();
        for (const at of open) line(`${at.name}: stopped after ${since(at.from)}`);
        open.clear();
        line(`stopped: ${typeof why === 'string' ? why : said(why, fileRefused)}`);
      }),
    output: (what, text) =>
      safely(() => {
        // Each line marked, so none reads as an entry of the log.
        const lines = clean(text, MAX_OUTPUT, true).replace(/\n+$/, '').split('\n');
        write(`${operation} +${since(began)} ${clean(what, MAX_TEXT)}:\n${lines.map((l) => `  | ${l}`).join('\n')}`);
      }),
    watch(remote) {
      const took = new Map<string, { count: number; bytes: number }>();
      let closed = false;
      const request = <T>(kind: string, path: string, run: Promise<T>, sent?: Buffer): Promise<T> =>
        run.then(
          (value) => {
            const t = took.get(kind) ?? { count: 0, bytes: 0 };
            took.set(kind, { count: t.count + 1, bytes: t.bytes + (sent?.length ?? (Buffer.isBuffer(value) ? value.length : 0)) });
            return value;
          },
          (e: unknown) => {
            // Once the app itself closed the connection, whatever was under way fails with it.
            if (!closed) log.reply(kind, `${kind} ${path}`, e, !!sent);
            throw e;
          }
        );
      log.note(`connected, up to ${remote.parallel ?? 1} requests at once`);
      return {
        parallel: remote.parallel,
        list: (dir) => request('list', dir, remote.list(dir)),
        read: (path) => request('read', path, remote.read(path)),
        write: (path, bytes) => request('write', path, remote.write(path, bytes), bytes),
        append: (path, bytes, offset) => request('append', path, remote.append(path, bytes, offset), bytes),
        mkdir: (path) => request('make folder', path, remote.mkdir(path)),
        rename: (from, to) => request('rename', `${from} to ${to}`, remote.rename(from, to)),
        remove: (path) => request('delete', path, remote.remove(path)),
        // A command's output is never written here: what it prints may be the account's secrets (#3336).
        ...(remote.run
          ? { run: (command: string, opts: { timeoutMs: number; maxBytes: number }) => request('run', command, remote.run!(command, opts)) }
          : {}),
        ...(remote.realpath ? { realpath: (path: string) => request('realpath', path, remote.realpath!(path)) } : {}),
        software: remote.software,
        close() {
          const first = !closed;
          closed = true;
          // Closed before anything is written, so a slow disk never holds up a cancel.
          remote.close();
          if (first) {
            safely(flush);
            log.note(
              `connection closed, requests answered: ${[...took].map(([kind, t]) => `${kind} ${t.count}${t.bytes ? ` (${t.bytes} bytes)` : ''}`).join(', ') || 'none'}`
            );
          }
        }
      };
    }
  };
  log.note(
    `${target.protocol}://${target.host}:${target.port ?? (target.protocol === 'sftp' ? 22 : 21)}, folder ${normalizeFolder(target.folder)}, signing in with ${target.privateKey ? `a private key${target.passphrase ? ' and its passphrase' : ''}${target.password ? ' or a password' : ''}` : 'a password'}, ${target.trustedFingerprint ? `accepted identity ${target.trustedFingerprint}` : 'no identity accepted yet'}`
  );
  return log;
}
