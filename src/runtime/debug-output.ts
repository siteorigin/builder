/**
 * Vite's own debug output, when the author opted into it (#3416, SITEORIGIN_VITE_DEBUG in the main process): its debug
 * package writes each record to stderr in one write, as `<ISO time> <namespace> <message>`, a message running over as
 * many lines as it needs. Each such write is taken here, whole, and sent on for the trace, so its lines never reach the
 * server's log or a stopped preview's cause; every other write goes to stderr as before.
 */

/**
 * A debug record as the debug package writes it when stderr is not a terminal: the time, then the namespace, which has
 * a colon in it (`vite:deps`), so a project's own timestamped line (`… ERROR …`) still reaches stderr.
 */
const RECORD = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z [\w@./-]+:[\w:@./-]+ /;

type Write = (chunk: unknown, ...rest: unknown[]) => boolean;

/** Send `stream`'s debug records to `send` from now on, until the function returned puts its writes back. */
export function routeDebugOutput(stream: { write: Write }, send: (record: string) => void): () => void {
  const write = stream.write;
  stream.write = function (chunk: unknown, ...rest: unknown[]) {
    // Only text as the debug package writes it: a string or bytes, with no encoding but UTF-8 named.
    const encoding = typeof rest[0] === 'string' ? rest[0].toLowerCase() : 'utf8';
    const text =
      encoding !== 'utf8' && encoding !== 'utf-8'
        ? null
        : typeof chunk === 'string'
          ? chunk
          : chunk instanceof Uint8Array
            ? Buffer.from(chunk).toString('utf8')
            : null;
    if (text === null || !RECORD.test(text)) return write.call(stream, chunk, ...rest);
    try {
      send(text.trimEnd());
    } catch {
      // A record that cannot be sent is dropped: debug output never stops what wrote it.
    }
    // Taken, as a write that went through: whoever asked to hear when it was written still hears.
    const done = rest.find((r): r is () => void => typeof r === 'function');
    if (done) queueMicrotask(done);
    return true;
  } as Write;
  return () => {
    stream.write = write;
  };
}
