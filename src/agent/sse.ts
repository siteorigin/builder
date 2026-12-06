/** Server-sent event framing shared by the adapters that read a chat completions stream over fetch. */

/** Splits a server-sent event stream into data payloads, across chunk boundaries and any line ending. */
export class SseParser {
  private buffer = '';
  private data: string[] = [];
  private event = '';
  /** The last chunk ended in CR, so an LF opening the next one belongs to the same line ending. */
  private skipLf = false;

  push(chunk: string): string[] {
    if (chunk && this.skipLf) {
      if (chunk[0] === '\n') chunk = chunk.slice(1);
      this.skipLf = false;
    }
    this.buffer += chunk;
    const out: string[] = [];
    for (;;) {
      const m = /\r\n|\n|\r/.exec(this.buffer);
      if (!m) return out;
      const line = this.buffer.slice(0, m.index);
      this.buffer = this.buffer.slice(m.index + m[0].length);
      if (m[0] === '\r' && !this.buffer) this.skipLf = true;
      this.line(line, out);
    }
  }

  /** Characters held for a frame not complete yet. */
  get pending(): number {
    return this.buffer.length + this.data.reduce((n, d) => n + d.length, 0);
  }

  flush(): string[] {
    const out: string[] = [];
    if (this.buffer) this.line(this.buffer, out);
    this.buffer = '';
    this.line('', out);
    return out;
  }

  private line(line: string, out: string[]) {
    if (!line) {
      if (this.data.length) {
        const payload = this.data.join('\n');
        if (this.event !== 'error') out.push(payload);
        else {
          const v = safeJson(payload);
          out.push(v && typeof v === 'object' && 'error' in v ? payload : JSON.stringify({ error: v ?? payload }));
        }
      }
      this.data = [];
      this.event = '';
    } else if (line.startsWith('data:')) this.data.push(line.slice(5).replace(/^ /, ''));
    else if (line.startsWith('event:')) this.event = line.slice(6).trim();
    // llama-server reports a failure after the headers as an `error:` field.
    else if (line.startsWith('error:')) this.data.push(JSON.stringify({ error: safeJson(line.slice(6).trim()) ?? line.slice(6).trim() }));
  }
}

export function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

