/**
 * The reply a failed Test shows when a REST or GraphQL source sent no list of records where its settings say (#3048):
 * small whatever the server sent, with the paths of its lists as the settings can be given them, and checked again
 * when it comes back from the worker.
 */
import { describe, expect, it } from 'vitest';
import { isSourceReply, listPaths, MAX_REPLY_BYTES, MAX_REPLY_PATHS, replyPreview } from '../../src/main/sources/reply-preview';
import { readPath } from '@shared/source-paths';

describe('a reply with no list of records where the settings say', () => {
  it('names the lists of records in it nearest the top first, each a path that reads it back', () => {
    const body = {
      meta: { tags: ['a', 'b'] },
      'with.dot': [{ id: 1 }],
      ' padded ': [{ id: 1 }],
      '01': [{ id: 1 }],
      groups: [{ members: [{ id: 1 }] }],
      '0': { items: [{ id: 3 }] },
      wrap: { inner: { list: [{ id: 4 }] } }
    };
    const paths = listPaths(body);
    // Lists of text are no records; a name a path cannot say as it is, or as the settings keep it, is left out; and a
    // list inside a list is not named, since a path through one item reads that item's records alone.
    expect(paths).toEqual(['groups', '0.items', 'wrap.inner.list']);
    for (const p of paths) expect(Array.isArray(readPath(body, p))).toBe(true);
    expect(listPaths([{ id: 1 }])).toEqual(['']);
    expect(listPaths('text')).toEqual([]);
    // A list found before a wide run of names is still named.
    expect(listPaths({ items: [{ id: 1 }], ...Object.fromEntries(Array.from({ length: 30_000 }, (_, i) => [`m${i}`, i])) })).toEqual([
      'items'
    ]);
    expect(listPaths(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`l${i}`, [{ id: i }]])))).toHaveLength(MAX_REPLY_PATHS);
  });

  it('stays small and keeps every name as it is, __proto__ included', () => {
    const wide = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`key${i}`, 'value '.repeat(10)]));
    const shown = replyPreview(wide);
    expect(shown.clipped).toBe(true);
    expect(JSON.stringify(shown.value).length).toBeLessThan(MAX_REPLY_BYTES * 1.2);
    let deep: unknown = [{ id: 1 }];
    for (let i = 0; i < 20; i++) deep = { next: deep };
    expect(JSON.stringify(replyPreview(deep).value)).toContain('Nested too deeply to show here.');
    const odd = replyPreview(JSON.parse('{"__proto__": {"polluted": true}, "long": "' + 'k'.repeat(200) + '"}'));
    expect(Object.getPrototypeOf(odd.value)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(odd.value, '__proto__')?.value).toEqual({ polluted: true });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    // Measured as JSON writes it: text of escapes still fits what the main process takes.
    const escaped = replyPreview(
      Object.fromEntries([['items', [{ id: 1 }]], ...Array.from({ length: 40 }, (_, i) => [`s${i}`, '\u0000'.repeat(500)])])
    );
    expect(escaped.clipped).toBe(true);
    expect(escaped.paths).toEqual(['items']);
    expect(isSourceReply(escaped)).toBe(true);
    expect(replyPreview({ ['k'.repeat(101)]: 1 })).toEqual({ value: {}, paths: [], clipped: true });
    expect(replyPreview({ a: [1, 2] })).toEqual({ value: { a: [1, 2] }, paths: [], clipped: false });
  });

  it('is taken from the worker only in the shape replyPreview makes', () => {
    expect(isSourceReply(replyPreview({ items: [{ id: 1 }] }))).toBe(true);
    expect(isSourceReply({ value: {}, paths: [''], clipped: false })).toBe(true);
    for (const wrong of [
      null,
      [],
      { value: {}, paths: [] },
      { paths: [], clipped: false },
      { value: {}, paths: ['a..b'], clipped: false },
      { value: {}, paths: [1], clipped: false },
      { value: {}, paths: Array(MAX_REPLY_PATHS + 1).fill('a'), clipped: false },
      { value: 'x'.repeat(MAX_REPLY_BYTES * 4), paths: [], clipped: true }
    ])
      expect(isSourceReply(wrong)).toBe(false);
  });
});
