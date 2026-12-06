/**
 * The Layout choice in a collection's Index settings (shared/archive-presets.ts): which ready-made layout its index and
 * category pages take, and the options that layout uses. It leads the settings, so it says what the index shows now
 * (a ready-made layout by name, or its own design), with the index's actions under it. An index with a design of its
 * own gives it up for a ready-made layout only after the question confirmReadyMade asks.
 */
import './PagesPanel.css';
import { useState, type ReactNode } from 'react';
import {
  ARCHIVE_COLUMNS,
  ARCHIVE_IMAGE_SHAPES,
  ARCHIVE_LAYOUTS,
  ARCHIVE_LAYOUT_OPTIONS,
  ARCHIVE_SHOWN,
  resolveArchivePreset,
  type ArchiveColumns,
  type ArchiveImageShape,
  type ArchiveLayoutId,
  type ArchivePreset,
  type ArchiveShown
} from '@shared/archive-presets';
import { collectionKind } from '@shared/collections';
import type { CollectionDoc } from '@shared/types';
import { commitOps, confirmDialog, getState, toast, useStore } from '../store';
import { Field } from '../components/ui';

const SHAPE_LABEL: Record<ArchiveImageShape, string> = {
  '16/9': 'Wide (16:9)',
  '3/2': 'Photo (3:2)',
  '4/3': 'Classic (4:3)',
  '1/1': 'Square',
  '3/4': 'Portrait (3:4)'
};
const SHOWN_LABEL: Record<ArchiveShown, string> = {
  excerpt: 'Excerpt',
  date: 'Date',
  author: 'Author',
  categories: 'Categories',
  readMore: 'Read more'
};

/** What the layout drawn does that its name alone does not say. */
function layoutNote(chosen: ArchiveLayoutId, drawn: ArchiveLayoutId): string | undefined {
  if (chosen !== drawn) return 'Shows Standard, as these entries have no text of their own.';
  if (drawn === 'featured') return 'The first entry leads page 1; other pages show the grid.';
  if (drawn === 'full') return 'Each entry’s whole text, one after another.';
  return undefined;
}

/**
 * Asks before an index's design of its own gives way to the ready-made layout named. Answers the project revision the
 * change may be made at, which main holds it to; null when the author keeps the design, and when the design or the
 * project open changed while the question waited: what they agreed to give up is not what is there.
 */
export async function confirmReadyMade(collectionId: string, name: string, layout: ArchiveLayoutId): Promise<number | null> {
  const label = ARCHIVE_LAYOUT_OPTIONS[layout].label;
  const asked = () => {
    const snapshot = getState().snapshot;
    return JSON.stringify([snapshot?.workspaceKey, snapshot?.state.collections[collectionId]?.settings.archiveTemplate]);
  };
  const before = asked();
  const ok = await confirmDialog({
    title: 'Use a ready-made layout?',
    body: `The ${name} index goes back to a ready-made layout, ${label}.`,
    confirmLabel: 'Use ready-made layout',
    cancelLabel: 'Keep design',
    tone: 'caution',
    icon: 'revert',
    subject: `${name} index`,
    details: [
      { kind: 'lose', text: 'The index’s own design is removed.' },
      { kind: 'keep', text: 'Its entries, and the layout of each entry’s page, stay as they are.' },
      { kind: 'undo', text: 'Undo brings the design back.' }
    ]
  });
  if (!ok) return null;
  if (asked() === before) return getState().snapshot?.revision ?? null;
  toast(`The ${name} index design changed while you were deciding, so it was kept.`, 'error');
  return null;
}

/** `actions`: the index's own buttons (View index, Design index), shown under the Layout choice they go with. */
export function CollectionIndexLayout(props: { collectionId: string; name: string; settings: CollectionDoc; actions?: ReactNode }) {
  const { collectionId, name, settings, actions } = props;
  const designed = !!settings.archiveTemplate;
  const preset = resolveArchivePreset(settings);
  const options = ARCHIVE_LAYOUT_OPTIONS[preset.layout];
  const records = collectionKind(settings) === 'structured';
  const parts = ARCHIVE_SHOWN.filter((part) => part in options.show && !(records && (part === 'date' || part === 'author')));
  // Each change replaces the whole choice, so it is made from the one the project shows, one at a time: while a change
  // is on its way, until the project shows the revision it made (or it is refused), another does nothing.
  const revision = useStore((st) => st.snapshot?.revision ?? 0);
  // `used`: the control the change was made with.
  const [sending, setSending] = useState<{ revision?: number; used: string } | null>(null);
  const busy = !!sending && (sending.revision === undefined || revision < sending.revision);
  // Meanwhile the others are disabled; the one just used only says so (aria-disabled), since disabling it would take its
  // focus, and a change made with it is not sent.
  const lock = (key: string) => (!busy ? {} : sending?.used === key ? { 'aria-disabled': true as const } : { disabled: true });
  const hint = designed ? 'Picking a ready-made layout asks first, then replaces the design.' : layoutNote(preset.chosen, preset.layout);
  const hintId = `index-layout-${collectionId}-note`;

  // `confirmed`: the author gave up the index's own design, as it was at this revision.
  const commit = (used: string, change: Partial<ArchivePreset>, label: string, confirmed?: number) => {
    // Read as the project has it now: an answered question may come well after the panel was drawn.
    const now = getState().snapshot?.state.collections[collectionId]?.settings;
    if (!now || busy) return;
    const archivePreset: ArchivePreset = { ...(now.archivePreset ?? {}), layout: resolveArchivePreset(now).chosen, ...change };
    const dropDesign = confirmed !== undefined;
    if (!dropDesign && JSON.stringify(archivePreset) === JSON.stringify(now.archivePreset)) return;
    setSending({ used });
    void commitOps(
      [{ type: 'collection.update', collectionId, ...(dropDesign ? { archiveTemplate: null } : {}), archivePreset }],
      label,
      undefined,
      confirmed
    ).then((r) => setSending(r?.ok ? { revision: r.revision, used } : null));
  };

  const choose = async (layout: ArchiveLayoutId) => {
    if (busy) return;
    const label = `Lay out the ${name} index as ${ARCHIVE_LAYOUT_OPTIONS[layout].label}`;
    if (!designed) return commit('layout', { layout }, label);
    const confirmed = await confirmReadyMade(collectionId, name, layout);
    if (confirmed !== null) commit('layout', { layout }, label, confirmed);
  };

  return (
    <div className="pages-collection-layout" aria-busy={busy || undefined}>
      <div className="pages-collection-lead">
        <Field label="Layout">
          <select
            className="select sm"
            data-testid={`index-layout-${collectionId}`}
            value={designed ? '' : preset.chosen}
            {...lock('layout')}
            aria-describedby={hint ? hintId : undefined}
            onChange={(e) => void choose(e.target.value as ArchiveLayoutId)}
          >
            {designed && (
              <option value="" disabled>
                Your own design
              </option>
            )}
            {ARCHIVE_LAYOUTS.map((id) => (
              <option key={id} value={id}>
                {ARCHIVE_LAYOUT_OPTIONS[id].label}
              </option>
            ))}
          </select>
        </Field>
        {/* The actions under the choice they act on, and its note under both, so all three read as one. */}
        {actions}
        {hint && (
          <p className="field-hint" id={hintId}>
            {hint}
          </p>
        )}
      </div>
      {!designed && options.columns && (
        <div className="pages-collection-size">
          <Field label="Columns">
            <select
              className="select sm"
              value={String(preset.columns)}
              {...lock('columns')}
              onChange={(e) =>
                commit(
                  'columns',
                  { columns: Number(e.target.value) as ArchiveColumns },
                  `Show ${e.target.value} columns on the ${name} index`
                )
              }
            >
              {ARCHIVE_COLUMNS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
      {!designed && preset.shape && (
        <div className="pages-collection-size">
          <Field label="Image shape">
            <select
              className="select sm"
              value={preset.shape}
              {...lock('shape')}
              onChange={(e) =>
                commit('shape', { imageShape: e.target.value as ArchiveImageShape }, `Change the picture shape on the ${name} index`)
              }
            >
              {ARCHIVE_IMAGE_SHAPES.map((shape) => (
                <option key={shape} value={shape}>
                  {SHAPE_LABEL[shape]}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
      {!designed && !!parts.length && (
        <fieldset className="pages-collection-checks paired">
          <legend>Each entry shows</legend>
          <ul>
            {parts.map((part) => (
              <li key={part}>
                <label>
                  <input
                    type="checkbox"
                    checked={preset.show[part]}
                    {...lock(`show:${part}`)}
                    onChange={(e) =>
                      commit(
                        `show:${part}`,
                        {
                          show: {
                            ...(getState().snapshot?.state.collections[collectionId]?.settings.archivePreset?.show ?? {}),
                            [part]: e.target.checked
                          }
                        },
                        `${e.target.checked ? 'Show' : 'Hide'} ${SHOWN_LABEL[part]} on the ${name} index`
                      )
                    }
                  />
                  <span className="grow">{SHOWN_LABEL[part]}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </div>
  );
}
