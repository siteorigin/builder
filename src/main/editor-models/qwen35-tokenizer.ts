/**
 * CPU-only tokenizer for the pinned Qwen3.5 0.8B, 2B and 4B tokenizer.json.
 * Verify its SHA-256 in the package loader before parsing. Build one instance
 * in the model worker. Never add a BOS, additional wrapper or special suffix.
 */
export const QWEN35_TOKENIZER_SHA256 = '5f9e4d4901a92b997e463c1f46055088b6cca5ca61a6522d1b9f64c4bb81cb42';

const SPLIT =
  /'(?:[sSſ]|[tT]|[rR][eE]|[vV][eE]|[mM]|[lL][lL]|[dD])|[^\r\n\p{L}\p{N}]?[\p{L}\p{M}]+|\p{N}| ?[^\p{White_Space}\p{L}\p{M}\p{N}]+[\r\n]*|\p{White_Space}*[\r\n]+|\p{White_Space}+(?!\P{White_Space})|\p{White_Space}+/gu;
const STRIDE = 262144; // pair and rank keys fit in exact JS integers, not 32-bit bitwise ops
const BASE = 248044;
const TOTAL = BASE + 26;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid Qwen3.5 tokenizer data.');
}

type TokenizerFile = {
  normalizer: { type: string };
  model: { type: string; vocab: Record<string, number>; merges: string[]; ignore_merges: boolean };
  added_tokens: { id: number; content: string; single_word: boolean; normalized: boolean; lstrip: boolean; rstrip: boolean }[];
};

export class Qwen35Tokenizer {
  private readonly symbols = new Array<string>(TOTAL);
  private readonly initial = new Uint32Array(256);
  private readonly bytes = new Int16Array(324).fill(-1);
  private readonly pairs = new Map<number, number>();
  private readonly added = new Map<string, number>();
  private readonly literals: RegExp;

  static fromJSON(json: string): Qwen35Tokenizer {
    return new Qwen35Tokenizer(JSON.parse(json));
  }
  private constructor(file: TokenizerFile) {
    const { vocab, merges } = file.model;
    check(file.normalizer.type === 'NFC' && file.model.type === 'BPE' && !file.model.ignore_merges);
    let count = 0;
    for (const piece in vocab) {
      if (!Object.hasOwn(vocab, piece)) continue;
      const id = vocab[piece];
      check(Number.isInteger(id) && id >= 0 && id < BASE && !this.symbols[id] && piece);
      this.symbols[id] = piece;
      count++;
    }
    check(count === BASE && merges.length === 247587);
    for (let b = 0, spare = 256; b < 256; b++) {
      const cp = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174 ? b : spare++;
      this.bytes[cp] = b;
      const id = vocab[String.fromCharCode(cp)];
      check(Number.isInteger(id));
      this.initial[b] = id;
    }
    for (let rank = 0; rank < merges.length; rank++) {
      const row = merges[rank],
        cut = row.indexOf(' ');
      const left = row.slice(0, cut),
        right = row.slice(cut + 1);
      const a = vocab[left],
        b = vocab[right],
        result = vocab[left + right];
      check(Number.isInteger(a) && Number.isInteger(b) && Number.isInteger(result));
      this.pairs.set(a * STRIDE + b, rank * STRIDE + result);
    }
    check(this.pairs.size === merges.length);
    for (const { id, content, normalized, lstrip, rstrip, single_word } of file.added_tokens) {
      check(id === BASE + this.added.size && !normalized && !lstrip && !rstrip && !single_word);
      check(/^<\/?[|_a-z]+>$/u.test(content));
      this.added.set(content, id);
      this.symbols[id] = content;
    }
    check(this.added.size === TOTAL - BASE && this.symbols[248046] === '<|im_end|>');
    this.literals = new RegExp([...this.added.keys()].map((x) => x.replaceAll('|', '\\|')).join('|'), 'gu');
  }

  encode(text: string): number[] {
    const result: number[] = [];
    // Cache only for this invocation. Do not retain any project text on the shared instance.
    const cache = new Map<string, number[]>();
    const segment = (value: string) => {
      for (const [piece] of value.normalize('NFC').matchAll(SPLIT)) {
        let ids = cache.get(piece);
        if (!ids) {
          ids = this.merge(piece);
          if (piece.length <= 64 && cache.size < 8192) cache.set(piece, ids);
        }
        for (const id of ids) result.push(id);
      }
    };
    let start = 0;
    for (const match of text.matchAll(this.literals)) {
      if (match.index > start) segment(text.slice(start, match.index));
      result.push(this.added.get(match[0])!);
      start = match.index + match[0].length;
    }
    if (start < text.length) segment(text.slice(start));
    return result;
  }

  decode(ids: ArrayLike<number>): string {
    let n = 0;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      check(Number.isInteger(id) && id >= 0 && id < TOTAL);
      n += this.symbols[id].length;
    }
    const buf = new Uint8Array(n);
    let p = 0;
    for (let i = 0; i < ids.length; i++) {
      const symbol = this.symbols[ids[i]];
      for (let j = 0; j < symbol.length; j++) buf[p++] = this.bytes[symbol.charCodeAt(j)];
    }
    // Multi-byte characters can span tokens. Decode only after joining all bytes.
    return decoder.decode(buf);
  }

  private merge(piece: string): number[] {
    const ids = Array.from(encoder.encode(piece), (b) => this.initial[b]);
    if (ids.length > 96) return this.mergeLong(ids);
    while (ids.length > 1) {
      let at = -1,
        best = Infinity;
      for (let j = 1; j < ids.length; j++) {
        const m = this.pairs.get(ids[j - 1] * STRIDE + ids[j]);
        if (m !== undefined && m < best) {
          best = m;
          at = j - 1;
        }
      }
      if (at < 0) break;
      ids.splice(at, 2, best % STRIDE);
    }
    return ids;
  }

  // Unbroken source text, CJK or long whitespace can be large. Use a min-heap
  // and linked neighbours for O(n log n) work, breaking equal ranks leftmost.
  private mergeLong(ids: number[]): number[] {
    const n = ids.length,
      left = new Int32Array(n),
      right = new Int32Array(n);
    const heap: number[] = [];
    const schedule = (i: number) => {
      if (i < 0 || right[i] >= n) return;
      const m = this.pairs.get(ids[i] * STRIDE + ids[right[i]]);
      if (m === undefined) return;
      const value = Math.floor(m / STRIDE) * n + i;
      let pos = heap.length;
      while (pos > 0) {
        const parent = (pos - 1) >>> 1;
        if (heap[parent] <= value) break;
        heap[pos] = heap[parent];
        pos = parent;
      }
      heap[pos] = value;
    };
    for (let i = 0; i < n; i++) {
      left[i] = i - 1;
      right[i] = i + 1;
      schedule(i);
    }
    while (heap.length) {
      const item = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        let pos = 0;
        while (2 * pos + 1 < heap.length) {
          let child = 2 * pos + 1;
          if (child + 1 < heap.length && heap[child + 1] < heap[child]) child++;
          if (heap[child] >= last) break;
          heap[pos] = heap[child];
          pos = child;
        }
        heap[pos] = last;
      }
      const i = item % n,
        j = right[i];
      if (ids[i] < 0 || j >= n) continue;
      const m = this.pairs.get(ids[i] * STRIDE + ids[j]);
      if (m === undefined || Math.floor(m / STRIDE) !== Math.floor(item / n)) continue;
      ids[i] = m % STRIDE;
      ids[j] = -1;
      right[i] = right[j];
      if (right[i] < n) left[right[i]] = i;
      schedule(left[i]);
      schedule(i);
    }
    return ids.filter((id) => id >= 0);
  }
}
