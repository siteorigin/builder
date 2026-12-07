/**
 * A local model listed by the path of its file (llama.cpp given a GGUF file) is shown by its file name in Settings, the
 * composer and under turns, while requests keep its full ID (issue #3178).
 */
import { describe, expect, it } from 'vitest';
import type { ProviderStatus } from '@shared/api';
import { localModelName, localModelNames } from '@shared/local';
import { fullModelId, readTurnModel, turnModelText, turnModelTexts } from '@shared/turn-model';
import { modelInfo } from '@agent/models';
import { listedProblem } from '@agent/local';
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
    expect(localModelName('../models/gemma.gguf')).toBe('gemma.gguf');
    // A POSIX path keeps a backslash in its file name.
    expect(localModelName('/models/odd\\name.gguf')).toBe('odd\\name.gguf');
    expect(localModelName('/models/snapshot/')).toBe('snapshot');
  });

  it('leaves any other ID as it is', () => {
    // `models/x.gguf` may be a relative path or an `org/model` name, so it is not shortened.
    for (const id of [
      'qwen2.5:7b',
      'Qwen/Qwen2.5-7B-Instruct',
      'models/Qwen.gguf',
      'mlx-community/Llama-3.2-3B-Instruct-4bit',
      'studio-a',
      'model.gguf'
    ])
      expect(localModelName(id)).toBe(id);
    // A path with no file name to show keeps its whole ID.
    for (const id of ['/', 'C:\\', '~/', './']) expect(localModelName(id)).toBe(id);
  });

  it('tells files of the same name apart by the folders they are in', () => {
    const names = localModelNames([
      '/m/a/q4/model.gguf',
      '/m/b/q4/model.gguf',
      '/m/a/q8/model.gguf',
      '/c/other.gguf',
      'model.gguf',
      'plain'
    ]);
    expect(Object.fromEntries(names)).toEqual({
      '/m/a/q4/model.gguf': 'model.gguf (a/q4)',
      '/m/b/q4/model.gguf': 'model.gguf (b/q4)',
      '/m/a/q8/model.gguf': 'model.gguf (q8)',
      '/c/other.gguf': 'other.gguf',
      'model.gguf': 'model.gguf',
      plain: 'plain'
    });
    // Every folder is shared at the end of another's path: the whole folder tells them apart.
    expect(Object.fromEntries(localModelNames(['/models/model.gguf', '/mnt/models/model.gguf']))).toEqual({
      '/models/model.gguf': 'model.gguf (/models)',
      '/mnt/models/model.gguf': 'model.gguf (mnt/models)'
    });
    // A made name that reads like another model's shows its ID instead.
    expect(Object.fromEntries(localModelNames(['/a/q4/model.gguf', '/b/q8/model.gguf', 'model.gguf (q4)']))).toEqual({
      '/a/q4/model.gguf': '/a/q4/model.gguf',
      '/b/q8/model.gguf': 'model.gguf (q8)',
      'model.gguf (q4)': 'model.gguf (q4)'
    });
  });
});

describe('a model listed by its file path', () => {
  const local: ProviderStatus = {
    id: 'local',
    label: 'Local model',
    configured: true,
    source: 'stored',
    storage: 'local-file',
    models: []
  };

  it('is offered by its file name in the composer’s model menu, and chosen by its full ID', () => {
    const rows = modelPickerRows(
      [local],
      { provider: 'local', models: { siteorigin: '', openai: '', anthropic: '', local: GGUF } },
      { state: 'listed', ok: true, models: [GGUF, 'qwen2.5:7b'] }
    );
    const models = rows.filter((r) => r.kind === 'model');
    expect(models.map((r) => r.label)).toEqual(['Automatic', NAME, 'qwen2.5:7b']);
    expect(models[0]).toMatchObject({ description: `The server’s first model, now ${NAME}` });
    expect(models[1]).toMatchObject({ id: GGUF, checked: true, patch: { ai: { provider: 'local', models: { local: GGUF } } } });
    // Chosen for the server that listed it, by its full ID.
    const server = 'http://127.0.0.1:8080/v1';
    const listed = modelPickerRows(
      [local],
      { provider: 'local', models: { siteorigin: '', openai: '', anthropic: '', local: '' }, local: { baseURL: server } },
      { state: 'listed', ok: true, models: [GGUF], server }
    );
    expect(listed.find((r) => r.kind === 'model' && r.id === GGUF)).toMatchObject({
      label: NAME,
      patch: { ai: { provider: 'local', local: { modelsByServer: { [server]: GGUF } } } }
    });
  });

  it('keeps its full ID in the menu when another listed model has the same file name', () => {
    const rows = modelPickerRows(
      [local],
      { provider: 'local', models: { siteorigin: '', openai: '', anthropic: '', local: '' } },
      { state: 'listed', ok: true, models: ['/a/model.gguf', '/b/model.gguf'] }
    );
    expect(rows.filter((r) => r.kind === 'model').map((r) => r.label)).toEqual(['Automatic', 'model.gguf (a)', 'model.gguf (b)']);
    // A saved model the server no longer lists is told apart from the listed one too.
    const saved = modelPickerRows(
      [local],
      { provider: 'local', models: { siteorigin: '', openai: '', anthropic: '', local: '/c/model.gguf' } },
      { state: 'listed', ok: true, models: ['/a/model.gguf'] }
    );
    expect(saved.filter((r) => r.kind === 'model').map((r) => r.label)).toEqual(['Automatic', 'model.gguf (a)', 'model.gguf (c)']);
    expect(saved.find((r) => r.kind === 'model' && r.label === 'model.gguf (c)')).toMatchObject({
      id: '/c/model.gguf',
      patch: { ai: { provider: 'local', models: { local: '/c/model.gguf' } } }
    });
  });

  it('is named by its file name in the composer, which sends its full ID', () => {
    const chosen = nextRecipient(local, { local: GGUF });
    expect(chosen).toMatchObject({ provider: 'local', id: GGUF, label: NAME });
    expect(recipientText(chosen!)).toBe(`${NAME} (Local model)`);
    expect(fullModelId(chosen!)).toBe(GGUF);
    // The server's own first model, when none is chosen.
    expect(nextRecipient(local, { local: '' }, GGUF)).toMatchObject({ id: GGUF, label: NAME });
  });

  it('is named by its file name under the turn it handled, which keeps its full ID', () => {
    const info = modelInfo('local', GGUF);
    expect(info).toMatchObject({ id: GGUF, label: NAME });
    const turn = readTurnModel({ provider: 'local', id: GGUF, label: info.label });
    expect(turn).toMatchObject({ id: GGUF, label: NAME });
    expect(turnModelText(turn!)).toBe(`${NAME} (Local model)`);
    expect(fullModelId(turn!)).toBe(GGUF);
    // A turn saved without a label reads the same.
    expect(readTurnModel({ provider: 'local', id: GGUF })).toMatchObject({ label: NAME });
  });

  it('says two models on one server apart when their file names read the same', () => {
    const a = { provider: 'local' as const, id: '/m/a/model.gguf', label: 'model.gguf', localServer: 'http://127.0.0.1:8080/v1' };
    const b = { ...a, id: '/m/b/model.gguf' };
    expect(turnModelTexts([a, b])).toEqual(['model.gguf (a) (Local model)', 'model.gguf (b) (Local model)']);
    expect(turnModelTexts([a, a])).toEqual(['model.gguf (Local model)', 'model.gguf (Local model)']);
    // Or on two servers of one host, which name only the host.
    const ra = { ...a, localServer: 'https://inference.example/a/v1' };
    const rb = { ...b, localServer: 'https://inference.example/b/v1' };
    expect(turnModelTexts([ra, rb])).toEqual([
      'model.gguf (a) (Remote server at inference.example)',
      'model.gguf (b) (Remote server at inference.example)'
    ]);
    // Other providers' labels are never changed.
    expect(
      turnModelTexts([
        { provider: 'openai', id: 'x', label: 'Same' },
        { provider: 'anthropic', id: 'y', label: 'Same' }
      ])
    ).toEqual(['Same (OpenAI)', 'Same (Anthropic)']);
  });

  it('is named by its file name in the connection check', () => {
    expect(listedProblem({ ok: true, models: ['/other.gguf'] }, GGUF)).toBe(
      `Connected, but the server does not list ${NAME}. Choose one of its models.`
    );
    // Beside a listed file of the same name, it says its folder.
    expect(listedProblem({ ok: true, models: ['/new/model.gguf'] }, '/old/model.gguf')).toBe(
      'Connected, but the server does not list model.gguf (old). Choose one of its models.'
    );
  });

  it('gives no tooltip for a model already shown by its full ID', () => {
    expect(fullModelId({ provider: 'local', id: 'qwen2.5:7b', label: 'qwen2.5:7b' })).toBeUndefined();
    expect(fullModelId({ provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' })).toBeUndefined();
    expect(fullModelId({ provider: 'local', id: null, label: "server's model" })).toBeUndefined();
  });
});
