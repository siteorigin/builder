/** Keep the Qwen vocabulary off Electron's main thread. No request text is cached. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Qwen35Tokenizer, QWEN35_TOKENIZER_SHA256 } from '../editor-models/qwen35-tokenizer';
import type { ThreadTask } from '../thread-protocol';

let tokenizer: Qwen35Tokenizer | undefined;
export type TokenTask = { file: string } & ({ encode: string } | { decode: number[] });
const editorTokens: ThreadTask<TokenTask, string | number[]> = async (input) => {
  if (!tokenizer) {
    const json = await readFile(input.file);
    if (createHash('sha256').update(json).digest('hex') !== QWEN35_TOKENIZER_SHA256) throw new Error('Tokenizer verification failed.');
    tokenizer = Qwen35Tokenizer.fromJSON(json.toString('utf8'));
  }
  return { value: 'encode' in input ? tokenizer.encode(input.encode) : tokenizer.decode(input.decode) };
};
export default editorTokens;
