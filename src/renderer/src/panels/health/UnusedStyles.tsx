/**
 * The project's own site styles nothing uses (#5307, token-uses' unusedStyles), listed in Project health for reference:
 * no page, shared part, component, other style or component property links to one, and no CSS the project's documents
 * hold names it (custom CSS, head code, a code component's source; a code file of the project's own is not read). Each
 * can be removed here at once, with an Undo in the dialog's footer, or shown in Site styles. Read-only, a live
 * session's guest, and a project still opening see the list and change nothing. With the design locked (Content mode),
 * Project health lists none.
 */
import { Palette } from 'lucide-react';
import type { TokenDef } from '@shared/types';
import { api, commitOps, getState, setState, trackHistory, useStore } from '../../store';
import { openChangeView } from '../../lib/open-destination';
import { styleName } from '../../lib/edit-label';
import { canSetHealthRules } from './HealthRules';
import { STYLE_NOUNS } from '../CustomTokens';
import { HealthGroup, HealthRow } from './parts';

/** What a removal, or its Undo, said in the dialog's footer: `undo` takes the removal back. */
export type StyleReceipt = (text: string, undo?: () => void) => void;

/**
 * Remove one unused style, which the engine refuses should something have come to use it since. Its Undo takes back
 * that one History step, as a rule change's does: “Undoing…” while it runs (so it is pressed once), then what came of
 * it, the style back or why it couldn't be.
 */
async function removeStyle(t: TokenDef, said: StyleReceipt) {
  const r = await commitOps([{ type: 'token.remove', tokenId: t.id }], `Remove ${styleName(t.label, t.group)}`);
  if (!r?.ok) return;
  const { entryId, workspaceKey } = r;
  if (!workspaceKey || getState().snapshot?.workspaceKey !== workspaceKey) return;
  const undo = entryId
    ? async () => {
        said('Undoing…');
        const res = await trackHistory(() => api.project.undoEntry(entryId, workspaceKey)).catch(() => null);
        if (getState().snapshot?.workspaceKey !== workspaceKey) return;
        said(res?.ok ? `“${t.label}” is back.` : (res?.error?.message ?? 'That change could not be undone.'));
      }
    : undefined;
  said(`Removed “${t.label}”.`, undo && (() => void undo()));
}

export function UnusedStyles({
  styles,
  checking,
  onRemoved
}: {
  styles: TokenDef[];
  /** The project changed since `styles` was worked out: nothing is removed until it is worked out again. */
  checking: boolean;
  /**
   * What a removal did, with its Undo, said in the dialog's footer; `at` is the removed row's place in the list, or -1
   * for what its Undo said.
   */
  onRemoved: (text: string, undo: (() => void) | undefined, at: number) => void;
}) {
  const can = useStore(canSetHealthRules);
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  if (!styles.length) return null;
  const show = (t: TokenDef) => {
    setState({ modal: null });
    openChangeView({ kind: 'siteStyles', section: 'tok-custom', tokenId: t.id }, opening);
  };
  return (
    <HealthGroup
      title="Unused styles"
      count={styles.length}
      tone="quiet"
      anchor="unused-styles"
      note={
        styles.length === 1
          ? 'Nothing on the site uses this style of your own, and no CSS in Site settings or a component names it.'
          : 'Nothing on the site uses these styles of your own, and no CSS in Site settings or a component names them.'
      }
    >
      {styles.map((t, i) => (
        <HealthRow
          key={t.id}
          item={`style:${t.id}`}
          tone="quiet"
          icon={<Palette />}
          actions={
            <>
              <button className="btn btn-sm" onClick={() => show(t)}>
                Show in Site styles
              </button>
              {can && (
                // Held, not disabled, while the project's uses are worked out again: focus stays on it.
                <button
                  className="btn btn-sm"
                  aria-label={`Remove ${t.label}`}
                  aria-disabled={checking || undefined}
                  onClick={() => {
                    if (!checking) void removeStyle(t, (text, undo) => onRemoved(text, undo, undo ? i : -1));
                  }}
                >
                  Remove
                </button>
              )}
            </>
          }
        >
          <strong>{t.label}</strong>
          <span className="health-hint">{`A ${STYLE_NOUNS[t.group] ?? 'style'} nothing uses.`}</span>
        </HealthRow>
      ))}
    </HealthGroup>
  );
}
