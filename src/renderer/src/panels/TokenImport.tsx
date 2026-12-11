/**
 * Design tokens from a file (#5371), in Site styles' Basics beside saved styles. The author chooses a W3C DTCG token
 * file (with a companion dark file, #5372) or a saved Figma variables export (#5375, where they pick a collection, its
 * mode, and a mode for the dark palette); its colors, font families, spacing and corner sizes and typography are read
 * (shared/dtcg.ts, shared/figma-variables.ts), and the dialog reviews what they change here, as saved styles do, with
 * every token of the file left out and why. Applying is one change (`token.applyPreset`), so one Undo puts the site's
 * styles back.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { FileJson } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { DTCG_MAX_TEXT, dtcgThemeTokens, readDtcgRoot, type DtcgDark } from '@shared/dtcg';
import { figmaChoice, importFigmaVariables, type FigmaChoice, type FigmaVariables } from '@shared/figma-variables';
import { readTokenSource } from '@shared/token-file';
import { colorSchemeMode } from '@shared/color-scheme';
import { siteTheme } from '@catalogue/index';
import { reviewStylePreset } from '../lib/project-worker/queries/style-preset';
import { sameProject, useProjectAnswer, useShownProject } from '../lib/project-worker/use-answer';
import { api, commitOps, getState, setState, toast, undoAction, useStore } from '../store';
import { Modal } from '../components/ui';
import { PlanReview } from './PresetReview';
import './PersonalStyles.css';

interface Chosen {
  name: string;
  text: string;
  /** Its size on disk. */
  bytes: number;
  /** Counts the files chosen, so choosing the same file again reviews it afresh. */
  n: number;
  /** A companion file of the dark mode's colors, by the same token paths (#5372). */
  dark?: { name: string; text: string };
}

function TokenImportDialog({
  file,
  state,
  choosing,
  onChoose,
  onChooseDark,
  onRemoveDark,
  onDropDark,
  onClose,
  say
}: {
  file: Chosen;
  state: ProjectState;
  choosing: boolean;
  onChoose: () => void;
  onChooseDark: () => void;
  onRemoveDark: () => void;
  /** Lets a companion dark file go without reviewing afresh. */
  onDropDark: () => void;
  onClose: () => void;
  say: (text: string) => void;
}) {
  const snap = useStore((s) => s.snapshot);
  const [busy, setBusy] = useState(false);
  const uid = useId();
  const shown = useShownProject();
  const themeId = (shown?.state ?? state).site.themeId;
  const release = (shown?.state ?? state).themeLock?.theme;
  const packs = shown?.packs ?? 0;
  // The file's JSON, parsed once (a companion dark file aside): a Figma export, then, is read again for each collection
  // and mode picked.
  const { text, bytes } = file;
  const source = useMemo(() => readTokenSource(text, bytes), [text, bytes]);
  const figma = 'kind' in source && source.kind === 'figma' ? source.figma : null;
  // A Figma export, whether or not the import can take it.
  const isFigma = 'kind' in source ? source.kind === 'figma' : !!source.figma;
  // The collection and modes picked, for this file: another file (or the same one chosen again) starts afresh.
  const [picked, setPicked] = useState<(Partial<FigmaChoice> & { n: number }) | null>(null);
  const choice = figma ? figmaChoice(figma, picked?.n === file.n ? picked : {}) : null;
  const pick = (want: Partial<FigmaChoice>) => setPicked({ ...choice, ...want, n: file.n });
  // A Figma export's dark palette is one of its modes: a dark file kept from a DTCG file chosen before is let go, so it
  // can't pair unseen with the next DTCG file chosen.
  const strayDark = isFigma && !!file.dark;
  useEffect(() => {
    if (strayDark) onDropDark();
  }, [strayDark, onDropDark]);
  const collectionId = choice?.collectionId;
  const modeId = choice?.modeId;
  const darkModeId = choice?.darkModeId ?? null;
  // Read against the theme the site has now, as the catalogue has it: a path matches its styles, so another theme, or
  // the same one loaded again, reads it again.
  const overrides = (shown?.state ?? state).tokens.overrides;
  // A site that already has a dark palette keeps the way visitors get it; otherwise they follow their device.
  const siteMode = colorSchemeMode((shown?.state ?? state).tokens);
  const darkMode = siteMode === 'toggle' ? 'toggle' : 'system';
  const read = useMemo(() => {
    if ('error' in source) return source;
    // The release the site adopted (#5351): its tokens are the ones a path can override.
    const theme = dtcgThemeTokens(siteTheme(shown?.state ?? state).tokens, overrides);
    if (source.kind === 'dtcg') return readDtcgRoot(source.root, theme, file.dark ? { text: file.dark.text, mode: darkMode } : undefined);
    return collectionId && modeId
      ? importFigmaVariables(source.figma, { collectionId, modeId, darkModeId }, theme, darkMode)
      : { error: 'The file has no variable collections to import.' };
  }, [source, file.dark, collectionId, modeId, darkModeId, themeId, release, packs, overrides, darkMode]);
  const parsed = 'error' in read ? null : read;
  // Everything the styles reviewed were read from: an answer to another file or pick is not this one's.
  const asked = JSON.stringify([file.n, themeId, packs, collectionId ?? null, modeId ?? null, darkModeId]);
  const [answer, retry] = useProjectAnswer(reviewStylePreset, parsed ? { styles: parsed.styles } : null, asked, shown);
  const current = !!parsed && !!answer && answer.key === asked && sameProject(answer.of, shown);
  const plan = current && answer.value ? answer.value : null;
  const failure = current && answer.failed ? answer.failed : null;
  const revision = current ? answer.of.revision : undefined;
  const readOnly = !!snap?.readOnly;
  const aiBusy = !!snap?.aiBusy;
  // The file's path for each style it brings, so a style this site refuses is said by the token's name too.
  const paths = useMemo(() => new Map(parsed?.mapped.map((m) => [m.id, m.path]) ?? []), [parsed]);
  const what = figma ? 'Figma variables' : 'Design tokens';
  const apply = async () => {
    if (!answer || !current || !plan?.changed || revision === undefined) return;
    setBusy(true);
    // The styles the review was worked out for, at the revision it read.
    const r = await commitOps(
      [{ type: 'token.applyPreset', styles: answer.input.styles }],
      `Import ${figma ? 'Figma variables' : 'design tokens'} from ${file.name}`,
      undefined,
      revision
    );
    setBusy(false);
    if (r?.ok) {
      say(`${what} from ${file.name} applied. You can undo this.`);
      toast(`${what} from ${file.name} applied.`, 'info', undoAction(r));
      onClose();
    }
  };
  const footer = (
    <>
      <button type="button" className="btn" disabled={busy} onClick={onClose}>
        Close
      </button>
      <button type="button" className="btn" disabled={busy || choosing || readOnly} onClick={onChoose} data-token-import-choose>
        Choose another file…
      </button>
      {/* A Figma export's dark palette is one of its modes, picked above, never a second file. */}
      {isFigma ? null : file.dark ? (
        <button type="button" className="btn" disabled={busy || choosing} onClick={onRemoveDark} data-token-import-dark-remove>
          Remove dark file
        </button>
      ) : (
        <button type="button" className="btn" disabled={busy || choosing || readOnly} onClick={onChooseDark} data-token-import-dark>
          Add dark file…
        </button>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={!plan?.changed || busy || choosing || readOnly || aiBusy}
        onClick={() => void apply()}
        data-token-import-apply
      >
        {busy ? 'Applying…' : 'Apply tokens'}
      </button>
    </>
  );
  const coming = parsed?.mapped.length ?? 0;
  const unit = figma ? 'variable' : 'token';
  return (
    <Modal title="Import design tokens" icon={<FileJson />} onClose={onClose} busy={busy} wide footer={footer}>
      <div className="ps" data-testid="token-import">
        <p className="ps-note" data-token-import-summary>
          <span className="mono">{file.name}</span>
          {parsed && `: ${parsed.tokens} ${unit}${parsed.tokens === 1 ? '' : 's'} read, ${coming} of them for Site styles.`}
        </p>
        {figma && choice && <FigmaPicker figma={figma} choice={choice} disabled={busy} onPick={pick} />}
        {'error' in read && (
          <p className="ps-note" role="alert" data-token-import-error>
            {read.error}
          </p>
        )}
        {parsed?.dark && <DarkReport dark={parsed.dark} name={file.dark?.name ?? ''} />}
        {parsed && !coming && <p className="ps-note">None of its tokens is one Site styles can take.</p>}
        {parsed && coming > 0 && plan && (
          <PlanReview plan={plan} testId="token-import-review" pathOf={(id) => paths.get(id)}>
            <p className="ps-hint">
              {figma
                ? 'Variables named like this theme’s styles (such as color/brand or spacing/md) set them; the rest are added as your own styles.'
                : 'Tokens named like this theme’s styles (such as color.brand or spacing.md) set them; the rest are added as your own styles.'}
            </p>
          </PlanReview>
        )}
        {parsed && coming > 0 && !plan && !failure && (
          <p className="ps-note" role="status">
            Working out what these tokens change here…
          </p>
        )}
        {failure && (
          <p className="ps-note" role="alert">
            What these tokens change here couldn’t be worked out: {failure}{' '}
            <button type="button" className="btn btn-sm" onClick={retry}>
              Try again
            </button>
          </p>
        )}
        {parsed && parsed.skipped.length > 0 && (
          <section aria-labelledby={`${uid}-file-skipped`}>
            <h3 id={`${uid}-file-skipped`}>Not read from the file</h3>
            <ul className="ps-list">
              {parsed.skipped.map((s, i) => (
                <li key={`${s.path}:${i}`} className="ps-row ps-skipped" data-token-import-skipped={s.path}>
                  <span className="ps-name mono">{s.path}</span>
                  <span className="ps-why">{s.reason}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Modal>
  );
}

/** The collection of a Figma export to import, its mode for the site's styles, and a mode for the dark palette. */
function FigmaPicker({
  figma,
  choice,
  disabled,
  onPick
}: {
  figma: FigmaVariables;
  choice: FigmaChoice;
  disabled: boolean;
  onPick: (want: Partial<FigmaChoice>) => void;
}) {
  const uid = useId();
  const collection = figma.collections.find((c) => c.id === choice.collectionId)!;
  return (
    <div className="ps-pick" data-token-import-figma>
      <div className="ps-pick-row">
        <label className="ps-pick-field" htmlFor={`${uid}-collection`}>
          <span className="field-label">Collection</span>
          <select
            id={`${uid}-collection`}
            className="select"
            value={collection.id}
            disabled={disabled || figma.collections.length < 2}
            onChange={(e) => onPick({ collectionId: e.target.value, modeId: undefined, darkModeId: null })}
            data-token-import-collection
          >
            {figma.collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.variables} variable{c.variables === 1 ? '' : 's'})
              </option>
            ))}
          </select>
        </label>
        <label className="ps-pick-field" htmlFor={`${uid}-mode`}>
          <span className="field-label">Mode</span>
          <select
            id={`${uid}-mode`}
            className="select"
            value={choice.modeId}
            disabled={disabled || collection.modes.length < 2}
            onChange={(e) =>
              onPick({ modeId: e.target.value, darkModeId: choice.darkModeId === e.target.value ? null : choice.darkModeId })
            }
            data-token-import-mode
          >
            {collection.modes.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label className="ps-pick-field" htmlFor={`${uid}-dark`}>
          <span className="field-label">Dark palette</span>
          <select
            id={`${uid}-dark`}
            className="select"
            value={choice.darkModeId ?? ''}
            disabled={disabled || collection.modes.length < 2}
            onChange={(e) => onPick({ darkModeId: e.target.value || null })}
            data-token-import-dark-mode
          >
            <option value="">None</option>
            {collection.modes
              .filter((m) => m.id !== choice.modeId)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      {choice.darkModeId && <p className="ps-hint">Each color brought in takes its value in this mode in the site’s dark palette.</p>}
      {figma.excluded.map((x, i) => (
        <p key={`${x.name}:${i}`} className="ps-hint" data-token-import-excluded={x.name}>
          “{x.name}” isn’t offered. {x.reason}
        </p>
      ))}
    </div>
  );
}

/** What the companion dark file set, and the dark colors that matched no light color. */
function DarkReport({ dark, name }: { dark: DtcgDark; name: string }) {
  return (
    <section data-token-import-dark-report>
      <p className="ps-note" role={dark.error ? 'alert' : undefined}>
        <span className="mono">{name}</span>
        {dark.error
          ? `: ${dark.error}`
          : `: ${dark.matched.length} dark color${dark.matched.length === 1 ? '' : 's'} matched a light color${dark.skipped.length ? `, ${dark.skipped.length} left out` : ''}.`}
      </p>
      {dark.skipped.length > 0 && (
        <ul className="ps-list">
          {dark.skipped.map((s, i) => (
            <li key={`${s.path}:${i}`} className="ps-row ps-skipped" data-token-import-dark-skipped={s.path}>
              <span className="ps-name mono">{s.path}</span>
              <span className="ps-why">{s.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The Basics button that chooses a tokens file and opens its review. */
export function TokenImport({ state, say, disabled }: { state: ProjectState; say: (text: string) => void; disabled: boolean }) {
  const [file, setFile] = useState<Chosen | null>(null);
  const [choosing, setChoosing] = useState(false);
  // Each choice, and each close, takes the next number: a file read after the dialog closed, or after another choice
  // began, opens nothing.
  const turn = useRef(0);
  const choose = async () => {
    const mine = ++turn.current;
    setChoosing(true);
    const r = await api.dialogs.chooseTokenFile().catch((e: Error) => ({ ok: false as const, message: e.message }));
    if (mine !== turn.current) return;
    setChoosing(false);
    if (!r.ok) {
      if (r.message) toast(r.message, 'error');
      return;
    }
    setFile((f) => ({ name: r.name, text: r.text, bytes: r.bytes, n: (f?.n ?? 0) + 1, dark: f?.dark }));
  };
  const chooseDark = async () => {
    const mine = ++turn.current;
    setChoosing(true);
    const r = await api.dialogs.chooseTokenFile().catch((e: Error) => ({ ok: false as const, message: e.message }));
    if (mine !== turn.current) return;
    setChoosing(false);
    if (!r.ok) {
      if (r.message) toast(r.message, 'error');
      return;
    }
    // A Figma export's dark palette is one of its own modes, picked in the dialog: as a dark file it would match nothing.
    const kind = readTokenSource(r.text, r.bytes);
    if ('kind' in kind ? kind.kind === 'figma' : kind.figma) {
      toast(`${r.name} is a Figma variables export: import it on its own, and pick its dark mode there.`, 'error');
      return;
    }
    // A dark file is a DTCG file, held to its limit as the file is on disk.
    if (r.bytes > DTCG_MAX_TEXT) {
      toast(`${r.name} is larger than ${DTCG_MAX_TEXT / 1_000_000} MB, more than a design tokens file holds.`, 'error');
      return;
    }
    setFile((f) => (f ? { ...f, n: f.n + 1, dark: { name: r.name, text: r.text } } : f));
  };
  const close = () => {
    turn.current++;
    setChoosing(false);
    setFile(null);
  };
  // Import tokens asked for from Import or the command menu (#5458): its file is chosen once Site styles shows it.
  const ask = useStore((s) => (s.toolRequest?.tool === 'tokens' ? s.toolRequest : null));
  useEffect(() => {
    if (!ask) return;
    setState({ toolRequest: null });
    if (ask.opening === getState().snapshot?.workspaceKey && !disabled && !choosing) void choose();
  }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <button type="button" className="btn btn-sm" disabled={disabled || choosing} onClick={() => void choose()} data-token-import-open>
        <FileJson aria-hidden="true" />
        Import tokens…
      </button>
      {file && (
        <TokenImportDialog
          file={file}
          state={state}
          say={say}
          choosing={choosing}
          onChoose={() => void choose()}
          onChooseDark={() => void chooseDark()}
          onRemoveDark={() => setFile((f) => (f ? { name: f.name, text: f.text, bytes: f.bytes, n: f.n + 1 } : f))}
          onDropDark={() => setFile((f) => (f?.dark ? { name: f.name, text: f.text, bytes: f.bytes, n: f.n } : f))}
          onClose={close}
        />
      )}
    </>
  );
}
