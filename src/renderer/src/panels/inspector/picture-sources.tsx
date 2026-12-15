/**
 * Where a part's picture is changed, when the part can't offer it as it is (#6440): a photograph that takes turns
 * with others, a logo its code makes decorative beside the name. Each picture it can come from is shown, and opens at
 * its own field in the placement's Content. Nothing is changed here, so a locked design or a shared header stays as it is.
 */
import { List } from 'lucide-react';
import type { ElementRef, ProjectState } from '@shared/types';
import { AssetImage } from '../../components/AssetImage';
import { Tooltip } from '../../components/Tooltip';
import { getState, inspectorFocusRequest, setState, useStore } from '../../store';
import type { PicturePlace } from '../../lib/picture-places';
import { missingKey } from '../ImagesPicker';
import { useDevUrl } from './styling';

/** The ways to a part's picture, each a button that selects its placement and opens Content at that field. */
export function PicturePlaces({
  state,
  parent,
  parentName,
  places
}: {
  state: ProjectState;
  parent: ElementRef;
  parentName: string;
  places: PicturePlace[];
}) {
  const devUrl = useDevUrl();
  const snapshot = useStore((s) => s.snapshot);
  const open = (place: PicturePlace) => {
    const opening = getState().snapshot?.workspaceKey;
    if (!opening) return;
    setState({
      selection: parent,
      inspectorFocus: inspectorFocusRequest({ opening, owner: parent.owner, nodeId: parent.nodeId, ...place.at, label: place.label })
    });
  };
  return (
    <div className="field">
      <div className="field-label">Picture</div>
      <p className="muted insp-note">
        {places.length > 1
          ? `This picture can come from more than one place in ${parentName}. Choose the one to change.`
          : `Choose the picture to change it in ${parentName}.`}
      </p>
      <div className="insp-picture-places">
        {places.map((place) => {
          const asset = place.assetId && Object.hasOwn(state.assets.assets, place.assetId) ? state.assets.assets[place.assetId] : undefined;
          return (
            <Tooltip key={JSON.stringify(place.at)} state={`Show in ${parentName}`}>
              <button className="btn btn-sm" onClick={() => open(place)}>
                {place.list ? (
                  <List />
                ) : (
                  asset &&
                  devUrl && (
                    <span className="list-editor-thumb" aria-hidden="true">
                      <AssetImage key={missingKey(snapshot, asset.id)} asset={asset} devUrl={devUrl} cover alt="" loading="lazy" />
                    </span>
                  )
                )}
                <span>{place.label}</span>
              </button>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
}
