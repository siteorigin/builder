import { useState, useRef, useEffect, useId, type ReactNode } from 'react';
import { List, Hash, FilePlus } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { type PendingEdit, useStore, getState, api, toast } from '../../store';
import { isImeComposing } from '../../lib/ime';
import { CutTip } from '../../components/CutTip';
import { Tooltip } from '../../components/Tooltip';
import { DraftInput } from '../../components/ui';
import { isSettling } from '../../lib/pending';
import { planSectionPick } from '@generator/checks';
import { sectionOptions, SECTION_NODE } from '../../lib/sections';
import { type ShellPart } from '@shared/page-shell';
import { libraryDocuments, documentLabels, isLibraryDocument, isLinkedFile } from '../../lib/documents';
import { libraryVideos, videoLabels, isLibraryVideo, videoDetails } from '../../lib/videos';
import { HostedPickButton } from '../media-hosts/HostedPicker';
import { videoAssetId, videoAddress, MAX_FILE_URL } from '@shared/video';
import { libraryAudio, audioName, isLibraryAudio, audioFacts } from '../../lib/audio';
import { isAudioValue, audioUrlProblem } from '@shared/audio';
import { assetArrived } from '../../lib/import-review';

/**
 * Which section of a page a link jumps to: the page's sections by their headings (a section without an ID gets one
 * from its heading when it is chosen), the shared header and footer's IDs, or any ID typed in, which a button beside
 * the list offers (a command is never an option in it). `top` offers the top of the page (no section); without it an
 * empty value asks for a choice.
 */
export function SectionPicker({
  state,
  pageId,
  value,
  onPick,
  label,
  top,
  shared,
  id,
  invalid,
  describedBy,
  onTyping,
  note,
  always
}: {
  state: ProjectState;
  pageId: string | null | undefined;
  value: string;
  onPick: (anchor: string, edit?: PendingEdit) => void;
  label: string;
  top?: boolean;
  shared?: ShellPart;
  id?: string;
  invalid?: boolean;
  describedBy?: string;
  onTyping?: (typing: boolean) => void;
  /** What the saved link does, said under an ID that can't be used, and while typing with `always`. */ note?: string;
  always?: boolean;
}) {
  const [typing, setTypingState] = useState(false);
  const setTyping = (on: boolean) => {
    setTypingState(on);
    onTyping?.(on);
  };
  // A picker that goes while an ID is being typed (another kind of link, another selection) ends the typing it reported.
  const typingReport = useRef(onTyping);
  typingReport.current = onTyping;
  useEffect(() => () => typingReport.current?.(false), []);
  const picker = useRef<HTMLSelectElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  // Only Enter goes back to the list with focus; leaving the field another way lets focus go where it went.
  const byKey = useRef(false);
  // An ID that can't be used stays in its field, with the reason under it, until it is fixed or abandoned with Esc.
  const [problem, setProblem] = useState('');
  const escaping = useRef(false);
  const hintId = useId();
  const noteId = useId();
  const problemId = useId();
  const revision = useStore((s) => s.snapshot?.revision);
  const page = pageId ? state.pages[pageId] : undefined;
  // A shared header or footer link to a section "on this page" shows on every page with that header or footer, so only
  // IDs all of those pages have will work there, and choosing one never gives a section on one page a new ID.
  const { ids, options } = sectionOptions(state, pageId, shared);
  // A section that is gone (or was typed in) stays visible until another is chosen.
  if (value && !options.some((o) => o.value === `#${value}`))
    options.push({ value: `#${value}`, text: ids.has(value) ? `#${value}` : `#${value} (not found)` });
  // Leaving the typed ID (a commit, Escape or a plain blur) goes back to the list.
  const backToList = (refocus: boolean) => {
    setTyping(false);
    setProblem('');
    escaping.current = false;
    if (refocus) requestAnimationFrame(() => picker.current?.focus());
  };
  // Why a typed ID can't be used, or '' when it can. A link to a section on this page needs one; Top of page doesn't.
  const idProblem = (typed: string) => {
    const a = typed.trim().replace(/^#/, '');
    if (!a) return top ? '' : 'Enter a section ID, or press Esc to choose from the list.';
    if (!/^[A-Za-z]/.test(a)) return 'An ID has to start with a letter.';
    if (a.length > 61) return 'That ID is too long: use 61 characters or fewer.';
    const bad = a.match(/[^\w-]/)?.[0];
    return !bad
      ? ''
      : bad === ' '
        ? 'An ID can’t have spaces: use hyphens between words.'
        : `An ID can’t use “${bad}”: use letters, numbers, hyphens or underscores.`;
  };
  if (typing)
    return (
      <span
        ref={box}
        className="insp-link-typing grow"
        // While the project is being left, a refused ID stays in its field, for Keep editing to return to.
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null) || isSettling()) return;
          const enter = byKey.current;
          byKey.current = false;
          if (escaping.current) return;
          // The text as it is left, a retry included: one that can't be used keeps the field open with its reason.
          const typed = box.current?.querySelector('input')?.value ?? '';
          const why = idProblem(typed);
          if (why && enter) {
            // Enter stays in the field to fix it, with the reason under it.
            setProblem(why);
            requestAnimationFrame(() => box.current?.querySelector('input')?.focus());
          } else if (why && typed.trim()) {
            // A click or Tab elsewhere goes there: an ID that can't be used stays in its field with the reason under
            // it, as a typed address does, until it is fixed or abandoned with Esc.
            setProblem(why);
          } else backToList(enter && !why);
        }}
        onKeyDownCapture={(e) => {
          if (isImeComposing(e)) return;
          byKey.current = e.key === 'Enter';
          escaping.current = e.key === 'Escape';
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !isImeComposing(e)) (e.stopPropagation(), backToList(true));
        }}
      >
        <DraftInput
          className="input sm"
          id={id}
          value={value}
          ariaLabel={label}
          aria-describedby={[problem ? problemId : '', problem ? '' : hintId, note && (problem || always) ? noteId : '', describedBy ?? '']
            .filter(Boolean)
            .join(' ')}
          aria-invalid={!!problem || undefined}
          placeholder={top ? 'Empty for the top of the page' : 'pricing'}
          autoFocus
          check={(t) => {
            const why = idProblem(t);
            return why && t.trim() ? { message: why } : null;
          }}
          onProblem={(p) => setProblem(p?.message ?? '')}
          onLive={() => problem && setProblem('')}
          onCommit={(t) => {
            // An ID that can't be used is left in the field: the blur that follows says why and keeps it open.
            if (idProblem(t)) return;
            const a = t.trim().replace(/^#/, '');
            if (a !== value) onPick(a);
          }}
        />
        {/* An ID that can't be used: the reason, then what the saved link does meanwhile, in place of the rule it broke. */}
        {problem ? (
          <span className="field-error" id={problemId} role="alert">
            {problem}
          </span>
        ) : (
          <span className="field-hint" id={hintId}>
            The name after # in the section’s address. Start with a letter, then use letters, numbers, hyphens or underscores.
          </span>
        )}
        {note && (problem || always) && (
          <span className="field-hint" id={noteId}>
            {note}
          </span>
        )}
        <button type="button" className="btn btn-sm btn-ghost insp-link-aside" onClick={() => backToList(true)}>
          <List aria-hidden="true" /> Choose from the list
        </button>
      </span>
    );
  return (
    <span className="insp-link-pair">
      <CutTip text={options.find((o) => o.value === `#${value}`)?.text ?? ''}>
        <select
          ref={picker}
          id={id}
          className="select sm grow"
          value={value ? `#${value}` : ''}
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(e) => {
            const v = e.target.value;
            // A pick from the list holds only for the project it was shown from: an undo in flight could remove the ID.
            if (!v.startsWith(SECTION_NODE))
              return onPick(v.replace(/^#/, ''), v ? { operations: [], expectedRevision: revision } : undefined);
            const plan = page ? planSectionPick(state, page.id, v.slice(SECTION_NODE.length)) : null;
            if (plan) onPick(plan.anchor, { operations: plan.operations, expectedRevision: revision });
          }}
        >
          {top ? (
            <option value="">Top of page</option>
          ) : (
            !value && (
              <option value="" disabled>
                Choose a section…
              </option>
            )
          )}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.text}
            </option>
          ))}
        </select>
      </CutTip>
      {/* A rare way in, so it takes a glyph's width and leaves the section's name the room to be read. */}
      <Tooltip label="Type a section ID">
        <button
          type="button"
          className="btn btn-sm insp-link-id"
          aria-label={`Type an ID for ${label.toLowerCase()}`}
          onClick={() => setTyping(true)}
        >
          <Hash aria-hidden="true" />
        </button>
      </Tooltip>
    </span>
  );
}

/**
 * A link's document: one from the library, or one imported here, which the link then goes to. An import that
 * finishes after the link moved on (another selection, an undo, another project) changes nothing.
 */
export function DocumentPicker({
  state,
  value,
  label,
  importFor,
  onPick,
  details,
  invalid,
  describedBy,
  id,
  onPickAddress
}: {
  state: ProjectState;
  value: string;
  label: string;
  importFor: string;
  onPick: (id: string) => void;
  /** A file on a connected media host, picked by its public address (#4644). */
  onPickAddress?: (url: string) => void;
  details?: ReactNode;
  invalid?: boolean;
  describedBy?: string;
  id?: string;
}) {
  const [importing, setImporting] = useState(false);
  const turn = useRef(0);
  useEffect(() => () => void turn.current++, []);
  useEffect(() => void turn.current++, [value]);
  // A recording or video a link downloads (an imported post's, #3876) is listed with the documents while it is chosen.
  const chosen =
    value && Object.hasOwn(state.assets.assets, value) && isLinkedFile(state.assets.assets[value]) ? state.assets.assets[value] : undefined;
  const library = libraryDocuments(state);
  const docs = chosen && !library.some((d) => d.id === chosen.id) ? [...library, chosen] : library;
  const labels = documentLabels(docs);
  const importOne = async () => {
    if (importing) return;
    const mine = ++turn.current;
    const at = getState();
    const opening = at.snapshot?.workspaceKey;
    const selection = JSON.stringify(at.selection ?? null);
    setImporting(true);
    try {
      const r: { ok: boolean; assetIds: string[]; message?: string; note?: string } = await api.project
        .importAssets(undefined, 'document')
        .catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: `The document couldn’t be added: ${e.message}` }));
      const said = [r.note, r.message].filter(Boolean).join(' ');
      if (said) toast(said, r.message && !r.ok ? 'error' : 'info');
      const id = r.assetIds[0];
      // The new record reaches this window with the next snapshot, which may come after the reply.
      if (!id || !opening || !(await assetArrived(id, opening))) return;
      const now = getState();
      if (mine !== turn.current || now.snapshot?.workspaceKey !== opening || JSON.stringify(now.selection ?? null) !== selection) return;
      if (isLibraryDocument(now.snapshot?.state.assets.assets[id])) onPick(id);
    } finally {
      setImporting(false);
    }
  };
  return (
    <>
      <CutTip text={chosen ? (labels.get(chosen.id) ?? '') : ''}>
        <select
          id={id}
          className="select sm"
          value={chosen ? value : ''}
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(e) => {
            if (!e.target.value) return;
            // A document chosen here wins over an import still on its way.
            turn.current++;
            onPick(e.target.value);
          }}
        >
          {!chosen && (
            <option value="" disabled>
              {value ? 'Missing document' : docs.length ? 'Choose a document…' : 'No documents yet'}
            </option>
          )}
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {labels.get(d.id)}
            </option>
          ))}
        </select>
      </CutTip>
      {details}
      {!docs.length && !value && (
        <p className="insp-link-file">
          Import a PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV or ZIP file for visitors to download.
        </p>
      )}
      {/* Importing links the new document here as well as adding it to Assets, and the button says so. */}
      <button
        type="button"
        className="btn btn-sm insp-link-import"
        disabled={importing}
        aria-label={`Import and link a document for ${importFor}`}
        onClick={() => void importOne()}
      >
        <FilePlus />
        {importing ? 'Importing…' : 'Import and link…'}
      </button>
      {onPickAddress && (
        <HostedPickButton
          kind="document"
          label={label}
          disabled={importing}
          onPick={(url) => {
            // A file picked from a host wins over an import still on its way.
            turn.current++;
            onPickAddress(url);
          }}
        />
      )}
    </>
  );
}

/** The video field's choice of no video, of an address, and of a library video it no longer finds. */
const VIDEO_NONE = '\u0000none';

const VIDEO_ADDRESS = '\u0000address';

const VIDEO_MISSING = '\u0000missing';

/**
 * A video property's video (#1899): one from Assets, one imported here, or the address of one on the web. Choosing
 * one replaces the other, so a value never holds both. An import that finishes after the field moved on (another
 * selection, an undo, another project) changes nothing.
 */
export function VideoEditor({
  value,
  onChange,
  state,
  label,
  id,
  describedBy,
  invalid,
  required
}: {
  value: unknown;
  onChange: (v: unknown) => unknown;
  state: ProjectState;
  label: string;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
}) {
  const videos = libraryVideos(state);
  const labels = videoLabels(videos);
  const assetId = videoAssetId(value);
  const address = videoAddress(value);
  const chosen =
    assetId !== undefined && Object.hasOwn(state.assets.assets, assetId) && isLibraryVideo(state.assets.assets[assetId])
      ? state.assets.assets[assetId]
      : undefined;
  // Moving from a library video to an address waits for the address, as a link's new kind waits for its destination:
  // nothing is saved until one is typed, so a required video is never refused for a moment with none.
  const [addressing, setAddressing] = useState(false);
  useEffect(() => setAddressing(false), [assetId, address]);
  // An optional video with none shows No video; a required one asks for an address until it has a video.
  const typingAddress = addressing || (assetId === undefined && (address !== '' || !!required));
  const [importing, setImporting] = useState(false);
  const turn = useRef(0);
  // The value this field last saved: its arrival (an address saved as the author clicked Import) is no move of the
  // field's, so an import started meanwhile still lands. Any other change of the value wins over the import.
  const saved = useRef<string | null>(null);
  const current = JSON.stringify(assetId !== undefined ? { assetId } : { url: address });
  // The value as last drawn, for a save made later by an import still on its way.
  const latest = useRef(current);
  latest.current = current;
  const commit = (v: { assetId: string } | { url: string }) => {
    // A save of what the field already holds changes nothing, so no arrival is waited for.
    saved.current = JSON.stringify(v) === latest.current ? null : JSON.stringify(v);
    onChange(v);
  };
  useEffect(() => () => void turn.current++, []);
  useEffect(() => {
    // Every change of the value uses the mark up, its own save or not (an undo back to it is not its save).
    const own = saved.current === current;
    saved.current = null;
    if (!own) turn.current++;
  }, [current]);
  const importOne = async () => {
    if (importing) return;
    const mine = ++turn.current;
    const at = getState();
    const opening = at.snapshot?.workspaceKey;
    const selection = JSON.stringify(at.selection ?? null);
    setImporting(true);
    try {
      const r: { ok: boolean; assetIds: string[]; message?: string; note?: string } = await api.project
        .importAssets(undefined, 'video')
        .catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: `The video couldn’t be added: ${e.message}` }));
      const said = [r.note, r.message].filter(Boolean).join(' ');
      if (said) toast(said, r.message && !r.ok ? 'error' : 'info');
      const added = r.assetIds[0];
      // The new record reaches this window with the next snapshot, which may come after the reply.
      if (!added || !opening || !(await assetArrived(added, opening))) return;
      const now = getState();
      if (mine !== turn.current || now.snapshot?.workspaceKey !== opening || JSON.stringify(now.selection ?? null) !== selection) return;
      if (isLibraryVideo(now.snapshot?.state.assets.assets[added])) commit({ assetId: added });
    } finally {
      setImporting(false);
    }
  };
  return (
    <div className="col" style={{ gap: 6 }}>
      <CutTip text={chosen && !typingAddress ? (labels.get(chosen.id) ?? '') : ''}>
        <select
          id={id}
          className="select"
          value={typingAddress ? VIDEO_ADDRESS : assetId === undefined ? VIDEO_NONE : chosen ? assetId : VIDEO_MISSING}
          aria-label={id ? undefined : label}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(e) => {
            // A choice made here wins over an import still on its way.
            turn.current++;
            const v = e.target.value;
            if (v === VIDEO_ADDRESS) setAddressing(true);
            else if (v === VIDEO_NONE) {
              setAddressing(false);
              commit({ url: '' });
            } else if (v !== VIDEO_MISSING) {
              setAddressing(false);
              commit({ assetId: v });
            }
          }}
        >
          {!required && <option value={VIDEO_NONE}>No video</option>}
          <option value={VIDEO_ADDRESS}>An address on the web</option>
          {assetId !== undefined && !chosen && !addressing && (
            <option value={VIDEO_MISSING} disabled>
              Missing video
            </option>
          )}
          {videos.length > 0 && (
            <optgroup label="Videos in Assets">
              {videos.map((v) => (
                <option key={v.id} value={v.id}>
                  {labels.get(v.id)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </CutTip>
      {typingAddress && (
        <DraftInput
          value={address}
          // Typing an address wins over an import still on its way, as choosing a video does.
          onLive={() => void turn.current++}
          // An address of spaces alone, typed over a library video, leaves the video as it is.
          onCommit={(url) => (url.trim() || assetId === undefined ? commit({ url }) : undefined)}
          ariaLabel={`${label} address`}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          placeholder="https://www.youtube.com/watch?v=… or https://…/clip.mp4"
          limit={MAX_FILE_URL}
          quietCount
        />
      )}
      {chosen && !addressing && <p className="insp-link-file">{videoDetails(chosen)}</p>}
      {/* Importing plays the new video here as well as adding it to Assets, and the button says so. */}
      <button
        type="button"
        className="btn btn-sm insp-link-import"
        disabled={importing}
        aria-label={`Import a video for ${label}`}
        onClick={() => void importOne()}
      >
        <FilePlus />
        {importing ? 'Importing…' : 'Import a video…'}
      </button>
      <HostedPickButton
        kind="video"
        label={label}
        disabled={importing}
        onPick={(url) => {
          // A file picked from a host wins over an import still on its way.
          turn.current++;
          setAddressing(false);
          commit({ url });
        }}
      />
    </div>
  );
}

/**
 * The recording an audio property plays (#1945): one from the library, chosen or imported here, or an https://
 * address of one on the web. Choosing one replaces the other; "No recording" clears it. An import that finishes after
 * the field moved on (another selection, another project) changes nothing.
 */
export function AudioEditor({
  value,
  onChange,
  state,
  title,
  id,
  describedBy,
  invalid
}: {
  value: unknown;
  onChange: (v: unknown) => unknown;
  state: ProjectState;
  title: string;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
}) {
  const recordings = libraryAudio(state);
  const labels = documentLabels(recordings, audioName);
  const v = isAudioValue(value) ? value : { url: '' };
  const assetId = 'assetId' in v ? v.assetId : '';
  const chosen =
    assetId && Object.hasOwn(state.assets.assets, assetId) && isLibraryAudio(state.assets.assets[assetId])
      ? state.assets.assets[assetId]
      : undefined;
  const url = 'url' in v ? v.url : '';
  // "Web address" is a choice of its own until an address is typed: an empty one is no recording yet. A recording or
  // an address arriving (an undo, another selection) ends it.
  const [typing, setTyping] = useState(false);
  const valueKey = JSON.stringify(value ?? null);
  useEffect(() => {
    if (assetId || url) setTyping(false);
  }, [valueKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Choosing "Web address" keeps the recording until an address replaces it.
  const mode = typing ? 'url' : assetId ? 'asset' : url ? 'url' : 'none';
  // What is wrong with an address typed here, shown beside the field, which keeps it unsent until it is corrected.
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setProblem(null), [valueKey, mode]);
  const problemId = useId();
  const [importing, setImporting] = useState(false);
  const turn = useRef(0);
  useEffect(() => () => void turn.current++, []);
  useEffect(() => void turn.current++, [valueKey]);
  const importOne = async () => {
    if (importing) return;
    const mine = ++turn.current;
    const at = getState();
    const opening = at.snapshot?.workspaceKey;
    const selection = JSON.stringify(at.selection ?? null);
    setImporting(true);
    try {
      const r: { ok: boolean; assetIds: string[]; message?: string; note?: string } = await api.project
        .importAssets(undefined, 'audio')
        .catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: `The recording couldn’t be added: ${e.message}` }));
      const said = [r.note, r.message].filter(Boolean).join(' ');
      if (said) toast(said, r.message && !r.ok ? 'error' : 'info');
      const added = r.assetIds[0];
      // The new record reaches this window with the next snapshot, which may come after the reply.
      if (!added || !opening || !(await assetArrived(added, opening))) return;
      const now = getState();
      if (mine !== turn.current || now.snapshot?.workspaceKey !== opening || JSON.stringify(now.selection ?? null) !== selection) return;
      if (isLibraryAudio(now.snapshot?.state.assets.assets[added])) onChange({ assetId: added });
    } finally {
      setImporting(false);
    }
  };
  return (
    <div className="insp-audio">
      <select
        id={id}
        className="select sm"
        value={mode === 'asset' ? (chosen ? assetId : 'missing') : mode}
        aria-label={id ? undefined : title}
        aria-invalid={invalid || !!problem || undefined}
        aria-describedby={[describedBy, problem ? problemId : ''].filter(Boolean).join(' ') || undefined}
        onChange={(e) => {
          const next = e.target.value;
          turn.current++;
          if (next === 'none') {
            setTyping(false);
            if (assetId || url) onChange({ url: '' });
          } else if (next === 'url') setTyping(true);
          else if (next !== 'missing') {
            setTyping(false);
            if (next !== assetId) onChange({ assetId: next });
          }
        }}
      >
        <option value="none">No recording</option>
        {mode === 'asset' && !chosen && (
          <option value="missing" disabled>
            Missing recording
          </option>
        )}
        {recordings.length > 0 && (
          <optgroup label="From Assets">
            {recordings.map((a) => (
              <option key={a.id} value={a.id}>
                {labels.get(a.id)}
              </option>
            ))}
          </optgroup>
        )}
        <option value="url">Web address…</option>
      </select>
      {chosen && mode === 'asset' && <p className="insp-link-file">{audioFacts(chosen)}</p>}
      {mode === 'url' && (
        <DraftInput
          className="input sm"
          value={url}
          ariaLabel={`${title} address`}
          placeholder="https://…/episode.mp3"
          // Typing here wins over an import still on its way.
          onLive={() => void turn.current++}
          onCommit={(t) => {
            const next = t.replace(/\s+/g, ' ').trim();
            const wrong = audioUrlProblem(next);
            setProblem(wrong);
            if (wrong) return false;
            if (next !== url) onChange({ url: next });
          }}
        />
      )}
      {problem && (
        <div className="field-error" id={problemId} role="alert">
          {problem}
        </div>
      )}
      {!recordings.length && mode === 'none' && (
        <p className="insp-link-file">Import an MP3, M4A, Ogg, Opus or WAV recording, or paste the https:// address of one.</p>
      )}
      {/* Importing plays the new recording here as well as adding it to Assets, and the button says so. */}
      <button
        type="button"
        className="btn btn-sm insp-link-import"
        disabled={importing}
        aria-label={`Import a recording for ${title}`}
        onClick={() => void importOne()}
      >
        <FilePlus />
        {importing ? 'Importing…' : 'Import recording…'}
      </button>
      <HostedPickButton
        kind="audio"
        label={title}
        disabled={importing}
        onPick={(next) => {
          turn.current++;
          setTyping(false);
          setProblem(null);
          if (next !== url) onChange({ url: next });
        }}
      />
    </div>
  );
}
