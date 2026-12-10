/**
 * The project's own site styles nothing uses (#5307, token-uses' unusedStyles), listed in Project health for reference:
 * no page, shared part, component, other style or component property links to one, and no CSS names it. Each can be
 * removed here at once, which changes nothing the site shows, with an Undo in the dialog's footer; or shown in Site
 * styles. Read-only, a live session's guest, and a project still opening see the list and change nothing. With the
 * design locked (Content mode), Project health lists none.
 */
import { Palette } from 'lucide-react';
import type { TokenDef } from '@shared/types';
import { commitOps, setState, undoAction, useStore } from '../../store';
import { openChangeView } from '../../lib/open-destination';
import { canSetHealthRules } from './HealthRules';
import { STYLE_NOUNS } from '../CustomTokens';
import { HealthGroup, HealthRow } from './parts';

/** What a removal, or its Undo, said in the dialog's footer: `undo` takes the removal back. */
export type StyleReceipt = (text: string, undo?: () => void) => void;

/**
 * Remove one unused style, which the engine refuses should something have come to use it since. Its Undo is the app's
 * own (undoAction: a conflict offers History, and what came back is shown), and once pressed the receipt goes.
 */
async function removeStyle(t: TokenDef, said: StyleReceipt, pressed: () => void) {
  const r = await commitOps([{ type: 'token.remove', tokenId: t.id }], `Remove ${t.label}`);
  if (!r?.ok) return;
  const undo = undoAction(r)?.run;
  said(
    `Removed “${t.label}”.`,
    undo
      ? () => {
          pressed();
          undo();
        }
      : undefined
  );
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
   * when its Undo is pressed, which takes the receipt away.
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
          ? 'Nothing on the site uses this style of your own, and no CSS names it. Removing it changes nothing on the site.'
          : 'Nothing on the site uses these styles of your own, and no CSS names them. Removing one changes nothing on the site.'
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
                    if (!checking)
                      void removeStyle(
                        t,
                        (text, undo) => onRemoved(text, undo, i),
                        () => onRemoved('', undefined, -1)
                      );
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
