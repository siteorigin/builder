/**
 * A local model listed by the path of its file (llama.cpp given a GGUF file) is shown by its file name in Settings, the
 * composer and under turns, while requests keep its full ID (issue #3178).
 */
import { describe, expect, it } from 'vitest';
import type { ProviderStatus } from '@shared/api';
import { localModelName, localModelNames } from '@shared/local';
import { fullModelId, readTurnModel, turnModelText } from '@shared/turn-model';
import { modelInfo } from '@agent/models';
import { nextRecipient, recipientText } from '../../src/renderer/src/lib/chatRecipient';
import { modelPickerRows } from '../../src/renderer/src/lib/modelPicker';

const GGUF = '/Users/me/.cache/huggingface/hub/models--Qwen--Qwen2.5-7B-Instruct-GGUF/snapshots/0123abcd/Qwen2.5-7B-Instruct-Q4_K_M.gguf';
const NAME = 'Qwen2.5-7B-Instruct-Q4_K_M.gguf';

describe('localModelName', () => {
  it('names a model listed by its file path by the file', () => {
    expect(localModelName(GGUF)).toBe(NAME);
    expect(localModelName('C:\\Models\\llama\\Llama-3.2-3B.Q8_0.gguf')).toBe('Llama-3.2-3B.Q8_0.gguf');
    expect(localModelName('C:/Models/phi-4.gguf')).toBe('phi-4.gguf');
    expect(localModelName('\\\\nas\\models\\mistral.gguf')).toBe('mistral.gguf');
    expect(localModelName('~/models/gemma.gguf')).toBe('gemma.gguf');
    expect(localModelName('./models/gemma.gguf')).toBe('gemma.gguf');
    expect(localModelName('/models/snapshot/')).toBe('snapshot');
  });

  it('leaves any other ID as it is', () => {
    for (const id of ['qwen2.5:7b', 'Qwen/Qwen2.5-7B-Instruct', 'mlx-community/Llama-3.2-3B-Instruct-4bit', 'studio-a', 'model.gguf']) expect(localModelName(id)).toBe(id);
    // A path with no file name to show keeps its whole ID.
    for (const id of ['/', 'C:\\', '~/', './']) expect(localModelName(id)).toBe(id);
  });

  it('keeps the full ID of models whose file names would read the same', () => {
    const names = localModelNames(['/a/model.gguf', '/b/model.gguf', '/c/other.gguf', 'plain']);
    expect([...names.values()]).toEqual(['/a/model.gguf', '/b/model.gguf', 'other.gguf', 'plain']);
  });
});

describe('a model listed by its file path', () => {
  const local: ProviderStatus = { id: 'local', label: 'Local model', configured: true, source: 'stored', storage: 'local-file', models: [] };

  it('is offered by its file name in the composer’s model menu, and chosen by its full ID', () => {
    const rows = modelPickerRows([local], { provider: 'local', models: { local: GGUF } }, { state: 'listed', ok: true, models: [GGUF, 'qwen2.5:7b'] });
    const models = rows.filter((r) => r.kind === 'model');
    expect(models.map((r) => r.label)).toEqual(['Automatic', NAME, 'qwen2.5:7b']);
    expect(models[0]).toMatchObject({ description: `The server’s first model, now ${NAME}` });
    expect(models[1]).toMatchObject({ id: GGUF, checked: true, patch: { ai: { provider: 'local', models: { local: GGUF } } } });
  });

  it('keeps its full ID in the menu when another listed model has the same file name', () => {
    const rows = modelPickerRows([local], { provider: 'local', models: { local: '' } }, { state: 'listed', ok: true, models: ['/a/model.gguf', '/b/model.gguf'] });
    expect(rows.filter((r) => r.kind === 'model').map((r) => r.label)).toEqual(['Automatic', '/a/model.gguf', '/b/model.gguf']);
  });

  it('is named by its file name in the composer, which sends its full ID', () => {
    const chosen = nextRecipient(local, { local: GGUF });
    expect(chosen).toMatchObject({ provider: 'local', id: GGUF, label: NAME });
    expect(recipientText(chosen!)).toBe(`Local model · ${NAME}`);
    expect(fullModelId(chosen!)).toBe(GGUF);
    // The server's own first model, when none is chosen.
    expect(nextRecipient(local, { local: '' }, GGUF)).toMatchObject({ id: GGUF, label: NAME });
  });

  it('is named by its file name under the turn it handled, which keeps its full ID', () => {
    const info = modelInfo('local', GGUF);
    expect(info).toMatchObject({ id: GGUF, label: NAME });
    const turn = readTurnModel({ provider: 'local', id: GGUF, label: info.label });
    expect(turn).toMatchObject({ id: GGUF, label: NAME });
    expect(turnModelText(turn!)).toBe(`Local model · ${NAME}`);
    expect(fullModelId(turn!)).toBe(GGUF);
    // A turn saved without a label reads the same.
    expect(readTurnModel({ provider: 'local', id: GGUF })).toMatchObject({ label: NAME });
  });

  it('gives no tooltip for a model already shown by its full ID', () => {
    expect(fullModelId({ provider: 'local', id: 'qwen2.5:7b', label: 'qwen2.5:7b' })).toBeUndefined();
    expect(fullModelId({ provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' })).toBeUndefined();
    expect(fullModelId({ provider: 'local', id: null, label: "server's model" })).toBeUndefined();
  });
});
