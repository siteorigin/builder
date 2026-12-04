import { dismissToast, getState, onSettingsSaved, saveSettings, toastWithId } from '../store';

/** The notice of a switch that took but wasn't saved: it goes once that's no longer so, or a newer choice replaces it. */
let unsaved: number | null = null;
const retire = () => {
  if (unsaved !== null) dismissToast(unsaved);
  unsaved = null;
};
// Any later save writes what main holds, this choice included.
onSettingsSaved(retire);

/**
 * Turn AI features on or off (#3385): App settings' switch and the AI column's first-run line both come here. Main takes
 * the change at once. When it can't be written to disk it holds only until the app quits, and the notice says that,
 * with Try again, rather than claiming it failed while the switch shows it took. True once it is saved.
 */
export async function setAiFeatures(enabled: boolean): Promise<boolean> {
  retire();
  try {
    await saveSettings({ ai: { enabled } });
    return true;
  } catch (e) {
    const reason = e instanceof Error && e.message ? e.message : 'Something went wrong.';
    const now = getState().settings?.ai?.enabled !== false;
    retire();
    unsaved = toastWithId(
      now === enabled
        ? `AI features are ${enabled ? 'on' : 'off'} for now, but the change couldn’t be saved, so they’ll be ${enabled ? 'off' : 'on'} again when SiteOrigin Builder next opens. ${reason}`
        : `AI features couldn’t be turned ${enabled ? 'on' : 'off'}. ${reason}`,
      'error',
      { label: 'Try again', run: () => void setAiFeatures(enabled) },
      true
    );
    return false;
  }
}
