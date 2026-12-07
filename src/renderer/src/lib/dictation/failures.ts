/**
 * A dictation model's download that fails says so wherever the author is (#4535): it carries on after Settings closes,
 * so its failure comes as a toast that stays, with Retry, which carries on from what it already has. The toast goes
 * once that model downloads again or is removed, from the toast or from Settings. A failure while no window was open
 * (macOS keeps the app running) is kept by the main process, and said when the next window starts.
 */
import { DICTATION_TIER_INFO, DICTATION_TIERS, type DictationTier } from '@shared/dictation';
import { api, dismissToast, toastWithId } from '../../store';

/** For the app's lifetime, from the editor's first script. */
export function followDictationFailures(): () => void {
  const shown = new Map<DictationTier, number>();
  const say = (tier: DictationTier, message: string) => {
    const text = `The ${DICTATION_TIER_INFO[tier].label} dictation model couldn’t be downloaded. ${message}`;
    shown.set(tier, toastWithId(text, 'error', { label: 'Retry', run: () => void api.dictation.download(tier) }));
  };
  /** Tiers with a change heard since the status was asked for: that is newer than what the status says of them. */
  const heard = new Set<DictationTier>();
  const off = api.on('dictation:models', (change) => {
    const tier = change.tier;
    heard.add(tier);
    const earlier = shown.get(tier);
    if (earlier !== undefined && (change.failed || change.status.state !== 'paused')) {
      dismissToast(earlier);
      shown.delete(tier);
    }
    if (change.failed) say(tier, change.failed);
  });
  void api.dictation.status().then(
    (s) => {
      for (const tier of DICTATION_TIERS) if (s.failed[tier] && !heard.has(tier) && !shown.has(tier)) say(tier, s.failed[tier]);
    },
    () => {}
  );
  return off;
}
