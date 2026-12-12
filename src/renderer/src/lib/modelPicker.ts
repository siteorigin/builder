import type { AppSettings, ProviderId, ProviderStatus, SettingsPatch } from '@shared/api';
import { localModelName, localModelNames, localServerKey } from '@shared/local';
import { providerLabel, remoteServerHost } from '@shared/turn-model';

/** What the composer's model menu knows about the local server's models: still being asked, or its answer. */
export type LocalListing = { state: 'loading' } | { state: 'listed'; ok: boolean; models: string[]; server?: string; message?: string };

/**
 * Why a listed local server can't take a message, or null when it can (or is still being asked): `auth`, it refused the
 * key; `offline`, nothing answered; `empty`, it answered with no models; `other`, it answered with something else.
 */
export function localProblem(listing: LocalListing): 'auth' | 'offline' | 'empty' | 'other' | null {
  if (listing.state !== 'listed') return null;
  if (listing.ok) return listing.models.length ? null : 'empty';
  const message = listing.message ?? '';
  return /rejected the API key/i.test(message)
    ? 'auth'
    : /^Could not connect|did not answer/i.test(message) || !message
      ? 'offline'
      : 'other';
}

/** One row of the composer's model menu, before it becomes a menu item. */
export type ModelPickerRow =
  /**
   * Automatic routing for this chat (#3866): each request goes to the tier that suits it. `description` says which
   * models that is.
   */
  | { kind: 'routing'; label: string; description: string; checked: boolean }
  | { kind: 'heading'; provider: ProviderId; label: string }
  /** A model to send the next message to. `id` is null for the local server's own first model (Automatic). */
  | { kind: 'model'; provider: ProviderId; id: string | null; label: string; description?: string; checked: boolean; patch: SettingsPatch }
  /**
   * A provider that cannot take a message yet: choosing it opens its setup in Settings. `reason` is what is true of it
   * now, in the words Settings' Providers list uses for the same state.
   */
  | { kind: 'setup'; provider: ProviderId; label: string; action: 'Add key' | 'Set up' | 'Edit'; reason: string }
  /** A fact in place of rows, such as the local server still being asked. */
  | { kind: 'info'; provider: ProviderId; label: string };

const ORDER: ProviderId[] = ['siteorigin', 'openai', 'anthropic', 'local'];

/** Why a local server can't take a message, in a few words: the Providers list's badge and the chat menu's note. */
export const LOCAL_REASON: Record<'auth' | 'offline' | 'empty' | 'other', string> = {
  auth: 'Key refused',
  offline: 'Not answering',
  empty: 'No models loaded',
  other: 'Can’t list models'
};

/**
 * The composer's model menu: every provider's models under its name, with a tick on the one the next message goes to.
 * Choosing a model names its provider and model in one change, so the next message goes there at once. A hosted
 * provider with no key, or a local server that is not set up or not answering, keeps its place as one row that opens
 * its setup.
 */
export function modelPickerRows(
  providers: readonly ProviderStatus[],
  ai: Pick<AppSettings['ai'], 'provider' | 'models'> &
    Partial<Pick<AppSettings['ai'], 'frontier'>> & { local?: Pick<AppSettings['ai']['local'], 'baseURL'> },
  listing: LocalListing,
  /** The chat routes automatically (#3866): Automatic is ticked, and no one model. */
  routed = false,
  /** Distinguish Builder's weights from a separate model server in the same menu. */
  device?: 'available' | 'selected'
): ModelPickerRow[] {
  const rows: ModelPickerRow[] = [];
  // Automatic first, while the free tier that routing always has is offered (#3866).
  if (providers.some((p) => p.id === 'siteorigin'))
    rows.push({ kind: 'routing', label: 'Automatic', description: routingDescription(providers, ai, !!device), checked: routed });
  // A list from a server other than the saved one (the address changed since it was asked) is not offered: a model
  // chosen from it would be kept for that other server, and the next message would not go to it.
  const savedServer = ai.local ? localServerKey(ai.local.baseURL) : null;
  const local: LocalListing =
    listing.state === 'listed' && listing.server && savedServer && localServerKey(listing.server) !== savedServer
      ? { state: 'loading' }
      : listing;
  for (const id of ORDER) {
    const status = providers.find((p) => p.id === id);
    if (!status) continue;
    // A local provider whose server is on another machine is named as that server, not as a local model.
    const label =
      id === 'local' && remoteServerHost(savedServer)
        ? providerLabel(id, savedServer)
        : id === 'local' && device
          ? 'Local model server'
          : status.label || providerLabel(id);
    rows.push({ kind: 'heading', provider: id, label });
    const active = !routed && device !== 'selected' && ai.provider === id;
    if (id !== 'local') {
      if (!status.configured) {
        // A key file that can't be read blocks adding one: its setup says how to fix it, as Settings' row does.
        rows.push(
          status.keysProblem
            ? { kind: 'setup', provider: id, label, action: 'Edit', reason: 'Key can’t be read' }
            : { kind: 'setup', provider: id, label, action: 'Add key', reason: 'No key' }
        );
        continue;
      }
      const saved = ai.models[id]?.trim() ?? '';
      for (const m of status.models)
        rows.push({
          kind: 'model',
          provider: id,
          id: m.id,
          label: m.label,
          description: m.note,
          checked: active && saved === m.id,
          patch: { ai: { provider: id, models: { [id]: m.id } } }
        });
      // A model ID typed in Developer mode is offered with the listed ones, so it is chosen like any other.
      if (saved && !status.models.some((m) => m.id === saved))
        rows.push({
          kind: 'model',
          provider: id,
          id: saved,
          label: saved,
          description: 'Custom model ID',
          checked: active,
          patch: { ai: { provider: id, models: { [id]: saved } } }
        });
      continue;
    }
    if (!status.configured) {
      rows.push({ kind: 'setup', provider: id, label, action: 'Set up', reason: 'Not set up' });
      continue;
    }
    if (local.state === 'loading') {
      const host = remoteServerHost(savedServer);
      rows.push({
        kind: 'info',
        provider: id,
        label: host ? `Asking the server at ${host} for its models…` : 'Asking your local server for its models…'
      });
      continue;
    }
    // One that does not answer, or answers with no models, is set up in Settings; one that refused the key needs one.
    if (!local.ok || !local.models.length) {
      const why = localProblem(local);
      rows.push({
        kind: 'setup',
        provider: id,
        label,
        action: why === 'auth' ? 'Add key' : 'Set up',
        reason: LOCAL_REASON[why ?? 'offline']
      });
      continue;
    }
    // Each server keeps its own choice, so the choice is saved for the server that listed these models.
    const server = local.server ? localServerKey(local.server) : null;
    const choose = (model: string): SettingsPatch =>
      server
        ? { ai: { provider: 'local', local: { modelsByServer: { [server]: model } } } }
        : { ai: { provider: 'local', models: { local: model } } };
    const saved = ai.models.local?.trim() ?? '';
    // A model listed by the path of its file is named by the file (`localModelNames`); the menu sends its full ID.
    const names = localModelNames(saved ? [...local.models, saved] : local.models);
    const name = (m: string) => names.get(m) ?? localModelName(m);
    rows.push({
      kind: 'model',
      provider: id,
      id: null,
      label: 'Automatic',
      description: `The server’s first model, now ${name(local.models[0])}`,
      checked: active && !saved,
      patch: choose('')
    });
    for (const m of local.models)
      rows.push({ kind: 'model', provider: id, id: m, label: name(m), checked: active && saved === m, patch: choose(m) });
    // A saved model the server no longer lists stays chosen, and shown, until another is picked.
    if (saved && !local.models.includes(saved))
      rows.push({
        kind: 'model',
        provider: id,
        id: saved,
        label: name(saved),
        description: 'Not listed by the server now',
        checked: active,
        patch: choose(saved)
      });
  }
  return rows;
}

/**
 * Which models Automatic routing sends to (#3866): the free ones (SiteOrigin AI, and a fine-tuned local model) for
 * routine edits, and the frontier model Settings choose for bigger or failing ones, once its provider has a key.
 */
export function routingDescription(
  providers: readonly ProviderStatus[],
  ai: Pick<AppSettings['ai'], 'models'> & Partial<Pick<AppSettings['ai'], 'frontier'>>,
  device = false
): string {
  const frontier = ai.frontier ? providers.find((p) => p.id === ai.frontier) : undefined;
  if (device && !frontier?.configured) return 'Uses a local or hosted model for each request';
  if (!frontier?.configured) return 'Free models for every request. Choose a frontier model in Settings for bigger work';
  const id = ai.models[frontier.id]?.trim();
  const label = frontier.models.find((m) => m.id === id)?.label ?? id ?? frontier.label;
  return device
    ? `Local or hosted for routine edits, ${label} for bigger or failing ones`
    : `Free models for routine edits, ${label} for bigger or failing ones`;
}

/**
 * The rows of models the author has set up: the free SiteOrigin tier is offered to everyone (#3865), so its row counts
 * only once it is the provider in use. Settings' first visit (#3772) goes by these.
 */
export function setUpRows<T extends ModelPickerRow>(rows: readonly T[], provider: ProviderId): T[] {
  return rows.filter((r) => r.kind === 'model' && (r.provider !== 'siteorigin' || provider === 'siteorigin'));
}

/**
 * Whether a hosted provider's saved key was found unusable by this session's last check of it (#3387): refused, not
 * allowed to send messages, or on an account with no credit. A check that couldn't reach the provider, found it busy,
 * or asked for a model the key can't use (another model may do) says nothing about the key itself.
 */
export function keyKnownBroken(status: ProviderStatus | undefined): boolean {
  const c = status?.keyCheck;
  return !!c && !c.ok && (!!c.billing || c.reason === 'key' || c.reason === 'access');
}

/**
 * The provider Chat should switch to now that `candidate` has just been set up in Settings (#1855), or null. Only a
 * provider in use that can't take a message gives way (none set up, or a key its last check found unusable): one
 * that is set up stays in use until the author chooses another.
 */
export function providerToActivate(
  providers: readonly ProviderStatus[],
  active: ProviderId | null,
  candidate: ProviderId
): ProviderId | null {
  const ready = (id: ProviderId | null) => {
    const status = providers.find((p) => p.id === id);
    return !!status?.configured && !keyKnownBroken(status);
  };
  if (candidate === active || ready(active)) return null;
  return ready(candidate) ? candidate : null;
}
