/**
 * Design tokens from a file (#5371), in Site styles' Basics beside saved styles. The author chooses a W3C DTCG token
 * file; its colors, font families, spacing and corner sizes and typography are read (shared/dtcg.ts), and the dialog
 * reviews what they change here, as saved styles do, with every token of the file left out and why. Applying is one
 * change (`token.applyPreset`), so one Undo puts the site's styles back.
 */
import { useId, useMemo, useRef, useState } from 'react';
import { FileJson } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { dtcgThemeTokens, readDtcgTokens } from '@shared/dtcg';
import { getTheme } from '@catalogue/index';
import { reviewStylePreset } from '../lib/project-worker/queries/style-preset';
import { sameProject, useProjectAnswer, useShownProject } from '../lib/project-worker/use-answer';
import { api, commitOps, toast, undoAction, useStore } from '../store';
import { Modal } from '../components/ui';
import { PlanReview } from './PresetReview';
import './PersonalStyles.css';

interface Chosen {
  name: string;
  text: string;
  /** Counts the files chosen, so choosing the same file again reviews it afresh. */
  n: number;
}

function TokenImportDialog({
  file,
  state,
  choosing,
  onChoose,
  onClose,
  say
}: {
  file: Chosen;
  state: ProjectState;
  choosing: boolean;
  onChoose: () => void;
  onClose: () => void;
  say: (text: string) => void;
}) {
  const snap = useStore((s) => s.snapshot);
  const [busy, setBusy] = useState(false);
  const uid = useId();
  const shown = useShownProject();
  const themeId = (shown?.state ?? state).site.themeId;
  const packs = shown?.packs ?? 0;
  // Read against the theme the site has now, as the catalogue has it: a path matches its styles, so another theme, or
  // the same one loaded again, reads it again.
  const overrides = (shown?.state ?? state).tokens.overrides;
  const read = useMemo(
    () => readDtcgTokens(file.text, dtcgThemeTokens(getTheme(themeId).tokens, overrides)),
    [file, themeId, packs, overrides]
  );
  const parsed = 'error' in read ? null : read;
  const asked = `${file.n}@${themeId}@${packs}`;
  const [answer, retry] = useProjectAnswer(reviewStylePreset, parsed ? { styles: parsed.styles } : null, asked, shown);
  const current = !!parsed && !!answer && answer.key === asked && sameProject(answer.of, shown);
  const plan = current && answer.value ? answer.value : null;
  const failure = current && answer.failed ? answer.failed : null;
  const revision = current ? answer.of.revision : undefined;
  const readOnly = !!snap?.readOnly;
  const aiBusy = !!snap?.aiBusy;
  // The file's path for each style it brings, so a style this site refuses is said by the token's name too.
  const paths = useMemo(() => new Map(parsed?.mapped.map((m) => [m.id, m.path]) ?? []), [parsed]);
  const apply = async () => {
    if (!parsed || !plan?.changed || revision === undefined) return;
    setBusy(true);
    const r = await commitOps(
      [{ type: 'token.applyPreset', styles: parsed.styles }],
      `Import design tokens from ${file.name}`,
      undefined,
      revision
    );
    setBusy(false);
    if (r?.ok) {
      say(`Design tokens from ${file.name} applied. You can undo this.`);
      toast(`Design tokens from ${file.name} applied.`, 'info', undoAction(r));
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
  // Left out: what the file holds that can't be read, and, once the review is in, what this site refuses.
  const left = parsed && plan ? parsed.skipped.length + plan.skipped.length : null;
  return (
    <Modal title="Import design tokens" icon={<FileJson />} onClose={onClose} busy={busy} wide footer={footer}>
      <div className="ps" data-testid="token-import">
        <p className="ps-note" data-token-import-summary>
          <span className="mono">{file.name}</span>
          {parsed && ` holds ${parsed.tokens} token${parsed.tokens === 1 ? '' : 's'}`}
          {left !== null && `, and ${left} ${left === 1 ? 'is' : 'are'} left out`}
          {parsed && '.'}
        </p>
        {'error' in read && (
          <p className="ps-note" role="alert" data-token-import-error>
            {read.error}
          </p>
        )}
        {parsed && !coming && <p className="ps-note">None of its tokens is one Site styles can take.</p>}
        {parsed && coming > 0 && plan && (
          <PlanReview plan={plan} testId="token-import-review" pathOf={(id) => paths.get(id)}>
            <p className="ps-hint">
              Tokens named like this theme’s styles (such as color.brand or spacing.md) set them; the rest are added as your own styles.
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
    setFile((f) => ({ name: r.name, text: r.text, n: (f?.n ?? 0) + 1 }));
  };
  const close = () => {
    turn.current++;
    setChoosing(false);
    setFile(null);
  };
  return (
    <>
      <button type="button" className="btn btn-sm" disabled={disabled || choosing} onClick={() => void choose()} data-token-import-open>
        <FileJson aria-hidden="true" />
        Import tokens…
      </button>
      {file && <TokenImportDialog file={file} state={state} say={say} choosing={choosing} onChoose={() => void choose()} onClose={close} />}
    </>
  );
}
