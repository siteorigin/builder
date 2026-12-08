/**
 * The switch that writes alt text for new images automatically (#4269): off by default, on for the model it names, and
 * saying where small copies go (nothing leaving the computer for a local model) or why nothing is written.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DescriberChoice } from '@shared/api';
import { autoAltRoute, choiceIsRoute, routeOf } from '@shared/auto-alt';
import { autoAltNote } from '../../src/renderer/src/lib/ai-privacy';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => env.userData, getVersion: () => '1.0.0' } }));
env.userData = mkdtempSync(join(tmpdir(), 'so-auto-alt-settings-'));
afterAll(() => rmSync(env.userData, { recursive: true, force: true }));

const { loadSettings, settingsPatch, updateSettings, savedAutoAlt } = await import('../../src/main/settings');

const HOSTED: DescriberChoice = {
  ok: true,
  provider: 'openai',
  model: 'gpt-6-luna',
  label: 'GPT-6 Luna',
  providerName: 'OpenAI',
  leaves: true
};
const LOCAL: DescriberChoice = {
  ok: true,
  provider: 'local',
  model: 'qwen-vl',
  server: '127.0.0.1:1234',
  label: 'qwen-vl',
  providerName: 'Local model',
  leaves: false
};

describe('the switch that writes alt text for new images (#4269)', () => {
  it('is off by default, and saved on for the model it names', async () => {
    expect((await loadSettings()).settings.ai.autoAltText).toBeNull();
    expect(savedAutoAlt()).toBeNull();
    const on = await updateSettings(settingsPatch({ ai: { autoAltText: routeOf(LOCAL) } }));
    expect(on.ai.autoAltText).toEqual({ provider: 'local', model: 'qwen-vl', server: '127.0.0.1:1234' });
    expect(savedAutoAlt()).toEqual(on.ai.autoAltText);
    // A model Builder doesn't know is left out, keeping what was saved; null turns it off.
    expect(settingsPatch({ ai: { autoAltText: { provider: 'elsewhere', model: 'x' } } })).toEqual({ ai: {} });
    expect(settingsPatch({ ai: { autoAltText: true } })).toEqual({ ai: {} });
    expect((await updateSettings(settingsPatch({ ai: { autoAltText: null } }))).ai.autoAltText).toBeNull();
  });

  it('reads a route only as one Builder knows, and matches a choice only on the same model and server', () => {
    expect(autoAltRoute({ provider: 'anthropic', model: 'claude-haiku-5-5' })).toEqual({
      provider: 'anthropic',
      model: 'claude-haiku-5-5'
    });
    expect(autoAltRoute({ provider: 'openai', model: '' })).toBeNull();
    expect(autoAltRoute('openai')).toBeNull();
    expect(choiceIsRoute(LOCAL, routeOf(LOCAL))).toBe(true);
    expect(choiceIsRoute(LOCAL, { ...routeOf(LOCAL), server: '10.0.0.2:1234' })).toBe(false);
    expect(choiceIsRoute(HOSTED, routeOf(LOCAL))).toBe(false);
    // The same model named at another provider is another destination.
    expect(choiceIsRoute(HOSTED, { ...routeOf(HOSTED), provider: 'anthropic' })).toBe(false);
    expect(choiceIsRoute(HOSTED, { ...routeOf(HOSTED), model: 'gpt-6-sol' })).toBe(false);
  });

  it('names the model and provider copies go to, says nothing leaves for a local model, and why it is off or paused', () => {
    expect(autoAltNote(HOSTED, null)).toContain('A small copy of each goes to GPT-6 Luna at OpenAI, which is not this computer.');
    expect(autoAltNote(LOCAL, routeOf(LOCAL))).toMatch(/goes to qwen-vl, on this computer\. Nothing leaves this computer\.$/);
    const none: DescriberChoice = { ok: false, unavailable: 'no-key', message: 'Add an OpenAI API key in Settings.' };
    expect(autoAltNote(none, null)).toBe('Add an OpenAI API key in Settings.');
    expect(autoAltNote(none, routeOf(HOSTED))).toBe('Paused: Add an OpenAI API key in Settings.');
    expect(autoAltNote(HOSTED, routeOf(LOCAL))).toBe(
      'Paused, because new images would now go to GPT-6 Luna at OpenAI, which is not this computer. Turn this off and on again to send them there.'
    );
    expect(autoAltNote(null, routeOf(LOCAL))).toBe('Checking which model would describe new images.');
  });
});
