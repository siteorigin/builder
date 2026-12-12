/**
 * The author's own color schemes in Site styles' Style variations (#5601): the site's colors kept under a name in the
 * personal style library (the one Saved styles lists, #5312), and shown as cards beside the theme's variations on every
 * project on that theme. Here: the list of them for a theme, and the dialogs that add one, rename it, update it from the
 * site's colors now, or remove it. Choosing one is the grid's (SiteStyles StyleVariations).
 */
import { useEffect, useId, useState } from 'react';
import { Palette } from 'lucide-react';
import { isColorScheme, SAVED_STYLE_NAME_MAX, type SavedColorScheme } from '@shared/style-preset';
import { api, getState, toast, useStore } from '../store';
import { libraryChanged } from '../lib/saved-components';
import { Modal } from '../components/ui';

/**
 * The color schemes of the personal library saved on theme `themeId`, listed again after every change to the library:
 * null until they are, and while `off` (a live session's guest, whose library is not the host's).
 */
export function useColorSchemes(themeId: string, off: boolean): SavedColorScheme[] | null {
  const libraryVersion = useStore((s) => s.libraryVersion);
  const [listed, setListed] = useState<{ theme: string; list: SavedColorScheme[] } | null>(null);
  useEffect(() => {
    if (off) return;
    let live = true;
    Promise.resolve(api.project.savedStyles()).then(
      (all) =>
        live &&
        setListed({
          theme: themeId,
          list: (Array.isArray(all) ? all : []).filter((s): s is SavedColorScheme => isColorScheme(s) && s.theme.id === themeId)
        }),
      () => live && setListed({ theme: themeId, list: [] })
    );
    return () => {
      live = false;
    };
  }, [themeId, off, libraryVersion]);
  return off || listed?.theme !== themeId ? null : listed.list;
}

/** What a scheme dialog does: add one from the site's colors, or rename, update or remove one. */
export type SchemeAction = { kind: 'add' } | { kind: 'rename' | 'update' | 'remove'; scheme: SavedColorScheme };

/** The words of each dialog: its title, its button and what it does. */
const TITLE = { add: 'Add a color scheme', rename: 'Rename color scheme', update: 'Update color scheme', remove: 'Remove color scheme' };

export function SchemeDialog({
  action,
  opening,
  themeName,
  colors,
  defaultName,
  onClose,
  say
}: {
  action: SchemeAction;
  /** The project open now, whose colors are kept. */
  opening: string;
  themeName: string;
  /** The site's colors now, as the cards show them. */
  colors: string[];
  defaultName: string;
  onClose: () => void;
  say: (text: string) => void;
}) {
  const uid = useId();
  const scheme = action.kind === 'add' ? null : action.scheme;
  const named = action.kind === 'add' || action.kind === 'rename';
  const [name, setName] = useState(scheme?.name ?? defaultName);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const done = (text: string) => {
    libraryChanged();
    say(text);
    toast(text, 'info');
    onClose();
  };
  const fail = (message: string) => {
    setBusy(false);
    setProblem(message);
  };
  const run = async () => {
    setBusy(true);
    setProblem(null);
    // The colors the dialog shows are the project's at this revision: main keeps them only while it is still there.
    const revision = getState().snapshot?.revision ?? -1;
    try {
      if (action.kind === 'add') {
        const r = await api.project.saveColorSchemeToLibrary(name, opening, revision);
        if (!r.ok) return fail(r.message ?? 'The color scheme was not saved.');
        return done(`Added ${r.name} to Style variations. Every project on ${themeName} can use it.`);
      }
      const s = action.scheme;
      if (action.kind === 'rename') {
        const r = await api.project.renameSavedStyle(s.id, name);
        if (!r.ok) return fail(r.message ?? 'The color scheme was not renamed.');
        return done(`Renamed ${s.name} to ${r.name}.`);
      }
      if (action.kind === 'update') {
        const r = await api.project.updateSavedColorScheme(s.id, opening, revision);
        if (!r.ok) return fail(r.message ?? 'The color scheme was not updated.');
        return done(`Updated ${s.name} with this site’s colors.`);
      }
      const r = await api.project.removeSavedStyle(s.id);
      return done(r === 'removed' ? `Removed ${s.name} from your library.` : `${s.name} was no longer in your library.`);
    } catch (e) {
      fail((e as Error).message);
    }
  };
  const verb =
    action.kind === 'add'
      ? 'Add scheme'
      : action.kind === 'rename'
        ? 'Rename'
        : action.kind === 'update'
          ? `Update ${scheme!.name}`
          : 'Remove';
  const footer = (
    <>
      {/* A change on its way finishes, and closes the dialog, before another can be asked for. */}
      <button type="button" className="btn" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button
        type="submit"
        form={`${uid}-form`}
        className={action.kind === 'remove' ? 'btn btn-danger' : 'btn btn-primary'}
        disabled={busy || (named && !name.trim())}
        data-scheme-confirm
      >
        {verb}
      </button>
    </>
  );
  return (
    <Modal title={TITLE[action.kind]} icon={<Palette />} onClose={onClose} busy={busy} footer={footer}>
      <form
        id={`${uid}-form`}
        className="ss-scheme-form"
        data-testid="color-scheme-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        {action.kind !== 'rename' && action.kind !== 'remove' && (
          <span className="ss-variation-dots ss-scheme-colors" aria-hidden="true">
            {colors.map((c, i) => (
              <span key={i} style={{ background: c }} />
            ))}
          </span>
        )}
        {named && (
          <>
            <label htmlFor={`${uid}-name`}>{action.kind === 'add' ? 'Name' : `New name for ${scheme!.name}`}</label>
            <input
              id={`${uid}-name`}
              className="input"
              value={name}
              maxLength={SAVED_STYLE_NAME_MAX}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              data-scheme-name
            />
          </>
        )}
        <p className="ss-scheme-hint">
          {action.kind === 'add'
            ? `Keeps this site’s colors as they are now, as a scheme of your own beside ${themeName}’s variations. It’s saved in your style library on this computer, so every project on ${themeName} offers it, and Saved styles lists it too. Fonts, spacing and the dark palette are left as they are.`
            : action.kind === 'rename'
              ? 'Every project on this computer shows the new name.'
              : action.kind === 'update'
                ? `${scheme!.name} takes this site’s colors as they are now. Projects already using it keep their colors until it’s chosen again.`
                : `${scheme!.name} leaves your library and the Style variations of every project. This site keeps its colors.`}
        </p>
        {problem && (
          <p className="ss-scheme-problem" role="alert">
            {problem}
          </p>
        )}
      </form>
    </Modal>
  );
}
