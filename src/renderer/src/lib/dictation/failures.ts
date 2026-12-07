/**
 * A dictation model's download that fails says so wherever the author is (#4535): it carries on after Settings closes,
 * so its failure comes as a toast that stays, with Retry, which carries on from what it already has. The toast goes
 * once that model downloads again or is removed, from the toast or from Settings.
 */
import { DICTATION_TIER_INFO, type DictationTier } from '@shared/dictation';
import { api, dismissToast, toastWithId } from '../../store';

/** For the app's lifetime, from the editor's first script. */
export function followDictationFailures(): () => void {
  const shown = new Map<DictationTier, number>();
  return api.on('dictation:models', (change) => {
    const tier = change.tier;
    const earlier = shown.get(tier);
    if (earlier !== undefined && (change.failed || change.status.state !== 'paused')) {
      dismissToast(earlier);
      shown.delete(tier);
    }
    if (!change.failed) return;
    const text = `The ${DICTATION_TIER_INFO[tier].label} dictation model couldn’t be downloaded. ${change.failed}`;
    shown.set(tier, toastWithId(text, 'error', { label: 'Retry', run: () => void api.dictation.download(tier) }));
  });
}
