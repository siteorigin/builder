import { useEffect } from 'react';
import { usePanelAway } from '../lib/hideable';
import { getState, setState } from '../store';

/**
 * Holds the toolbar's Publish outlined while an action in Assets is the filled one (`on`): placing the image shown, or
 * adding the images selected to a group (#5984). It lets go when that changes, the panel goes out of sight or the action
 * goes: one filled action at a time. Only one is mounted at once, since the details and selecting never show together.
 */
export function AssetPrimary({ on: shown }: { on: boolean }) {
  const away = usePanelAway();
  const on = shown && !away;
  useEffect(() => {
    if (getState().assetPrimary !== on) setState({ assetPrimary: on });
  }, [on]);
  useEffect(() => () => void (getState().assetPrimary && setState({ assetPrimary: false })), []);
  return null;
}
