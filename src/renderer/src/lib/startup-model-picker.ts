import type { AppSettings, ProviderId, ProviderStatus } from '@shared/api';
import type { BundledModelStatus } from '@shared/personalize';
import { localModelFor, localModelName, localServerKey } from '@shared/local';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { StartupChatModel, StartupChatModelChoice } from '@shared/startup-chat';
import { providerLabel, remoteServerHost, type Recipient } from '@shared/turn-model';
import { modelPickerRows, type LocalListing, type ModelPickerRow } from './modelPicker';

/**
 * The Welcome screen's design finder (#5339) chooses its model for itself: Settings, and the editor's own chat, never
 * change with it. Left to its default, a message goes to the model on this computer while it is ready, else to the one
 * Settings give the assistant, as main resolves it (src/main/startup-chat-model.ts). This module works out, before
 * anything is sent, where the next message would go, whether it can, and the rows of the finder's model menu.
 */

type Ai = Pick<AppSettings['ai'], 'provider' | 'models' | 'routing' | 'frontier' | 'local'>;

/** What the finder calls the model bundled with the app (#128). */
export const ON_DEVICE = 'On-device model';

/** Where the next message would go. */
export type StartupTarget =
  /** The model bundled with the app. */
  | { kind: 'bundled' }
  /** Automatic routing, as Settings choose it (#3866): the tier that suits a question. */
  | { kind: 'routed' }
  /** A provider's model: Settings' default, or one chosen in the finder. `id` null: a local server's first model. */
  | { kind: 'model'; provider: ProviderId; id: string | null; localServer?: string | null };

/** The target of a finder whose model is `choice` (undefined: its default). */
export function startupTarget(choice: StartupChatModelChoice | undefined, ai: Ai, bundled: BundledModelStatus): StartupTarget {
  if (choice === 'bundled') return { kind: 'bundled' };
  if (choice === 'automatic') return { kind: 'routed' };
  if (choice) return { kind: 'model', provider: choice.provider, id: choice.model, localServer: choice.localServer };
  if (bundled.state === 'ready') return { kind: 'bundled' };
  if (ai.routing === 'automatic') return { kind: 'routed' };
  if (ai.provider === 'local')
    return { kind: 'model', provider: 'local', id: localModelFor(ai.local) || null, localServer: localServerKey(ai.local.baseURL) };
  return { kind: 'model', provider: ai.provider, id: ai.models[ai.provider]?.trim() || null };
}

/**
 * Whether the finder can send to its target now:
 * - `ready`: it can, as far as the editor knows, with `note` saying what the free tier's last check found wrong;
 * - `warming`: the model on this computer was chosen and is getting ready;
 * - `unavailable`: the model on this computer was chosen and can't run now;
 * - `setup`: the provider needs setting up first (no key, no local server, or not the server Settings now name);
 * - `not-ready`: the local server and model Settings name failed their last check, with what it said.
 */
export type StartupReadiness =
  | { kind: 'ready'; note?: string }
  | { kind: 'warming' }
  | { kind: 'unavailable' }
  | { kind: 'setup'; provider: ProviderId | null }
  | { kind: 'not-ready'; provider: 'local'; stage: 'server' | 'chat'; message: string; remote: boolean };

export function startupReadiness(
  target: StartupTarget,
  providers: readonly ProviderStatus[],
  bundled: BundledModelStatus,
  ai: Pick<Ai, 'local'>
): StartupReadiness {
  if (target.kind === 'bundled')
    return bundled.state === 'ready' ? { kind: 'ready' } : bundled.state === 'warming' ? { kind: 'warming' } : { kind: 'unavailable' };
  // Routing always has the free tier to send to.
  if (target.kind === 'routed') return { kind: 'ready' };
  const status = providers.find((p) => p.id === target.provider);
  if (!status?.configured) return { kind: 'setup', provider: status ? target.provider : null };
  if (target.provider === 'siteorigin' && status.serviceCheck && !status.serviceCheck.ok)
    return { kind: 'ready', note: status.serviceCheck.message };
  if (target.provider !== 'local') return { kind: 'ready' };
  // A model chosen on a server Settings no longer name: main won't send there (MOVED).
  const server = localServerKey(ai.local.baseURL);
  if ((target.localServer ?? null) !== server) return { kind: 'setup', provider: 'local' };
  // The check is of the model Settings name on that server: another one the server lists may still answer.
  const checked = (target.id ?? '') === localModelFor(ai.local);
  if (checked && status.check && !status.check.ok)
    return {
      kind: 'not-ready',
      provider: 'local',
      stage: status.check.stage,
      message: status.check.message,
      remote: !!remoteServerHost(server)
    };
  return { kind: 'ready' };
}

/**
 * A provider other than the target's that could take a message now: a hosted one with a key, a local server whose last
 * check worked, or the free tier once it has answered (#3865). The finder offers to choose it in place of setup.
 */
export function anotherReady(providers: readonly ProviderStatus[], bundled: BundledModelStatus): boolean {
  return (
    bundled.state === 'ready' ||
    providers.some((p) => p.configured && (p.id === 'local' ? p.check?.ok : p.id === 'siteorigin' ? p.serviceCheck?.ok : true))
  );
}

/** The target in a few words, as the composer's model button says it. */
export function startupTargetText(target: StartupTarget, providers: readonly ProviderStatus[]): string {
  if (target.kind === 'bundled') return ON_DEVICE;
  if (target.kind === 'routed') return 'Automatic';
  if (target.provider === 'local') {
    const where = remoteServerHost(target.localServer);
    const name = target.id ? localModelName(target.id) : 'Local model';
    return where ? `${name} on ${where}` : name;
  }
  const status = providers.find((p) => p.id === target.provider);
  return (target.id && status?.models.find((m) => m.id === target.id)?.label) || target.id || providerLabel(target.provider);
}

/** The target as a sentence names it, the way an answer says what wrote it: "GPT A from OpenAI", "qwen on this computer". */
export function startupTargetPhrase(target: StartupTarget, providers: readonly ProviderStatus[]): string {
  if (target.kind === 'bundled') return `the ${ON_DEVICE.toLowerCase()}`;
  // Automatic routing picks per question, whatever Settings' fixed model is (a choice made in the finder, or kept).
  if (target.kind === 'routed') return 'the model automatic routing picks';
  if (target.provider === 'siteorigin') return providerLabel('siteorigin');
  if (target.provider === 'local') {
    const where = remoteServerHost(target.localServer);
    const name = target.id ? localModelName(target.id) : 'the first model';
    return where ? `${name} on the server at ${where}` : `${name} on this computer`;
  }
  return `${startupTargetText(target, providers)} from ${providerLabel(target.provider)}`;
}

/** One row of the finder's model menu: the default and the on-device model first, then every provider's, as Chat lists them. */
export type StartupPickerRow =
  | { kind: 'default'; label: string; description: string; checked: boolean }
  /** The model on this computer: offered while it is ready, shown while it gets ready. */
  | { kind: 'bundled'; label: string; description: string; checked: boolean; ready: boolean }
  | { kind: 'model'; provider: ProviderId; id: string | null; label: string; description?: string; checked: boolean; choice: Recipient }
  | Extract<ModelPickerRow, { kind: 'heading' | 'setup' | 'info' }>;

/**
 * The finder's model menu. Each provider's rows are Chat's (`modelPickerRows`), without its Automatic routing for the
 * editor's chat, and a model row carries the choice the finder sends, never a change to Settings. The tick is on the
 * finder's own choice.
 */
export function startupPickerRows(
  providers: readonly ProviderStatus[],
  ai: Ai,
  listing: LocalListing,
  bundled: BundledModelStatus,
  choice: StartupChatModelChoice | undefined
): StartupPickerRow[] {
  const fallback = startupTarget(undefined, ai, { state: 'unavailable' });
  const rows: StartupPickerRow[] = [
    {
      kind: 'default',
      label: 'Default',
      description:
        bundled.state === 'ready'
          ? `The ${ON_DEVICE.toLowerCase()} while it is ready, else ${startupTargetText(fallback, providers)} from AI settings`
          : `The model in AI settings, now ${startupTargetText(fallback, providers)}`,
      checked: choice === undefined
    }
  ];
  if (bundled.state !== 'unavailable')
    rows.push({
      kind: 'bundled',
      label: ON_DEVICE,
      description: bundled.state === 'ready' ? 'Runs on this computer' : 'Getting ready on this computer',
      checked: choice === 'bundled',
      ready: bundled.state === 'ready'
    });
  const server = localServerKey(ai.local.baseURL);
  // Rows as Chat's composer menu has them for Settings' provider, with no tick of their own: the finder's choice ticks one.
  for (const row of modelPickerRows(providers, { ...ai, models: { ...ai.models, local: localModelFor(ai.local) } }, listing)) {
    if (row.kind === 'routing') continue;
    if (row.kind !== 'model') {
      rows.push(row);
      continue;
    }
    const pick = rowChoice(row, server);
    if (!pick) continue;
    rows.push({
      kind: 'model',
      provider: row.provider,
      id: row.id,
      label: row.label,
      ...(row.description ? { description: row.description } : {}),
      checked: sameChoice(choice, pick),
      choice: pick
    });
  }
  return rows;
}

/** The choice a model row sends: SiteOrigin AI's one model, a hosted provider's model, or a model on the saved local server. */
function rowChoice(row: Extract<ModelPickerRow, { kind: 'model' }>, server: string | null): Recipient | null {
  if (row.provider === 'siteorigin') return { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id };
  if (row.provider !== 'local') return row.id ? { provider: row.provider, model: row.id } : null;
  // A local model is chosen for the server that listed it (modelPickerRows offers only the saved server's list).
  return server ? { provider: 'local', model: row.id, localServer: server } : null;
}

/** Whether two choices name the same model (on the same server). */
export function sameChoice(a: StartupChatModelChoice | undefined, b: StartupChatModelChoice | undefined): boolean {
  if (a === undefined || b === undefined || typeof a === 'string' || typeof b === 'string') return a === b;
  return a.provider === b.provider && a.model === b.model && (a.localServer ?? null) === (b.localServer ?? null);
}

/**
 * The choice that sends the next message where the composer says it goes, named, so the message never goes elsewhere:
 * not to a provider while the on-device model stops between the two, nor to a model Settings changed to meanwhile.
 * Left out only where the composer names no model (a hosted provider whose model Settings leave blank).
 */
export function sendChoice(choice: StartupChatModelChoice | undefined, target: StartupTarget): StartupChatModelChoice | undefined {
  if (choice !== undefined) return choice;
  if (target.kind === 'bundled') return 'bundled';
  if (target.kind === 'routed') return 'automatic';
  if (target.provider === 'siteorigin') return { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id };
  if (target.provider === 'local')
    return target.localServer ? { provider: 'local', model: target.id, localServer: target.localServer } : undefined;
  return target.id ? { provider: target.provider, model: target.id } : undefined;
}

/**
 * The model a run that failed with `share` named, as a choice that sends there and nowhere else: the author agreed to
 * that model, on that server. A local server's first model stays its first (`auto`), so main refuses it if the server
 * now offers another one first.
 */
export function pinnedChoice(model: StartupChatModel): StartupChatModelChoice | null {
  if (model.source === 'bundled') return 'bundled';
  if (model.source === 'siteorigin') return { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id };
  if (model.source !== 'local') return { provider: model.source, model: model.id };
  if (!model.localServer) return null;
  return { provider: 'local', model: model.id, localServer: model.localServer, ...(model.auto ? { auto: true as const } : {}) };
}

/** The model's name and where it runs, as the finder says it to the author: "GPT-5 from OpenAI", "qwen on 10.0.0.5:8080". */
export function startupModelText(model: StartupChatModel): string {
  if (model.source === 'bundled') return `the ${ON_DEVICE.toLowerCase()}`;
  if (model.source === 'local') {
    const where = remoteServerHost(model.localServer);
    return where ? `${model.label} on the server at ${where}` : `${model.label} on this computer`;
  }
  return `${model.label} from ${providerLabel(model.source)}`;
}
