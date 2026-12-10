/**
 * Saved styles (#5312): the personal style library, in Site styles' Basics. The author saves this site's styles under
 * a name, kept on this computer for every project, and applies saved styles to the site open now after reviewing what
 * they change here: the styles that take new values, their own styles added (and under which name, when the site
 * already has one by it), the site-wide choices, and what this site can't take and why. Applying is one change, so one
 * Undo puts the site's styles back.
 */
import { useEffect, useId, useState } from 'react';
import { CircleAlert, Library } from 'lucide-react';
import type { ProjectState, TokenValue } from '@shared/types';
import type { SavedStyle } from '@shared/style-preset';
import type { PresetChange, PresetPlan, PresetSetting } from '@engine/style-preset';
import { reviewStylePreset } from '../lib/project-worker/queries/style-preset';
import { sameProject, useProjectAnswer, useShownProject } from '../lib/project-worker/use-answer';
import { FONT_DISPLAY_CHOICES } from '@shared/fonts';
import { projectDisplayName } from '@shared/project-name';
import { getTheme } from '@catalogue/index';
import { api, commitOps, toast, undoAction, useStore } from '../store';
import { libraryChanged } from '../lib/saved-components';
import { isRemoteShell } from '../lib/remote-session';
import { Facts, Modal } from '../components/ui';
import { describe as describeMotion } from './SiteMotion';
import './PersonalStyles.css';

const PALETTES: Record<string, string> = {
  single: 'One palette',
  system: 'A dark palette that follows the device',
  toggle: 'A dark palette with a Light/Dark switch'
};

/** A style's value as the review says it: a text style by its font and size, a link by the style it follows. */
function valueText(v: TokenValue | null): string | null {
  if (v === null) return null;
  if (typeof v === 'string') return v;
  if ('token' in v) return v.token;
  const family = String(v.family ?? '')
    .split(',')[0]
    .replace(/["']/g, '')
    .trim();
  return `${family || 'Inherited font'}, ${v.size}, weight ${v.weight}`;
}

function Value({ v, color }: { v: TokenValue | null; color: boolean }) {
  const text = valueText(v);
  if (text === null) return <span className="ps-none">none</span>;
  return (
    <>
      {color && <span className="ps-swatch" style={{ background: text }} aria-hidden="true" />}
      <span className="mono">{text}</span>
    </>
  );
}

function ChangeRow({ change }: { change: PresetChange }) {
  return (
    <li className="ps-row" data-preset-change={`${change.scheme}:${change.id}`}>
      <span className="ps-name">
        {change.label}
        {change.scheme === 'dark' && <span className="badge">Dark</span>}
      </span>
      <span className="ps-values">
        <Value v={change.before} color={change.group === 'color'} />
        <span aria-label="becomes"> → </span>
        <Value v={change.after} color={change.group === 'color'} />
      </span>
    </li>
  );
}

function settingRow(s: PresetSetting) {
  if (s.kind === 'colorScheme')
    return {
      key: 'scheme',
      name: 'Palettes',
      before: PALETTES[s.before ?? 'single'],
      after: PALETTES[s.after ?? 'single']
    };
  if (s.kind === 'motion')
    return {
      key: 'motion',
      name: 'Motion',
      before: s.before ? describeMotion(s.before) : 'The theme’s',
      after: s.after ? describeMotion(s.after) : 'The theme’s'
    };
  return {
    key: `font:${s.family}`,
    name: `${s.family} loading`,
    before: FONT_DISPLAY_CHOICES[s.before as keyof typeof FONT_DISPLAY_CHOICES]?.label ?? s.before,
    after: FONT_DISPLAY_CHOICES[s.after as keyof typeof FONT_DISPLAY_CHOICES]?.label ?? s.after
  };
}

/** What applying `style` to the site does, as the review lists it. */
function Review({ style, plan, theme }: { style: SavedStyle; plan: PresetPlan; theme: { id: string; name: string } }) {
  const uid = useId();
  const changes = plan.changes;
  return (
    <div className="ps-review" data-testid="saved-style-review">
      {style.theme.id !== theme.id && (
        <p className="ps-note">
          Saved from a site on {style.theme.name}. The styles {theme.name} has too take their saved values, and the rest are left out.
        </p>
      )}
      {!plan.changed && (
        <p className="ps-note" role="status">
          {plan.skipped.length
            ? 'Nothing to apply: this site already has the styles it can take, and the rest are left out.'
            : 'Nothing to apply: this site already has these styles.'}
        </p>
      )}
      {changes.length > 0 && (
        <section aria-labelledby={`${uid}-changes`}>
          <h3 id={`${uid}-changes`}>Styles that change</h3>
          <ul className="ps-list">
            {changes.map((c) => (
              <ChangeRow key={`${c.scheme}:${c.id}`} change={c} />
            ))}
          </ul>
        </section>
      )}
      {plan.added.length > 0 && (
        <section aria-labelledby={`${uid}-added`}>
          <h3 id={`${uid}-added`}>Your styles added</h3>
          <ul className="ps-list">
            {plan.added.map((a) => (
              <li key={a.id} className="ps-row" data-preset-added={a.id}>
                <span className="ps-name">
                  {a.label}
                  {a.savedAs && <span className="ps-why">as a new style beside this site’s own</span>}
                </span>
                <span className="ps-values">
                  <Value v={a.value} color={a.group === 'color'} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.settings.length > 0 && (
        <section aria-labelledby={`${uid}-settings`}>
          <h3 id={`${uid}-settings`}>Site-wide choices</h3>
          <ul className="ps-list">
            {plan.settings.map(settingRow).map((r) => (
              <li key={r.key} className="ps-row" data-preset-setting={r.key}>
                <span className="ps-name">{r.name}</span>
                <span className="ps-values">
                  {r.before}
                  <span aria-label="becomes"> → </span>
                  {r.after}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.reused.length > 0 && <p className="ps-note">Already here, as saved: {plan.reused.map((r) => `“${r.label}”`).join(', ')}.</p>}
      {plan.skipped.length > 0 && (
        <section aria-labelledby={`${uid}-skipped`}>
          <h3 id={`${uid}-skipped`}>Left out</h3>
          <ul className="ps-list">
            {plan.skipped.map((s) => (
              <li key={`${s.scheme ?? 'light'}:${s.id}`} className="ps-row ps-skipped" data-preset-skipped={s.id}>
                <span className="ps-name">
                  {s.label}
                  {s.scheme === 'dark' && <span className="badge">Dark</span>}
                </span>
                <span className="ps-why">{s.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** One saved style in the library's list: chosen to review it, renamed or removed in place. */
function LibraryRow({
  style,
  chosen,
  onChoose,
  disabled
}: {
  style: SavedStyle;
  chosen: boolean;
  onChoose: () => void;
  disabled: boolean;
}) {
  const [mode, setMode] = useState<'show' | 'rename' | 'remove'>('show');
  const [name, setName] = useState(style.name);
  const [busy, setBusy] = useState(false);
  const rename = async () => {
    setBusy(true);
    const r = await api.project.renameSavedStyle(style.id, name).catch((e: Error) => ({ ok: false, message: e.message, name: undefined }));
    setBusy(false);
    if (!r.ok) return toast(r.message ?? 'They couldn’t be renamed.', 'error');
    libraryChanged();
    setMode('show');
  };
  const remove = async () => {
    setBusy(true);
    const r = await api.project.removeSavedStyle(style.id).catch((e: Error) => e);
    setBusy(false);
    libraryChanged();
    if (r instanceof Error) toast(`${style.name} couldn’t be removed from your library: ${r.message}`, 'error');
    else toast(r === 'removed' ? `Removed ${style.name} from your library.` : `${style.name} was no longer in your library.`, 'info');
  };
  if (mode === 'rename')
    return (
      <li className="ps-item">
        <form
          className="ps-rename"
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
        >
          <input
            className="input"
            aria-label={`New name for ${style.name}`}
            value={name}
            maxLength={60}
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !name.trim()}>
            Rename
          </button>
          <button type="button" className="btn btn-sm" onClick={() => (setMode('show'), setName(style.name))}>
            Cancel
          </button>
        </form>
      </li>
    );
  return (
    <li className={chosen ? 'ps-item ps-chosen' : 'ps-item'} data-saved-style={style.name}>
      <button type="button" className="ps-pick" aria-pressed={chosen} onClick={onChoose}>
        <span className="ps-item-name">{style.name}</span>
        <Facts className="ps-item-facts">
          {style.from ? `From ${style.from}` : ''}
          {style.theme.name}
          {new Date(style.savedAt).toLocaleDateString()}
        </Facts>
      </button>
      {mode === 'remove' ? (
        <span className="ps-actions">
          <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void remove()}>
            Remove from library
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setMode('show')}>
            Keep
          </button>
        </span>
      ) : (
        <span className="ps-actions">
          <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => setMode('rename')}>
            Rename
          </button>
          <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => setMode('remove')}>
            Remove
          </button>
        </span>
      )}
    </li>
  );
}

function SavedStylesDialog({ state, onClose, say }: { state: ProjectState; onClose: () => void; say: (text: string) => void }) {
  const snap = useStore((s) => s.snapshot);
  const libraryVersion = useStore((s) => s.libraryVersion);
  const [list, setList] = useState<SavedStyle[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [name, setName] = useState(() => projectDisplayName(state));
  const [busy, setBusy] = useState(false);
  const uid = useId();
  useEffect(() => {
    let live = true;
    api.project.savedStyles().then(
      (l) => {
        if (!live) return;
        setList(l);
        setFailed(null);
      },
      (e: Error) => live && setFailed(e.message)
    );
    return () => {
      live = false;
    };
  }, [libraryVersion]);
  const style = list?.find((s) => s.id === chosen) ?? null;
  // Worked out by the project worker again whenever the site changes, so what the review says is what Apply does to the
  // site as it is: Apply waits for the answer for the project shown, and commits at the revision it was worked out for.
  const shown = useShownProject();
  // Saving over a saved style keeps its ID: the time it was saved says which contents the review is of.
  const asked = style ? `${style.id}@${style.savedAt}` : '';
  const [answer, retry] = useProjectAnswer(reviewStylePreset, style ? { styles: style.styles } : null, asked, shown);
  const current = !!style && !!answer && answer.key === asked && sameProject(answer.of, shown);
  const plan = current && answer.value ? answer.value : null;
  const failure = current && answer.failed ? answer.failed : null;
  const revision = current ? answer.of.revision : undefined;
  const readOnly = !!snap?.readOnly;
  const aiBusy = !!snap?.aiBusy;
  const theme = getTheme(state.site.themeId);
  const save = async () => {
    const opening = snap?.workspaceKey;
    if (!opening) return;
    setBusy(true);
    const r = await api.project.saveStyleToLibrary(name, opening).catch((e: Error) => ({ ok: false, message: e.message }) as const);
    setBusy(false);
    if (!r.ok) return toast(r.message ?? 'The styles were not saved to your library.', 'error');
    // Saved over one in the list: its old copy is gone until the list comes back, so nothing applies it from there.
    if (r.replaced) {
      setList((l) => l && l.filter((s) => s.id !== r.id));
      setChosen((c) => (c === r.id ? null : c));
    }
    libraryChanged();
    const text = `${r.replaced ? 'Updated' : 'Saved'} ${r.name} in your library. Any project can apply them from Site styles.`;
    say(text);
    toast(text, 'info');
  };
  const apply = async () => {
    if (!style || !plan?.changed || revision === undefined) return;
    setBusy(true);
    const r = await commitOps([{ type: 'token.applyPreset', styles: style.styles }], `Apply the ${style.name} styles`, undefined, revision);
    setBusy(false);
    if (r?.ok) {
      say(`${style.name} applied. You can undo this.`);
      toast(`${style.name} applied.`, 'info', undoAction(r));
      onClose();
    }
  };
  const footer = (
    <>
      <button type="button" className="btn" onClick={onClose}>
        Close
      </button>
      <button
        type="button"
        className="btn btn-primary"
        disabled={!style || !plan?.changed || busy || readOnly || aiBusy}
        onClick={() => void apply()}
        data-saved-style-apply
      >
        {busy ? 'Applying…' : style ? `Apply ${style.name}` : 'Apply'}
      </button>
    </>
  );
  return (
    <Modal title="Saved styles" icon={<Library />} onClose={onClose} busy={busy} wide footer={footer}>
      <div className="ps" data-testid="saved-styles">
        <form
          className="ps-save"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label htmlFor={`${uid}-name`}>Save this site’s styles to your library as</label>
          <div className="ps-save-row">
            <input
              id={`${uid}-name`}
              className="input"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              data-saved-style-name
            />
            <button type="submit" className="btn" disabled={busy || readOnly || !name.trim()} data-saved-style-save>
              Save
            </button>
          </div>
          <p className="ps-hint">
            Keeps the colors, fonts, text styles, spacing and your own styles you changed, with the dark palette, motion and font loading.
            Saving under a name already there replaces those.
          </p>
        </form>
        <section className="ps-library" aria-labelledby={`${uid}-library`}>
          <h3 id={`${uid}-library`}>In your library</h3>
          {failed ? (
            <p className="ps-note" role="alert">
              <CircleAlert aria-hidden="true" /> Your library couldn’t be read: {failed}
            </p>
          ) : !list ? null : !list.length ? (
            <p className="ps-note">No saved styles yet. Save this site’s styles to apply them in your other projects.</p>
          ) : (
            <ul className="ps-items">
              {list.map((s) => (
                <LibraryRow key={s.id} style={s} chosen={s.id === chosen} onChoose={() => setChosen(s.id)} disabled={busy} />
              ))}
            </ul>
          )}
        </section>
        {style && plan && <Review style={style} plan={plan} theme={theme} />}
        {style && !plan && !failure && (
          <p className="ps-note" role="status">
            Working out what {style.name} changes here…
          </p>
        )}
        {style && failure && (
          <p className="ps-note" role="alert">
            What {style.name} changes here couldn’t be worked out: {failure}{' '}
            <button type="button" className="btn btn-sm" onClick={retry}>
              Try again
            </button>
          </p>
        )}
      </div>
    </Modal>
  );
}

/** The Basics line that opens the library. */
export function PersonalStyles({ state, say, disabled }: { state: ProjectState; say: (text: string) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  // The library is this computer's: a guest in a live session edits the host's project, whose styles it never takes.
  const guest = useStore(isRemoteShell);
  if (guest) return null;
  return (
    <div className="ps-entry">
      <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => setOpen(true)} data-saved-styles-open>
        <Library aria-hidden="true" />
        Saved styles…
      </button>
      <span className="ps-hint">Save these styles for your other projects, or apply ones you saved.</span>
      {open && <SavedStylesDialog state={state} say={say} onClose={() => setOpen(false)} />}
    </div>
  );
}
