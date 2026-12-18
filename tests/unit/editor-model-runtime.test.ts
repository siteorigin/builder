import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceAdapter, type DeviceInput } from '@agent/on-device';
import { addUsage } from '@agent/orchestrator-shared';
import { InvalidStudentCall } from '@agent/student-wire';
import { studentModel } from '@shared/ai-students';
import { DeviceModels } from '../../src/main/on-device';
import { editorPlan } from '../../src/main/editor-models/catalogue';
import { parseFrame, type NativeSession } from '../../src/main/editor-models/native';
import { EditorRuntime } from '../../src/main/editor-models/runtime';
import type { ThreadPool, ThreadRun } from '../../src/main/thread-pool';
import type { TokenTask } from '../../src/main/thread-tasks/editor-tokens';

async function collect<T>(events: AsyncIterable<T>) {
  const all: T[] = [];
  for await (const event of events) all.push(event);
  return all;
}

const plan = editorPlan('win32-x64', 'local-2b');
const input = (): DeviceInput => ({ messages: [{ role: 'user', content: 'Hi' }], tools: [], maxOutputTokens: 3000 });
const signal = () => new AbortController().signal;
function mockNative(backend: NativeSession['backend']) {
  return {
    backend,
    ended: false,
    close: vi.fn(async () => {}),
    generate: vi.fn<NativeSession['generate']>(async () => ({ tokens: [34, 35], stop: 'eos' }))
  };
}
function setup(idle = 50) {
  const gpu = mockNative('vulkan');
  const cpu = mockNative('cpu');
  const open = vi.fn(async (_dir: string, _plan: unknown, onlyCpu: boolean) => (onlyCpu ? cpu : gpu));
  const files = { path: () => '.tmp/offline', verify: vi.fn(async () => '.tmp/offline') };
  const backend = vi.fn();
  const decode = vi.fn<(_ids: number[]) => string>(() => 'OK');
  const encode = vi.fn((s: string) => (s === '<|im_end|>' ? [248046] : [1, 2, 3]));
  const run = vi.fn(async (task: string, job: ThreadRun<TokenTask>) => {
    expect(task).toBe('editor-tokens');
    const { value } = await job.prepare(signal());
    return 'encode' in value ? encode(value.encode) : decode(value.decode);
  });
  const pool = { run, trim: vi.fn(), stop: vi.fn() };
  const unavailable = vi.fn();
  const runtime = new EditorRuntime(plan, files, pool as unknown as ThreadPool, backend, unavailable, open, () => idle);
  return { runtime, unavailable, files, gpu, cpu, open, pool, backend, decode, encode };
}

describe('the token pipe to a verified native model', () => {
  afterEach(() => vi.useRealTimers());
  it('counts private generation as part of the output once, including a mix of answered and interrupted turns', () => {
    const usage = addUsage({ inputTokens: 0, outputTokens: 0, turns: [] }, { inputTokens: 300, outputTokens: 30, reasoningTokens: 14 });
    const next = addUsage(addUsage(usage, null), { inputTokens: 6, outputTokens: 7 });
    expect(addUsage(next, { inputTokens: 6, outputTokens: 8, reasoningTokens: 5 })).toEqual({
      inputTokens: 312,
      outputTokens: 45,
      reasoningTokens: 19,
      turns: [
        { inputTokens: 300, outputTokens: 30, reasoningTokens: 14 },
        null,
        { inputTokens: 6, outputTokens: 7 },
        { inputTokens: 6, outputTokens: 8, reasoningTokens: 5 }
      ]
    });
  });
  it('only enables thinking on an explicit editor turn and hides the scratch tokens from the decoder', async () => {
    const { runtime, gpu, encode, decode } = setup();
    const device = new DeviceModels();
    const detach = device.attach(runtime);
    const fixed = studentModel(runtime.target);
    const chat = device.forChat(runtime.target, fixed, true);
    if ('error' in chat) throw new Error(chat.error);
    const normal = device.open()!;
    try {
      await runtime.load(signal());
      expect(chat.adapter.capabilities().maxOutputTokens).toBe(1536);
      expect(normal.adapter.capabilities().maxOutputTokens).toBe(1024);
      gpu.generate.mockResolvedValueOnce({ tokens: [248058, 34, 248059, 248069, 271, 35], stop: 'eos' });
      const request = {
        model: fixed,
        system: '',
        items: [{ kind: 'user' as const, text: 'Look here.' }],
        tools: [],
        maxOutputTokens: 5000
      };
      const events = await collect(chat.adapter.streamTurn(request, signal()));
      expect(encode.mock.calls.at(-1)![0]).toMatch(/<think>\n$/u);
      expect(decode).toHaveBeenCalledExactlyOnceWith([271, 35]);
      expect(events).toEqual([
        { type: 'text', delta: 'OK' },
        { type: 'done', text: 'OK', toolCalls: [], stopReason: 'end', usage: { inputTokens: 3, outputTokens: 7, reasoningTokens: 3 } }
      ]);
      await collect(normal.adapter.streamTurn(request, signal()));
      expect(encode.mock.calls.at(-1)![0]).toMatch(/<think>\n\n<\/think>\n\n$/u);
      expect(gpu.generate.mock.calls.map(([, n]) => n)).toEqual([512, 1024]);
      detach();
      expect(await collect(chat.adapter.streamTurn(request, signal()))).toMatchObject([{ type: 'error', code: 'unreachable' }]);
      expect(device.forChat(runtime.target, fixed, true)).toHaveProperty('error');
    } finally {
      detach();
      await runtime.close();
    }
  });
  it('never silently runs a local thinking request on a loader that lacks that mode', () => {
    const device = new DeviceModels();
    const target = 'local-0.8b';
    const detach = device.attach({
      target,
      windowTokens: 24576,
      generate: async function* () {
        yield { type: 'text', delta: 'unused' };
      }
    });
    try {
      expect(device.forChat(target, studentModel(target), true)).toHaveProperty('error');
      expect(device.forChat(target, studentModel(target))).toHaveProperty('adapter');
    } finally {
      detach();
    }
  });
  it('closes long thinking within the device window and reserves space for one complete answer', async () => {
    const { runtime, gpu, decode, encode } = setup();
    const thought = Array(512).fill(34);
    const args = { ...input(), thinking: true as const };
    try {
      gpu.generate.mockResolvedValueOnce({ tokens: thought, stop: 'limit' });
      decode.mockReturnValueOnce('\n\nOK');
      const result = await collect(runtime.generate(args, signal()));
      expect(gpu.generate.mock.calls[1].slice(0, 2)).toEqual([[1, 2, 3, ...thought, 198, 248069, 271], 1024]);
      expect(decode).toHaveBeenCalledExactlyOnceWith([34, 35]);
      expect(result.at(-1)).toMatchObject({
        type: 'done',
        stopReason: 'end',
        text: 'OK',
        usage: { inputTokens: 3, outputTokens: 515, reasoningTokens: 512 }
      });
      encode.mockReturnValueOnce(Array(23552).fill(3));
      gpu.generate.mockImplementationOnce(async (_, n) => ({ tokens: Array(n).fill(34), stop: 'limit' }));
      await collect(runtime.generate(args, signal()));
      const [ids, limit] = gpu.generate.mock.calls[3];
      expect(ids.length + limit).toBe(24576);
    } finally {
      await runtime.close();
    }
  });
  it('discards an unterminated thought after a tool and tries the same history once in direct mode', async () => {
    const { runtime, gpu, decode, encode } = setup();
    const args: DeviceInput = { ...input(), thinking: true, maxOutputTokens: 1028 };
    args.messages.push({ role: 'assistant', content: 'Looking.' }, { role: 'tool', tool_call_id: 'step', content: 'Done' });
    try {
      gpu.generate.mockResolvedValueOnce({ tokens: [248058, 43, 248059], stop: 'eos' });
      encode.mockReturnValueOnce([1, 2, 3]).mockReturnValueOnce([1, 2, 4, 5, 6]);
      const answer = await collect(runtime.generate(args, signal()));
      expect(decode).toHaveBeenCalledExactlyOnceWith([34, 35]);
      expect(answer.at(-1)).toMatchObject({
        type: 'done',
        stopReason: 'end',
        text: 'OK',
        toolCalls: [],
        usage: { inputTokens: 3, outputTokens: 7, reasoningTokens: 3 }
      });
      expect(encode.mock.calls[1][0]).toBe(encode.mock.calls[0][0] + '\n</think>\n\n');
      expect(gpu.generate.mock.calls).toHaveLength(2);
      expect(gpu.generate.mock.calls[0][1]).toBe(4);
      expect(gpu.generate.mock.calls[1].slice(0, 2)).toEqual([[1, 2, 4, 5, 6], 1024]);
      // No third attempt, and no control tags from the retry are shown.
      gpu.generate.mockResolvedValueOnce({ tokens: [41], stop: 'eos' }).mockResolvedValueOnce({ tokens: [248069, 12], stop: 'eos' });
      await expect(collect(runtime.generate(args, signal()))).rejects.toBeInstanceOf(InvalidStudentCall);
      expect(gpu.generate).toHaveBeenCalledTimes(4);
      expect(decode).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.close();
    }
  });
  it.each([
    [1024, 1, 1023],
    [1100, 76, 1024]
  ])('reserves the visible reply within a caller limit of %i even after prompt reduction', async (cap, prefix, visible) => {
    const { runtime, gpu, encode, decode } = setup();
    try {
      encode.mockReturnValueOnce(Array(22000).fill(3));
      gpu.generate
        .mockImplementationOnce(async (_, n) => ({ tokens: Array(n).fill(34), stop: 'limit' }))
        .mockImplementationOnce(async (_, n) =>
          n <= 600 ? { tokens: Array(n).fill(35), stop: 'limit' } : { tokens: Array(600).fill(35), stop: 'eos' }
        );
      const events = await collect(runtime.generate({ ...input(), maxOutputTokens: cap, thinking: true }, signal()));
      expect(gpu.generate.mock.calls.map(([, n]) => n)).toEqual([prefix, visible]);
      expect(gpu.generate.mock.calls[1][0].slice(-3)).toEqual([198, 248069, 271]);
      expect(decode).toHaveBeenCalledExactlyOnceWith(Array(600).fill(35));
      expect(events.at(-1)).toMatchObject({
        type: 'done',
        text: 'OK',
        usage: { inputTokens: 22000, outputTokens: prefix + 601, reasoningTokens: prefix }
      });
    } finally {
      await runtime.close();
    }
  });
  it('shortens private generation first when the context is almost full', async () => {
    const { runtime, gpu, encode } = setup();
    try {
      encode.mockReturnValueOnce(Array(23400).fill(3));
      gpu.generate.mockImplementationOnce(async (_, n) => ({ tokens: Array(n).fill(34), stop: 'limit' }));
      await collect(runtime.generate({ ...input(), thinking: true }, signal()));
      expect(gpu.generate.mock.calls.map(([, n]) => n)).toEqual([149, 1024]);
      const [ids, limit] = gpu.generate.mock.calls[1];
      expect(ids.length + limit).toBe(24576);
    } finally {
      await runtime.close();
    }
  });
  it('joins a split reply once, without accepting a partial call, a second thought or an unclosed answer', async () => {
    const { runtime, gpu, decode } = setup();
    const args = { ...input(), thinking: true as const };
    try {
      const scratch = Array(508).fill(4);
      gpu.generate.mockResolvedValueOnce({ tokens: [...scratch, 248069, 271, 34, 34], stop: 'limit' });
      gpu.generate.mockResolvedValueOnce({ tokens: [35], stop: 'eos' });
      expect((await collect(runtime.generate(args, signal()))).at(-1)).toMatchObject({ type: 'done', text: 'OK' });
      expect(decode).toHaveBeenCalledExactlyOnceWith([271, 34, 34, 35]);
      expect(gpu.generate.mock.calls[1][1]).toBe(1021);
      for (const tokens of [
        [1, 2, 3],
        [248068, 8, 248069, 34],
        [4, 248069, 34, 248069],
        [4, 248069, 34, 248068]
      ]) {
        gpu.generate.mockResolvedValueOnce({ tokens, stop: 'eos' });
        await expect(collect(runtime.generate(args, signal()))).rejects.toBeInstanceOf(InvalidStudentCall);
      }
      gpu.generate.mockResolvedValueOnce({ tokens: [...scratch, 248069, 271, 248058, 36], stop: 'limit' });
      gpu.generate.mockResolvedValueOnce({ tokens: [1, 248059], stop: 'limit' });
      expect(await collect(runtime.generate(args, signal()))).toMatchObject([
        { type: 'done', text: '', toolCalls: [], stopReason: 'max_tokens' }
      ]);
      expect(decode).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.close();
    }
  });
  it('observes cancellation between thinking and answering, including fallback from Vulkan', async () => {
    const { runtime, gpu, cpu, decode } = setup();
    const stop = new AbortController();
    try {
      gpu.generate.mockImplementationOnce(async () => {
        stop.abort();
        return { tokens: Array(512).fill(1), stop: 'limit' };
      });
      await expect(collect(runtime.generate({ ...input(), thinking: true }, stop.signal))).rejects.toThrow();
      expect(gpu.generate).toHaveBeenCalledOnce();
      expect(cpu.generate).not.toHaveBeenCalled();
      expect(decode).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
  });
  it('accepts bounded replies with the matching request ID and a known stop reason', () => {
    const base = { id: 12, tokens: [0, 10, 248069], stop: 'eos' };
    const frame = (change: unknown) => parseFrame(JSON.stringify(change), 12, 3);
    expect(frame(base)).toEqual({ tokens: base.tokens, stop: 'eos' });
    for (const bad of [
      { ...base, id: 11 },
      { ...base, stop: 'halt' },
      { ...base, stop: ['eos'] },
      null,
      [],
      1,
      false,
      ...[[1, 2, 3, 4], [248044], [248046], [248070], [-1], [0.1], ['4'], [null]].map((tokens) => ({ ...base, tokens }))
    ]) {
      expect(() => frame(bad)).toThrow(/engine stopped/);
    }
    expect(() => parseFrame('{"id":12', 12, 3)).toThrow(/engine stopped/);
  });

  it('uses a single templated prompt for the count and the turn, accounting for EOS and the actual generation limit', async () => {
    const { runtime, files, encode, gpu, open, pool } = setup();
    try {
      await runtime.load(signal());
      const adapter = deviceAdapter(runtime, signal());
      expect(adapter.capabilities()).toMatchObject({ contextWindowTokens: 24576, maxOutputTokens: 1024, vision: false });
      const events = await collect(
        adapter.streamTurn(
          { model: studentModel(runtime.target), system: '', items: [{ kind: 'user', text: 'Hi' }], tools: [], maxOutputTokens: 5000 },
          signal()
        )
      );
      expect(events).toEqual([
        { type: 'text', delta: 'OK' },
        { type: 'done', text: 'OK', toolCalls: [], stopReason: 'end', usage: { inputTokens: 3, outputTokens: 3 } }
      ]);
      expect(encode).toHaveBeenCalledTimes(2);
      expect(encode.mock.calls[1][0]).toContain('<|im_start|>user\nHi<|im_end|>');
      expect(gpu.generate).toHaveBeenCalledWith([1, 2, 3], 1024, expect.any(AbortSignal));
      expect(open).toHaveBeenCalledOnce();
      expect(files.verify).toHaveBeenCalledOnce();
    } finally {
      await runtime.close();
    }
    expect(pool.stop).toHaveBeenCalledOnce();
    expect(gpu.close).toHaveBeenCalledOnce();
  });
  it('reserves a full reply after a long section insertion and refuses a prompt that consumes that reserve', async () => {
    const { runtime, encode, gpu } = setup();
    try {
      await runtime.load(signal());
      const adapter = deviceAdapter(runtime, signal());
      const turn = (count: number) => {
        encode.mockReturnValueOnce(Array(count).fill(2));
        return collect(
          adapter.streamTurn(
            {
              model: studentModel(runtime.target),
              system: '',
              items: [{ kind: 'user', text: 'Finish checking the layout.' }],
              tools: [],
              maxOutputTokens: 1024
            },
            signal()
          )
        );
      };
      // Measured after inserting testimonials, checking the component and inspecting two screen sizes.
      expect((await turn(16_150)).at(-1)).toMatchObject({ type: 'done', usage: { inputTokens: 16_150 } });
      expect((await turn(19_456)).at(-1)).toMatchObject({ type: 'done' });
      // Longest approved portfolio prompt, then the exact limit including the reply allowance.
      expect((await turn(20_845)).at(-1)).toMatchObject({ type: 'done', usage: { inputTokens: 20_845 } });
      expect((await turn(23_552)).at(-1)).toMatchObject({ type: 'done' });
      expect((await turn(23_553)).at(-1)).toMatchObject({ type: 'error', code: 'invalid_request' });
      expect(gpu.generate.mock.calls.map(([, limit]) => limit)).toEqual([1024, 1024, 1024, 1024]);
    } finally {
      await runtime.close();
    }
  });
  it('verifies a saved selection without starting a helper or tokenizer, then rechecks on first use', async () => {
    const { runtime, files, open, pool, backend } = setup();
    try {
      await runtime.load(signal(), 'restore');
      expect(files.verify).toHaveBeenCalledOnce();
      expect(pool.run).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      const result = await collect(runtime.generate(input(), signal()));
      expect(result.at(-1)).toMatchObject({ text: 'OK' });
      expect(files.verify).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenCalledOnce();
      await runtime.unload();
      expect(backend).toHaveBeenLastCalledWith(undefined);
      expect(pool.trim).toHaveBeenCalledOnce();
      await collect(runtime.generate(input(), signal()));
      expect(open).toHaveBeenCalledTimes(2);
      expect(backend).toHaveBeenLastCalledWith('vulkan');
    } finally {
      await runtime.close();
    }
  });
  it('waits for the idle helper to exit before the next turn can allocate another model', async () => {
    vi.useFakeTimers();
    const { runtime, open, gpu } = setup();
    let finish!: () => void;
    const closed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    gpu.close.mockImplementationOnce(() => closed);
    try {
      await runtime.load(signal());
      await vi.advanceTimersByTimeAsync(55);
      expect(gpu.close).toHaveBeenCalledOnce();
      const reply = collect(runtime.generate(input(), signal()));
      await vi.advanceTimersByTimeAsync(10);
      expect(open).toHaveBeenCalledOnce();
      expect(gpu.generate).not.toHaveBeenCalled();
      finish();
      await reply;
      expect(open).toHaveBeenCalledTimes(2);
    } finally {
      finish();
      await runtime.close();
    }
  });
  it('requires the installed hashes even for a warm tokenizer and unloads on idle', async () => {
    vi.useFakeTimers();
    const { runtime, files, gpu, open, pool, unavailable } = setup();
    try {
      await runtime.load(signal());
      await vi.advanceTimersByTimeAsync(55);
      expect(pool.trim).toHaveBeenCalledOnce();
      expect(gpu.close).toHaveBeenCalledOnce();
      files.verify.mockRejectedValueOnce(new Error('changed'));
      await expect(collect(runtime.generate(input(), signal()))).rejects.toThrow('changed');
      expect(open).toHaveBeenCalledOnce();
      expect(gpu.generate).not.toHaveBeenCalled();
      expect(unavailable).toHaveBeenCalledWith(expect.objectContaining({ message: 'changed' }));
    } finally {
      await runtime.close();
    }
  });
  it('can fall back to the local CPU at initialization and on a failed first GPU dispatch', async () => {
    for (const failure of ['loading', 'inference']) {
      const { runtime, gpu, cpu, open, backend } = setup();
      if (failure === 'loading') open.mockRejectedValueOnce(new Error('no GPU'));
      else gpu.generate.mockRejectedValueOnce(new Error('device lost'));
      try {
        await runtime.load(signal());
        await collect(runtime.generate(input(), signal()));
        expect(open.mock.calls.map((c) => c[2])).toEqual([false, true]);
        expect(cpu.generate).toHaveBeenCalledOnce();
        expect(backend).toHaveBeenLastCalledWith('cpu');
        expect(gpu.close).toHaveBeenCalledTimes(failure === 'loading' ? 0 : 1);
      } finally {
        await runtime.close();
      }
    }
  });
  it('does not retry an interrupted generation on CPU or send it to another device', async () => {
    const { runtime, gpu, cpu } = setup();
    const stop = new AbortController();
    try {
      gpu.generate.mockImplementationOnce(async () => {
        stop.abort();
        throw new Error('stopped');
      });
      await expect(collect(runtime.generate(input(), stop.signal))).rejects.toThrow('stopped');
      expect(cpu.generate).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
    await expect(collect(runtime.generate(input(), signal()))).rejects.toThrow();
    expect(gpu.generate).toHaveBeenCalledOnce();
  });
  it('makes no change from a partial result, malformed suffix or invented function', async () => {
    const { runtime, decode, gpu } = setup();
    try {
      decode.mockReturnValue('<tool_call>\n<function=unavailable>\n</function>\n</tool_call>');
      await expect(collect(runtime.generate(input(), signal()))).rejects.toBeInstanceOf(InvalidStudentCall);
      for (const stop of ['limit', 'repeat'] as const) {
        gpu.generate.mockResolvedValueOnce({ tokens: [1], stop });
        const events = await collect(runtime.generate(input(), signal()));
        expect(events).toMatchObject([{ type: 'done', text: '', stopReason: 'max_tokens', toolCalls: [] }]);
      }
    } finally {
      await runtime.close();
    }
  });
  it('continues CPU work once for the tool result the preceding turn requested', async () => {
    const { runtime, open, cpu, decode } = setup();
    open.mockResolvedValue(cpu);
    const ask = input();
    const fn = { name: 'read_page', description: 'Read the page.', parameters: { type: 'object', properties: {} } };
    ask.tools.push({ type: 'function', function: fn });
    const call = async () => {
      decode.mockReturnValueOnce('<tool_call>\n<function=read_page>\n</function>\n</tool_call>');
      const events = await collect(runtime.generate(ask, signal()));
      const last = events.at(-1);
      if (last?.type !== 'done' || !last.toolCalls[0]) throw new Error('Expected a call');
      return last.toolCalls[0].id;
    };
    const answer = async (id: string) => {
      const reply: DeviceInput = {
        ...ask,
        messages: [
          ...ask.messages,
          { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: fn.name, arguments: {} } }] },
          { role: 'tool', tool_call_id: id, name: fn.name, content: 'Ready' }
        ]
      };
      await collect(runtime.generate(reply, signal()));
    };
    try {
      const first = await call();
      await answer(first);
      await answer(first);
      const other = await call();
      await answer(first);
      await answer(other);
      const beforeUnload = await call();
      await runtime.unload();
      await answer(beforeUnload);
      expect(cpu.generate.mock.calls.map((row) => row.at(3))).toEqual([
        'start',
        'continue',
        'start',
        'start',
        'start',
        'start',
        'start',
        'start'
      ]);
    } finally {
      await runtime.close();
    }
  });

  it('expires CPU tool state promptly and never keeps a private Thinking prefix', async () => {
    vi.useFakeTimers();
    const { runtime, open, cpu, decode } = setup(180_000);
    open.mockResolvedValue(cpu);
    const ask = input();
    ask.tools.push({ type: 'function', function: { name: 'read_page', description: 'Read the page.', parameters: {} } });
    try {
      decode.mockReturnValueOnce('<tool_call>\n<function=read_page>\n</function>\n</tool_call>');
      await collect(runtime.generate(ask, signal()));
      await vi.advanceTimersByTimeAsync(14_999);
      expect(cpu.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(cpu.close).toHaveBeenCalledOnce();

      cpu.generate.mockResolvedValueOnce({ tokens: [35, 248069, 271, 36], stop: 'eos' });
      await collect(runtime.generate({ ...ask, thinking: true }, signal()));
      expect(cpu.generate.mock.calls.slice(1).every((call) => call[3] === undefined)).toBe(true);
      expect(decode).toHaveBeenLastCalledWith([271, 36]);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(cpu.close).toHaveBeenCalledOnce();
    } finally {
      await runtime.close();
    }
  });

  it('malformed generation limits are rejected before any execution', () => {
    expect(() => deviceAdapter({ target: 'local-2b', windowTokens: 8192, outputTokens: -1, generate: vi.fn() }, signal())).toThrow(/limit/);
  });
});
