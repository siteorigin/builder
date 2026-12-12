/** The band over the canvas while a collection's layout is edited, and what it says over a layout with no entry to show. */
import { useRef, useState } from 'react';
import { Check, Layers, LayoutTemplate, Plus } from 'lucide-react';
import { commitOps } from '../../store';
import type { ProjectState } from '@shared/types';
import { getState, setState, useStore } from '../../store';
import { collectionDesignOffered, leaveLayout } from '../../lib/actions';
import { showIndexSettings } from '../collection-preview';
import { Spinner } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { StatusCard, openLayers } from '../PreviewStatus';
import { newPostOps } from '../../lib/posts';
import { entryNounLower } from '@shared/content';
import { sampleEntries, type TemplateMode } from '@shared/template-view';

/** What a collection's layout is called on the canvas: "Journal layout", "Journal index layout". */
export const layoutTitle = (state: ProjectState, mode: TemplateMode) =>
  `${state.collections[mode.collectionId]?.settings.name ?? 'Collection'} ${mode.archive ? 'index layout' : 'layout'}`;
/** Who an edit to it reaches. */
export const layoutScope = (state: ProjectState, mode: TemplateMode) =>
  mode.archive ? 'Applies to every page of the index' : `Applies to every ${entryNounLower(state.collections[mode.collectionId])}`;

/**
 * The band over the canvas while a collection's layout is edited, a row of its own above the strip (so the selection's
 * chip and the width keep the strip): whose layout it is and that an edit reaches every entry, the entry it is shown
 * with (any of the collection's, to see the layout with other words and pictures; an index is shown with its first
 * page), and the way back. Neutral, like the canvas: layouts have no hue of their own. As it narrows, the words around
 * the controls go, the picker narrows to its floor, and then the collection's name is cut; who an edit reaches and Done
 * stay whole (Canvas.css).
 */
export function TemplateStrip({
  state,
  mode,
  width,
  left,
  opening
}: {
  state: ProjectState;
  mode: TemplateMode;
  width: number;
  left: number;
  opening: boolean;
}) {
  const design = useStore(collectionDesignOffered);
  const collection = state.collections[mode.collectionId];
  const samples = mode.archive ? [] : sampleEntries(state, mode.collectionId);
  if (!collection) return null;
  const kind = mode.archive ? 'index layout' : 'layout';
  const shown = samples.find((e) => e.id === mode.entryId);
  const entryText = (e: (typeof samples)[number]) => `${e.draft !== false ? 'Draft: ' : ''}${e.title || e.slug}`;
  const busy = <span className="template-strip-busy">{opening && <Spinner decorative />}</span>;
  return (
    <div
      className="template-strip"
      style={{ width, left: left - width / 2 }}
      role="group"
      aria-label={`Editing the ${layoutTitle(state, mode)}`}
      aria-busy={opening || undefined}
      data-testid="template-strip"
    >
      <div className="template-strip-row">
        <LayoutTemplate className="template-strip-mark" aria-hidden="true" />
        <span className="template-strip-text">
          <Tooltip label={layoutTitle(state, mode)} clipped>
            <span className="template-strip-title">
              <span className="template-strip-verb">Editing</span>
              <span className="template-strip-name">{collection.settings.name}</span>
              <span className="template-strip-kind">{kind}</span>
            </span>
          </Tooltip>
          <span className="template-strip-scope">
            {/* An index in a narrow band says which of its pages is shown here, where the wide one says it beside Done. */}
            <span className="template-strip-scope-full">{layoutScope(state, mode)}</span>
            {mode.archive && <span className="template-strip-scope-short">Every index page, showing page 1</span>}
          </span>
        </span>
        {/* The spinner sits just before the picker while the chosen entry opens, in room that is kept (in a narrow band,
            over the mode glyph), so nothing moves as the author steps through entries. */}
        <span className="template-strip-end">
          {mode.archive ? (
            <span className="template-strip-sample">
              {busy}
              {mode.asPage && design ? (
                <button className="btn btn-sm" onClick={() => showIndexSettings(mode.collectionId)}>
                  Index settings
                </button>
              ) : (
                <span className="template-strip-label">Shown with its first page</span>
              )}
            </span>
          ) : (
            samples.length > 0 && (
              <label className="template-strip-sample">
                {busy}
                <span className="template-strip-label">Shown with</span>
                <Tooltip label={shown ? entryText(shown) : undefined} clipped>
                  <select
                    className="select sm"
                    value={mode.entryId ?? ''}
                    aria-label="Entry the layout is shown with"
                    data-testid="template-sample"
                    onChange={(e) => setState({ templateMode: { collectionId: mode.collectionId, entryId: e.target.value } })}
                  >
                    {samples.map((e) => (
                      <option key={e.id} value={e.id}>
                        {/* "Draft: " first, so a long title cut short in the closed picker still says it. */}
                        {entryText(e)}
                      </option>
                    ))}
                  </select>
                </Tooltip>
              </label>
            )
          )}
        </span>
        <Tooltip state="Finishes editing the layout. Esc also finishes once nothing is selected.">
          <button className="btn btn-sm template-strip-done" onClick={leaveLayout}>
            <Check aria-hidden="true" />
            Done<span className="template-strip-done-more"> editing</span>
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

/**
 * A layout with no entry to show it on: it says so over the page, which stays the one that was open, and offers the
 * first entry. A new one is an untitled draft, and the layout is shown on it at once; Layers is already open (openLayout).
 */
export function TemplateNoEntries({ state, mode, readOnly }: { state: ProjectState; mode: TemplateMode; readOnly: boolean }) {
  const collection = state.collections[mode.collectionId];
  const name = collection?.settings.name ?? 'This collection';
  const noun = entryNounLower(collection);
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const add = async () => {
    const s = getState().snapshot;
    if (adding || !s || !Object.hasOwn(s.state.collections, mode.collectionId)) return;
    setAdding(true);
    const { ops, ref } = newPostOps(s.state, mode.collectionId, `Untitled ${noun}`);
    // The button goes with the card, so focus that was on it moves to the picker naming the new entry.
    const focused = addRef.current === document.activeElement;
    const r = await commitOps(ops, `New ${noun}`);
    setAdding(false);
    // Shown on the new entry, unless another layout or the page was chosen meanwhile.
    if (!r || getState().templateMode?.collectionId !== mode.collectionId) return;
    setState({ templateMode: { collectionId: mode.collectionId, entryId: ref.entryId } });
    if (focused) requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="template-sample"]')?.focus());
  };
  return (
    <div className="template-no-entries">
      <StatusCard
        testId="template-no-entries"
        mark={<LayoutTemplate className="status-card-icon" aria-hidden="true" />}
        title={`${name} has no entries yet`}
        actions={
          readOnly ? (
            <button className="btn btn-sm btn-primary" onClick={openLayers}>
              <Layers aria-hidden="true" /> Open Layers
            </button>
          ) : (
            <>
              <button className="btn btn-sm" onClick={openLayers}>
                <Layers aria-hidden="true" /> Edit in Layers
              </button>
              <button ref={addRef} className="btn btn-sm btn-primary" aria-disabled={adding || undefined} onClick={() => void add()}>
                <Plus aria-hidden="true" /> Add {/^[aeiou]/i.test(noun) ? 'an' : 'a'} {noun}
              </button>
            </>
          )
        }
      >
        {/* Read-only, nothing can be added: the layout can still be looked through in Layers. */}
        <p>
          {readOnly
            ? 'A layout is shown on one of the collection’s entries, and it has none yet. You can look through the layout in Layers.'
            : 'A layout is shown on one of the collection’s entries. Add the first one to see it here, or edit the layout in Layers now.'}
        </p>
      </StatusCard>
    </div>
  );
}
