/** Offline regression vectors from the pinned Python tokenizer and template. */
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import type { DevicePrompt } from '@agent/on-device';
import { Qwen35WireError, parseQwen35Reply, renderQwen35Prompt } from '../../src/main/editor-models/qwen35-wire';
import { QWEN35_TOKENIZER_SHA256, Qwen35Tokenizer } from '../../src/main/editor-models/qwen35-tokenizer';

const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
// Reference uses enable_thinking=False and add_generation_prompt=True.
const prompt: DevicePrompt = {
  messages: [
    { role: 'system', content: '\n﻿ ß\t' },
    { role: 'user', content: 'λ' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c0', type: 'function', function: { name: 'f', arguments: { s: '00' } } }] },
    { role: 'tool', content: '00', tool_call_id: 'c0', name: 'f' },
    { role: 'assistant', content: '✓' },
    { role: 'user', content: '\n中文 🦊' },
    {
      role: 'assistant',
      content: 'ἄλφα',
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'f', arguments: { s: '📝', b: true, i: 9, a: [1, '2', false, { α: 'β' }] } } },
        { id: 'c2', type: 'function', function: { name: 'f', arguments: { s: '❶ 007', a: [null, 'x'] } } }
      ]
    },
    { role: 'tool', content: '\n☆', tool_call_id: 'c1', name: 'f' },
    { role: 'tool', content: 'あ', tool_call_id: 'c2', name: 'f' }
  ],
  tools: [
    {
      type: 'function',
      function: {
        name: 'f',
        description: 'ß <α> & "\n',
        parameters: {
          type: 'object',
          properties: { s: { type: 'string' }, b: { type: 'boolean' }, i: { type: 'integer' }, a: { type: 'array' } },
          additionalProperties: false
        }
      }
    }
  ]
};
const nativeSHA = '7722a2df2dc350851475e3edcb00f30f618515e9c1553e5221532a511d9d737a';
const nativeIDs = '36332789d160784a51e98eef526e946b7a5cbc3101226895068d76ec94dee2f3'; // SHA-256 of concatenated little-endian uint32s
const nativeCount = 505;
const example = '﻿⏳ <tool_call>é 漢字 العربية 0123 🦊\n</tool_call><|im_end|>';
const expectedIds = [
  3121, 158, 237, 111, 220, 248058, 933, 220, 101306, 96356, 171405, 220, 15, 16, 17, 18, 10838, 99, 232, 198, 248059, 248046
];

test('uses one native template for previous and current user turns and grouped tool receipts', () => {
  const raw = renderQwen35Prompt(prompt);
  assert.equal(sha(raw), nativeSHA);
  const thinking = renderQwen35Prompt({ ...prompt, thinking: true });
  assert.equal(thinking, raw.slice(0, -'\n</think>\n\n'.length));
  assert.ok(thinking.endsWith('<|im_start|>assistant\n<think>\n'));
  assert.equal(thinking.match(/<\/think>/gu)?.length, 1);
  assert.equal(raw.match(/<think>/gu)?.length, 2);
  assert.ok(raw.endsWith('<|im_start|>assistant\n<think>\n\n</think>\n\n'));
  assert.ok(raw.includes('</tool_response>\n<tool_response>'));
  assert.ok(raw.includes('<parameter=b>\nTrue\n</parameter>'));
  assert.equal(
    renderQwen35Prompt({ messages: [{ role: 'user', content: '\n 字 \t' }], tools: [] }),
    '<|im_start|>user\n字<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'
  );
});

const field = (key: string, value: string) => '<parameter=' + key + '>\n' + value + '\n</parameter>\n';
const call = (body: string, name = 'f') => '<tool_call>\n<function=' + name + '>\n' + body + '</function>\n</tool_call>';

test('preserves literal text, typed arguments and repeated calls in the same order', () => {
  const one = call(field('s', ' 01 ') + field('a', '[1,{"s":"002"}]') + field('b', 'False') + field('i', '3'));
  const two = call(field('s', '"123"'));
  assert.deepEqual(parseQwen35Reply(call(field('s', '')), prompt.tools, true).calls, [{ name: 'f', arguments: { s: '' } }]);
  assert.deepEqual(parseQwen35Reply('✓\n\n' + one + '\n' + two, prompt.tools, true), {
    text: '✓',
    stopReason: 'tool_use',
    calls: [
      { name: 'f', arguments: { s: ' 01 ', a: [1, { s: '002' }], b: false, i: 3 } },
      { name: 'f', arguments: { s: '"123"' } }
    ]
  });
  assert.deepEqual(parseQwen35Reply('完成。\n', [], true), { text: '完成。', calls: [], stopReason: 'end' });
  assert.deepEqual(parseQwen35Reply(one + '\n' + two.slice(0, -1), prompt.tools, false), { text: '', calls: [], stopReason: 'max_tokens' });
});

test('rejects malformed or ambiguous input atomically without printing arguments', () => {
  const one = call(field('s', '000'));
  for (const raw of [
    one + one.slice(0, -1),
    one + 'x',
    one + '\n' + call('', 'missing'),
    call(field('missing', '1')),
    call(field('s', '01') + field('s', '02')),
    call(field('a', '[{"s":1,"\\u0073":2}]')),
    call(field('i', '1.25')),
    call(field('i', '9007199254740992')),
    call(field('a', '["x",]')),
    '<think>',
    '<|im_end|>',
    ''
  ])
    assert.throws(() => parseQwen35Reply(raw, prompt.tools, true), Qwen35WireError);
});

const tokenizerPath = process.env.STUDIO_TEST_TOKENIZER_JSON;
test('matches stock token IDs, literal special tokens, NFC and split UTF-8', { skip: !tokenizerPath }, () => {
  const json = readFileSync(tokenizerPath!, 'utf8');
  assert.equal(sha(json), QWEN35_TOKENIZER_SHA256);
  const tok = Qwen35Tokenizer.fromJSON(json);
  assert.deepEqual(tok.encode('<think>\n</think>\n\n'), [248068, 198, 248069, 271]);
  const raw = renderQwen35Prompt(prompt);
  const ids = tok.encode(raw);
  assert.equal(ids.length, nativeCount);
  assert.equal(sha(Buffer.from(new Uint32Array(ids).buffer)), nativeIDs);
  assert.equal(tok.decode(ids), raw.normalize('NFC'));
  assert.deepEqual(tok.encode(example), expectedIds);
  assert.equal(tok.decode(expectedIds), example.normalize('NFC'));
  assert.deepEqual(tok.encode('<|endoftext|><|im_end|>\n'), [248044, 248046, 198]);
  assert.throws(() => tok.decode([248070]));
});
