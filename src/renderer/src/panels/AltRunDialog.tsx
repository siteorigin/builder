/**
 * Write suggested alt text with AI (#4266): choose the library images with no suggested alt text (all, or some), see how
 * many will be described and by which model before anything is sent, follow the run, and review what it wrote in one
 * place: each picture beside its text, to accept, edit or discard, one by one or all at once, with the uses the text
 * will fill. Applying what is accepted is one change, undone in one step. Closing the dialog leaves the run going.
 */
import { memo, useEffect, useMemo, useState } from 'react';
import { Check, ImageIcon, RotateCcw, Sparkles, X } from 'lucide-react';
import type { DescriberChoice } from '@shared/api';
import type { AssetRecord, ProjectState } from '@shared/types';
import { altFillUses, type AltFillHow } from '@engine/alt-fill';
import { api, applyOps, setState, toast, useStore } from '../store';
import { Facts, Modal } from '../components/ui';
import { Thumb } from '../components/AssetPicture';
import { describeEntryPlace, describePlace } from '../lib/asset-uses';
import { plural } from '../lib/storage';
import { leftWhy, undescribedImages, type AltRunLeft, type AltRunRow } from '../lib/alt-run';
import { altRun, useAltRun } from '../lib/alt-run-app';
import { aiHandoffOffered, isRemoteShell } from '../lib/remote-session';
import { Badge } from './Dialogs';
import './AltRunDialog.css';

const nameOf = (a: AssetRecord | undefined) => a?.name.trim() || 'Untitled image';

const LEFT: Record<AltRunLeft, string> = {
  removed: 'Removed from Assets meanwhile, so nothing is written for it.',
  described: 'Given alt text meanwhile, so it’s left as you have it.',
  changed: 'Its file changed meanwhile, so the text written for it may not fit.'
};

const HOW: Record<Exclude<AltFillHow, 'fill'>, string> = {
  follows: 'shows it already',
  locked: 'locked, so not changed',
  synced: 'synced from its source, so not changed'
};

export function AltRunDialog({ opening, onClose }: { opening: string; onClose: () => void }) {
  const run = useAltRun((r) => r);
  return run ? <Review onClose={onClose} /> : <Setup opening={opening} onClose={onClose} />;
}

/** Before a run: which images, how many, and the model that will describe them. */
function Setup({ opening, onClose }: { opening: string; onClose: () => void }) {
  const assets = useStore((s) => s.snapshot?.state.assets.assets);
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  const images = useMemo(() => undescribedImages(assets ?? {}), [assets]);
  const [choice, setChoice] = useState<DescriberChoice | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    void api.ai.describerChoice().then(
      (c) => live && setChoice(c),
      (e: unknown) => live && setChoice({ ok: false, unavailable: 'no-vision-model', message: e instanceof Error ? e.message : String(e) })
    );
    return () => {
      live = false;
    };
  }, []);
  const ids = choosing ? images.filter((a) => picked.has(a.id)).map((a) => a.id) : images.map((a) => a.id);
  const start = () => {
    if (!choice?.ok || !ids.length) return;
    altRun.start(opening, ids, choice);
  };
  return (
    <Modal
      title="Write suggested alt text"
      icon={<Badge icon={<Sparkles />} />}
      onClose={onClose}
      wide
      describedBy="alt-run-lead"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!choice?.ok || !ids.length} onClick={start}>
            <Sparkles aria-hidden="true" /> {ids.length ? `Describe ${plural(ids.length, 'image', 'images')}` : 'Describe images'}
          </button>
        </>
      }
    >
      <div className="alt-run">
        {!images.length ? (
          <p id="alt-run-lead">Every image in Assets has suggested alt text.</p>
        ) : (
          <>
            <p id="alt-run-lead">
              {images.length === 1
                ? 'One image in Assets has no suggested alt text.'
                : `${images.length} images in Assets have no suggested alt text.`}{' '}
              AI describes each one, and you check what it wrote before anything changes.
            </p>
            <fieldset className="alt-run-scope">
              <legend className="sr-only">Images to describe</legend>
              <label>
                <input type="radio" name="alt-run-scope" checked={!choosing} onChange={() => setChoosing(false)} />{' '}
                {images.length === 1 ? 'That image' : `All ${images.length}`}
              </label>
              {images.length > 1 && (
                <label>
                  <input type="radio" name="alt-run-scope" checked={choosing} onChange={() => setChoosing(true)} /> Choose images
                </label>
              )}
            </fieldset>
            {choosing && (
              <fieldset className="alt-run-pick">
                <legend>
                  Images to describe{' '}
                  <span className="alt-run-count">
                    {ids.length} of {images.length}
                  </span>
                </legend>
                <div className="alt-run-pick-all">
                  <button type="button" className="link-btn" onClick={() => setPicked(new Set(images.map((a) => a.id)))}>
                    Select all
                  </button>
                  <button type="button" className="link-btn" onClick={() => setPicked(new Set())}>
                    Select none
                  </button>
                </div>
                <ul>
                  {images.map((a) => (
                    <li key={a.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={picked.has(a.id)}
                          onChange={(e) =>
                            setPicked((p) => {
                              const next = new Set(p);
                              if (e.target.checked) next.add(a.id);
                              else next.delete(a.id);
                              return next;
                            })
                          }
                        />
                        <span className="alt-run-thumb sm">
                          <Thumb a={a} devUrl={devUrl} />
                        </span>
                        <span className="alt-run-name">{nameOf(a)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            )}
            <p className="alt-run-model" role="status">
              {!choice ? (
                'Checking which model will describe them…'
              ) : choice.ok ? (
                <>
                  Described by <strong>{choice.label}</strong> from {choice.providerName}.{' '}
                  {choice.leaves
                    ? `A small copy of each picture, without its location or camera details, is sent to ${choice.providerName}. Nothing else from the project is.`
                    : 'Pictures stay on this computer.'}
                </>
              ) : (
                <span className="alt-run-problem">{choice.message}</span>
              )}
            </p>
            {choice && !choice.ok && (
              <button className="btn btn-sm" onClick={() => setState({ modal: { kind: 'settings', tab: 'ai' } })}>
                Open AI settings
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

/** A use the accepted text reaches, named as Assets names it, with how it takes the text. */
function useLines(state: ProjectState, assetId: string): Array<{ key: string; text: string; how: AltFillHow }> {
  return altFillUses(state, assetId).flatMap((u) => {
    const label = 'collectionId' in u.place ? describeEntryPlace(state, u.place) : describePlace(state, u.place);
    return label ? [{ key: JSON.stringify(u.place), text: `${label.where}: ${label.what}`, how: u.how }] : [];
  });
}

/** The run under way and its results, to review. */
function Review({ onClose }: { onClose: () => void }) {
  const run = useAltRun((r) => r)!;
  const state = useStore((s) => s.snapshot?.state);
  const aiBusy = useStore((s) => !!s.snapshot?.aiBusy);
  const readOnly = useStore((s) => s.snapshot?.readOnly?.reason ?? null);
  // The project as the review shows it: Apply changes it only as it is here, so no place it doesn't list is filled.
  const revision = useStore((s) => s.snapshot?.revision);
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  const [busy, setBusy] = useState(false);
  const assets = state?.assets.assets ?? {};
  const done = run.rows.filter((r) => r.state.kind !== 'queued' && r.state.kind !== 'working').length;
  const written = run.rows.filter((r) => r.state.kind === 'alt' && !leftWhy(r, assets));
  const failed = run.rows.filter((r) => r.state.kind === 'failed');
  const accepted = altRun.operations().length;
  const undecided = written.filter((r) => r.state.kind === 'alt' && !r.state.decision).length;
  // Accepted, then emptied: neither applied nor discarded, so it is decided only once it has words or is discarded.
  const emptied = written.filter((r) => r.state.kind === 'alt' && r.state.decision === 'accept' && !r.state.draft.trim()).length;
  const apply = async () => {
    const ops = altRun.operations();
    if (!ops.length) return;
    setBusy(true);
    try {
      const results = await applyOps(
        ops,
        ops.length === 1 ? 'Write alt text with AI' : `Write alt text with AI for ${ops.length} images`,
        undefined,
        revision
      );
      if (!results) return;
      altRun.applied(ops, results);
      const left = ops.length - results.filter((r) => r && typeof r.skipped === 'string').length;
      if (left)
        toast(left === 1 ? 'Suggested alt text written for one image.' : `Suggested alt text written for ${left} images.`, 'success');
      const rest = altRun.run?.rows ?? [];
      if (!rest.length) {
        altRun.clear();
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };
  const discardRun = () => {
    altRun.clear();
    onClose();
  };
  // Everything accepted is one change, undone in one step: applied once the run has finished or been cancelled.
  const blocked =
    readOnly ??
    (aiBusy
      ? 'The AI is changing the project. Apply this once it’s done.'
      : run.running
        ? 'Apply what you accept once every image is described, or cancel the run.'
        : undecided
          ? `Accept or discard ${undecided === 1 ? 'the last text' : `the ${undecided} texts left`} first, so everything is applied as one change.`
          : emptied
            ? `Write alt text for ${emptied === 1 ? 'the accepted image left blank' : `the ${emptied} accepted images left blank`}, or discard ${emptied === 1 ? 'it' : 'them'}.`
            : null);
  return (
    <Modal
      title="Write suggested alt text"
      subtitle={`Described by ${run.label ?? run.model}${run.providerName ? ` from ${run.providerName}` : ''}`}
      icon={<Badge icon={<Sparkles />} />}
      onClose={onClose}
      wide
      busy={busy}
      describedBy="alt-run-progress"
      footer={
        <>
          <button className="btn btn-ghost" disabled={busy} onClick={discardRun}>
            {run.running ? 'Stop and discard' : 'Discard results'}
          </button>
          <span className="grow" />
          <button className="btn" disabled={busy} onClick={onClose}>
            Close
          </button>
          <button className="btn btn-primary" disabled={busy || !accepted || !!blocked} onClick={() => void apply()}>
            {busy ? 'Applying…' : accepted ? `Apply ${plural(accepted, 'accepted text', 'accepted texts')}` : 'Apply accepted'}
          </button>
        </>
      }
    >
      <div className="alt-run">
        <div className="alt-run-progress" id="alt-run-progress">
          <span role="status">
            {run.running
              ? `Describing ${done + 1} of ${run.rows.length}…`
              : `Described ${run.rows.filter((r) => r.state.kind === 'alt' || r.state.kind === 'decorative').length} of ${plural(run.rows.length, 'image', 'images')}.`}
          </span>
          {run.running && (
            <>
              <progress max={run.rows.length} value={done} aria-hidden="true" />
              <button className="btn btn-sm" onClick={() => altRun.cancel()}>
                Cancel
              </button>
            </>
          )}
        </div>
        {run.running && <p className="field-hint">You can close this and keep working. Assets shows how far it has got.</p>}
        {run.stopped && (
          <p className="alt-run-problem">
            {run.stopped}{' '}
            <button className="link-btn" disabled={busy} onClick={() => setState({ modal: { kind: 'settings', tab: 'ai' } })}>
              Open AI settings
            </button>
          </p>
        )}
        {blocked && <p className="field-hint">{blocked}</p>}
        {(written.length > 1 || failed.length > 1) && (
          <div className="alt-run-bulk">
            {written.length > 1 && (
              <>
                <button className="btn btn-sm" disabled={busy} onClick={() => altRun.decide('accept')}>
                  <Check aria-hidden="true" /> Accept all
                </button>
                <button className="btn btn-sm" disabled={busy} onClick={() => altRun.decide('discard')}>
                  <X aria-hidden="true" /> Discard all
                </button>
              </>
            )}
            {failed.length > 1 && (
              <button className="btn btn-sm" disabled={busy} onClick={() => altRun.retry()}>
                <RotateCcw aria-hidden="true" /> Retry {failed.length} not described
              </button>
            )}
          </div>
        )}
        <ul className="alt-run-rows" aria-label="Images">
          {run.rows.map((r) => (
            <Row
              key={r.assetId}
              row={r}
              asset={Object.hasOwn(assets, r.assetId) ? assets[r.assetId] : undefined}
              state={state}
              devUrl={devUrl}
              busy={busy}
            />
          ))}
        </ul>
      </div>
    </Modal>
  );
}

const Row = memo(function Row({
  row,
  asset,
  state,
  devUrl,
  busy
}: {
  row: AltRunRow;
  asset: AssetRecord | undefined;
  state: ProjectState | undefined;
  devUrl: string | null;
  busy: boolean;
}) {
  const s = row.state;
  const name = nameOf(asset);
  const left = s.kind === 'left' ? s.why : s.kind === 'alt' && state ? leftWhy(row, state.assets.assets) : null;
  // Only for a text to review, and worked out again only when the project changes, never as the author types.
  const shown = s.kind === 'alt' && !left;
  const uses = useMemo(() => (shown && state ? useLines(state, row.assetId) : []), [shown, state, row.assetId]);
  const fills = uses.filter((u) => u.how === 'fill').length;
  return (
    <li className="alt-run-row" data-state={left ? 'left' : s.kind} data-decision={s.kind === 'alt' ? (s.decision ?? '') : undefined}>
      <span className="alt-run-thumb">
        {asset ? <Thumb a={asset} devUrl={devUrl} /> : <ImageIcon className="asset-noimg" aria-hidden="true" />}
      </span>
      <div className="alt-run-body">
        <span className="alt-run-name">{name}</span>
        {left ? (
          <span className="alt-run-note">
            {LEFT[left]}{' '}
            {left === 'changed' && (
              <button
                className="link-btn"
                disabled={busy}
                aria-label={`Describe ${name} again`}
                onClick={() => altRun.retry([row.assetId])}
              >
                Describe again
              </button>
            )}
          </span>
        ) : s.kind === 'queued' ? (
          <span className="alt-run-note">Waiting</span>
        ) : s.kind === 'working' ? (
          <span className="alt-run-note">Describing…</span>
        ) : s.kind === 'decorative' ? (
          <span className="alt-run-note">
            Looks decorative, so no alt text is set for it. Where it says nothing a visitor needs, mark it decorative where it’s placed.
          </span>
        ) : s.kind === 'failed' ? (
          <span className="alt-run-note alt-run-problem">
            {s.message}{' '}
            <button className="link-btn" disabled={busy} aria-label={`Retry ${name}`} onClick={() => altRun.retry([row.assetId])}>
              Retry
            </button>
          </span>
        ) : s.kind === 'alt' ? (
          <>
            <textarea
              className="textarea"
              rows={2}
              maxLength={300}
              value={s.draft}
              disabled={busy || s.decision === 'discard'}
              aria-label={`Alt text for ${name}`}
              onChange={(e) => altRun.edit(row.assetId, e.target.value)}
            />
            {uses.length > 0 && (
              <div className="alt-run-uses">
                <span className="field-label">
                  {fills ? `Also fills ${plural(fills, 'place', 'places')} with no alt text` : 'Places with no alt text'}
                </span>
                <ul>
                  {uses.map((u) => (
                    <li key={u.key}>
                      <Facts>
                        {u.text}
                        {u.how !== 'fill' && <span className="alt-run-how">{HOW[u.how]}</span>}
                      </Facts>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : null}
      </div>
      {s.kind === 'alt' && !left && (
        <span className="alt-run-acts" role="group" aria-label={`Keep the alt text for ${name}?`}>
          <button
            className="btn btn-sm"
            aria-pressed={s.decision === 'accept'}
            disabled={busy || !s.draft.trim()}
            onClick={() => altRun.decide(s.decision === 'accept' ? null : 'accept', row.assetId)}
          >
            <Check aria-hidden="true" /> {s.decision === 'accept' ? 'Accepted' : 'Accept'}
          </button>
          <button
            className="btn btn-sm btn-ghost"
            aria-pressed={s.decision === 'discard'}
            disabled={busy}
            onClick={() => altRun.decide(s.decision === 'discard' ? null : 'discard', row.assetId)}
          >
            <X aria-hidden="true" /> {s.decision === 'discard' ? 'Discarded' : 'Discard'}
          </button>
        </span>
      )}
    </li>
  );
});

/**
 * Assets' way in (#4266): Write suggested alt text, offered while the library has pictures without any and AI can
 * describe them here (the library's suggestion, which also fills places left blank; a place's own words stay, and Review alt text checks them); while a run is under way or waiting for review, how far it has got, with Review and Cancel.
 * `quiet`: the offer steps aside (while images are being selected, #5984), and only a run under way or waiting shows.
 */
export function AltRunStrip({ quiet = false }: { quiet?: boolean } = {}) {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const offered = useStore((s) => aiHandoffOffered(s) && !isRemoteShell(s) && !s.snapshot?.readOnly);
  const missing = useStore((s) => undescribedImages(s.snapshot?.state.assets.assets ?? {}).length);
  const run = useAltRun((r) => r);
  if (!opening) return null;
  const open = () => setState({ modal: { kind: 'alt-run', opening } });
  if (run) {
    const done = run.rows.filter((r) => r.state.kind !== 'queued' && r.state.kind !== 'working').length;
    const toReview = run.rows.filter((r) => r.state.kind === 'alt').length;
    return (
      <div className="alt-run-strip" data-running={run.running || undefined}>
        <Sparkles aria-hidden="true" />
        <span className="grow" role="status">
          {run.running
            ? `Writing alt text: ${done} of ${plural(run.rows.length, 'image', 'images')} done`
            : toReview
              ? `Alt text for ${plural(toReview, 'image', 'images')} to review`
              : 'Alt text run finished'}
        </span>
        {run.running && run.rows.length > 0 && <progress max={run.rows.length} value={done} aria-hidden="true" />}
        <button className="btn btn-sm" onClick={open}>
          Review
        </button>
        {run.running && (
          <button className="btn btn-sm btn-ghost" onClick={() => altRun.cancel()}>
            Cancel
          </button>
        )}
      </div>
    );
  }
  if (quiet || !offered || !missing) return null;
  return (
    <div className="alt-run-strip">
      <button className="link-btn" onClick={open}>
        <Sparkles aria-hidden="true" />
        Write suggested alt text with AI
      </button>
      {/* The run covers the whole project, whatever the list beside it is narrowed to. */}
      <span className="alt-run-count">
        {missing} in this project {missing === 1 ? 'has' : 'have'} no suggested alt text
      </span>
    </div>
  );
}
