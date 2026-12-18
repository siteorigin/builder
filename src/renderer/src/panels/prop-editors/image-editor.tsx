import { type ReactNode, useContext, useId, useMemo, useRef, useState, useEffect } from 'react';
import { ImageOff, Image as ImageIcon, TriangleAlert, ImagePlus, Upload } from 'lucide-react';
import type { ProjectState, ImageValue } from '@shared/types';
import { copiesWrong } from '@shared/api';
import { libraryAlt } from '@shared/asset-alt';
import { useStore, api, markCarriedAlt, type PendingEdit } from '../../store';
import { isCarried } from '../../lib/carried-alts';
import { contentMode } from '../../lib/content-mode';
import { Tooltip } from '../../components/Tooltip';
import { useLockedFields, useFieldHome, InfoTip, Field, DraftInput, SwitchRow } from '../../components/ui';
import { TEXT_LIMITS } from '@shared/text-limits';
import { announcementText } from '../../lib/announce';
import { EMPTY_FRAME_NOTE, LEAVES_FRAME, leavesEmptyFrame, placedImageField } from '../../lib/empty-frame';
import { importAndPlace, showAsset } from '../../lib/place';
import { AssetImage } from '../../components/AssetImage';
import { fitFor } from '../../components/AssetPicture';
import type { PictureStandIn } from '../../lib/sharing';
import { missingKey } from '../ImagesPicker';
import { chosen, labels } from './asset-labels';
import { MOVE_PENDING_MS, type FieldAction } from './shared';
import { ImageBrowser } from './image-browser';
import { StockPhotoDialog } from '../StockPhotoDialog';
import { isRemoteShell } from '../../lib/remote-session';
import { ImagePlaceContext, ImagePlaceItem, useAltWriter } from '../../components/AltWriter';

/**
 * A site-level image that carries no description: the browser tab icon (shown square) or the picture shown when
 * the site is shared (shown at the 1.91:1 shape link previews crop it to), and a post's featured image.
 */
export type PlainImage = 'favicon' | 'social' | 'logo' | 'featured' | 'portrait';

/** The picker for a site image: the image editor's thumbnail, search, import and keyboard grid, with None as Remove. */
export function SiteImageField({
  value,
  onChange,
  state,
  title,
  plain,
  describedBy,
  blank
}: {
  value: string | null | undefined;
  onChange: (assetId: string | null) => void;
  state: ProjectState;
  title: string;
  plain: PlainImage;
  /** The ID of its guidance, read with the card's name. */ describedBy?: string;
  /** What the frame shows while there is no picture (a person's initials), in place of the image glyph. */ blank?: ReactNode;
}) {
  return (
    <ImageEditor
      value={{ assetId: value ?? null, alt: '' }}
      onChange={(v) => onChange(v.assetId ?? null)}
      state={state}
      title={title}
      plain={plain}
      describedBy={describedBy}
      blank={blank}
    />
  );
}

/** A description written with AI is its own undo step, whatever was typed in the field a moment before. */
const OWN_STEP: PendingEdit = { operations: [], separate: true };

/**
 * Image editor: one card holding the picture, its description and whether it is decorative. `title` puts the
 * field's name inside the card (like the other field groups); a standalone image passes none. `picture` makes it a
 * picture and nothing else, with no description to write and never decorative (a page's sharing image; see
 * PictureStandIn). Change opens the library in a popover over the Inspector (as the icon picker does), so the fields
 * under the card stay where they are while a picture is chosen; an image file dropped on the card or the popover is
 * imported and used. The rule the pickers share: a tall grid that commits on one click opens in a popover (icons, one
 * image); a short list (a page) or a choice that is reviewed before it is added (a gallery's images) opens in the flow.
 */
export function ImageEditor({
  value,
  onChange,
  state,
  title,
  plain,
  picture,
  mark,
  info,
  describedBy,
  copyOnly,
  action,
  undescribed,
  blank
}: {
  value: ImageValue;
  /** `edit`: a change that is its own undo step (a description written with AI), never joined to the field's last edit. */
  onChange: (v: ImageValue, edit?: PendingEdit) => void;
  state: ProjectState;
  title?: string;
  plain?: PlainImage;
  picture?: PictureStandIn;
  /** Said after the title (that the component requires a picture). */ mark?: ReactNode;
  /** The picture's explanation, behind an info button beside the title (see InfoTip). */ info?: ReactNode;
  describedBy?: string;
  /** For a live session's copy editor (#1318): a picture already set is replaced from the library and described, and nothing more. */ copyOnly?: boolean;
  /** A way from the card to where its picture is framed (a section's Style on the part that shows it, #4219). */ action?: FieldAction;
  /**
   * Why a picture in this field needs no description (a header's logo beside the site name, #4081): said in place of
   * the description and the Decorative switch while the card shows a picture, since they change nothing there, and no
   * picture chosen here asks to check a description it kept. Both keep their values for when it does need one.
   */
  undescribed?: string;
  /** What the frame shows while there is no picture, in place of the image glyph: a person's initials (a portrait). */
  blank?: ReactNode;
}) {
  const runtime = useStore((s) => s.runtime);
  // Locked (a copy editor's editing paused): nothing is chosen, and the description is read-only.
  const locked = useLockedFields();
  // A copy editor replaces a picture set already and never adds one where there is none: that changes the layout.
  const choosable =
    !locked &&
    (!copyOnly ||
      !!(value?.assetId && Object.hasOwn(state.assets.assets, value.assetId) && state.assets.assets[value.assetId].kind === 'image'));
  // The project as this editor shows it: an import checks its placement against it.
  const snapshot = useStore((s) => s.snapshot);
  const guest = useStore(isRemoteShell);
  const altId = useId();
  const titleId = useId();
  // Where this image sits in the project, so a description refused for being too long waits for it there.
  const home = useFieldHome();
  const v = value ?? { assetId: null, alt: '' };
  // Only what the library has as an image is shown: a saved ID that names a document or font is said to be not an
  // image, and one that is no record at all is an image that is gone.
  const named = v.assetId && Object.hasOwn(state.assets.assets, v.assetId) ? state.assets.assets[v.assetId] : null;
  const asset = named?.kind === 'image' && typeof named.file === 'string' && named.file ? named : null;
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  // A description saved on leaving its field, and the value shown then (#1393). Leaving the description for the
  // Decorative switch, or Remove, saves it, and that change is made before the save comes back from the project: until
  // the value shown moves on (the save came back, or something else changed the image), changes build on it.
  const saving = useRef<{ alt: string; from: ImageValue; field?: string } | null>(null);
  if (saving.current && (!sameImage(saving.current.from, v) || saving.current.field !== home?.key)) saving.current = null;
  // A change of picture made from here (another chosen, imported or removed, marked decorative or not) drops a
  // description being written or offered: it was of the picture as it was, and the change may still be on its way.
  const dropAi = useRef(() => {});
  const send = (next: ImageValue, edit?: PendingEdit) => {
    dropAi.current();
    onChange(next, edit);
  };
  // The value as it is now, for work that finishes later (an import) and for each change made from here.
  const latest = useRef(v);
  latest.current = saving.current ? { ...v, alt: saving.current.alt } : v;
  // As the placement last said, for a choice that finishes later (an import).
  const whyFor = useRef(undescribed);
  whyFor.current = undescribed;
  // The same, as this render has it: what a description typed from here is saved onto. The field may save it with the
  // callback it had when typing began (the AI ran meanwhile), and then it must be saved onto the image shown then.
  const shownNow = latest.current;
  // The value shown when the description began to be typed. Its save is checked against where typing began, and held
  // when the image changed since (another window replaced it): then nothing builds on it (see commitDraft).
  const typedOn = useRef<ImageValue | null>(null);
  // A description carried over from the previous image may no longer be true; say so until it is checked or edited.
  // The mark is kept with the project's workspace by field, picture and words, so it outlives this editor (a list item
  // closed and opened again) and the opening (#6482), and belongs to the one field it was raised in.
  const project = snapshot?.workspaceKey;
  const field = home?.key ?? '';
  const carried = useStore((s) => isCarried(s.carriedAlts, field, v));
  // Said once when a pick keeps the old description, since the note appears away from where focus goes.
  const [carriedSaid, setCarriedSaid] = useState({ text: '', count: 0 });
  const sayCarried = (of: ImageValue) => {
    // A picture is chosen whenever a description is carried, so a field whose picture needs none says nothing of it.
    if (!of.decorative && !whyFor.current)
      setCarriedSaid(
        (s) => announcementText('The alt text was kept from the previous image. Check it still describes this one.', s.count) ?? s
      );
  };
  const setCarried = (on: boolean, of: ImageValue = latest.current) => {
    // A site image carries no description, and must never clear the flag another field has for the same picture.
    if (plain) return;
    if (on && !isCarried(useStore.getState().carriedAlts, field, of)) sayCarried(of);
    markCarriedAlt(field, of, on, project);
  };
  const pick = (id: string, suggestion?: string) => {
    const cur = latest.current;
    if (id === cur.assetId) return;
    // A picture with no description to carry over: only the choice is written.
    if (picture) return onChange({ assetId: id, alt: '' });
    const next = chosen(state, cur, id, suggestion);
    setCarried(next.carried, next.value);
    send(next.value);
  };
  const [browsing, setBrowsing] = useState(false);
  // Locked meanwhile (editing paused): the library closes, and stays closed when editing resumes.
  useEffect(() => {
    if (!choosable) setBrowsing(false);
  }, [choosable]);
  const [over, setOver] = useState(false);
  const [importing, setImporting] = useState(false);
  // Stock photos (#5205), opened from the image browser, for the project it was opened in.
  const [stock, setStock] = useState<string | null>(null);
  const browseId = useId();
  const card = useRef<HTMLDivElement>(null);
  const chooseBtn = useRef<HTMLButtonElement>(null);
  const browser = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const closeBrowser = (focus = true) => {
    setBrowsing(false);
    if (focus) requestAnimationFrame(() => chooseBtn.current?.focus());
  };
  /**
   * Import through the file picker (no paths) or dropped files, then use the first image that arrived. The image
   * goes to this field as it was when the import began, through the change handler it had then, even if the author
   * has moved to another section meanwhile; a change made to the field since (another image, a description, the
   * section removed) wins, and the image is kept in Assets with a note saying so (see importAndPlace).
   */
  const importAndPick = async (paths?: string[]) => {
    if (importing) return;
    setImporting(true);
    const start = latest.current;
    const write = send;
    let carry: { on: boolean; value: ImageValue } | null = null;
    // Where focus may come back to the chooser from: the image browser this closes, the chooser, or nowhere.
    const fromChooser = () => {
      const at = document.activeElement;
      return !at || at === document.body || at === chooseBtn.current || !!browser.current?.contains(at);
    };
    try {
      const r = await importAndPlace({
        paths,
        base: snapshot,
        // On screen: mounted, and not in a dock tab that is hidden (AI, Site styles) or a closed disclosure (a post's
        // details), which can still give an offset parent.
        shown: () =>
          alive.current &&
          !!chooseBtn.current?.isConnected &&
          chooseBtn.current.offsetParent !== null &&
          chooseBtn.current.checkVisibility(),
        holds: (a) => a.id === start.assetId,
        place: (a) => {
          // The same picture again: the field is checked, not written.
          if (a.id === start.assetId) return write(start);
          if (picture) return write({ assetId: a.id, alt: '' });
          const next = chosen(state, start, a.id, a.altSuggestion);
          carry = { on: next.carried, value: next.value };
          write(next.value);
          // A card no longer shown cannot know the placement's settings now (the name may have been turned off since),
          // so it still asks.
          if (next.carried && !start.decorative && !(alive.current && whyFor.current)) return 'Check its description still fits.';
        }
      });
      const placed = carry as { on: boolean; value: ImageValue } | null;
      // Marked once it is placed, for the field and opening the import began in, even when this card has closed
      // meanwhile: the check is the placement's, and is asked again wherever it is shown next. A placement refused
      // (the field changed meanwhile) marks nothing.
      if (r.kind === 'placed' && placed && !plain) markCarriedAlt(field, placed.value, placed.on, project);
      if (r.kind !== 'placed' || !alive.current) return;
      if (placed?.on && !plain) sayCarried(placed.value);
      // Never from a field the author has moved to meanwhile, the description included; checked again when the
      // browser has closed, in case focus moved in between.
      const refocus = fromChooser();
      closeBrowser(false);
      if (refocus) requestAnimationFrame(() => alive.current && fromChooser() && chooseBtn.current?.focus());
    } finally {
      if (alive.current) setImporting(false);
    }
  };
  const isFileDrag = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  // The popover is drawn over the Inspector but is part of this card: drags over it reach these handlers too.
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!over) setOver(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      const to = e.relatedTarget as Node | null;
      if (!e.currentTarget.contains(to) && !browser.current?.contains(to)) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      setOver(false);
      const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
      if (paths.length) void importAndPick(paths);
    }
  };
  // Until there is an image (or something already set about it), the chooser is the only thing to do.
  const details = !plain && !picture && (!!asset || !!v.alt || !!v.decorative);
  // Why the picture shown needs no description, said in place of the description and the switch.
  const why = details && asset ? undescribed : undefined;
  // An image the field still names but Assets no longer has: said, and removable, rather than shown as empty.
  const gone = !!v.assetId && !asset;
  // The image a picture with none of its own stands for, while the library still has it.
  const fallback =
    picture &&
    !v.assetId &&
    picture.inherited &&
    Object.hasOwn(state.assets.assets, picture.inherited) &&
    state.assets.assets[picture.inherited].kind === 'image'
      ? state.assets.assets[picture.inherited]
      : null;
  const shownAsset = asset ?? fallback;
  // Files gone from the project folder while Assets still has the picture: the original (nothing to show), or only
  // some of its smaller copies (the picture still shows, and the site would lose sizes).
  const damage = shownAsset ? snapshot?.missingAssets.find((m) => m.assetId === shownAsset.id) : undefined;
  const fileGone = !!damage?.original;
  const copiesDamaged = !!damage && copiesWrong(damage) === 'damaged';
  const status = gone
    ? named
      ? 'Not an image'
      : 'Missing'
    : damage
      ? fileGone
        ? 'Missing'
        : damage.originalProblem
          ? `Original ${damage.originalProblem}`
          : copiesDamaged
            ? 'Copy damaged'
            : 'Copy missing'
      : null;
  const statusNote = gone
    ? named
      ? 'Choose an image instead.'
      : 'Choose another image, or remove it.'
    : damage
      ? fileGone
        ? 'Its file is not in the project folder.'
        : damage.originalProblem
          ? `Its original file is ${damage.originalProblem} in the project folder.`
          : copiesDamaged
            ? 'Some of its smaller copies are damaged in the project folder.'
            : 'Some of its smaller copies are not in the project folder.'
      : null;
  // Write with AI beside the description (#4268), where the field knows its placement: not for a decorative picture,
  // one whose description says nothing here, or a field that can't be changed (locked, a live session's copy editor).
  const place = useContext(ImagePlaceContext);
  const item = useContext(ImagePlaceItem);
  // Whether the section's design keeps this picture's place without one, so Remove leaves an empty frame on the page.
  const placedOn = place?.at?.owner;
  const placedNode = place?.at?.nodeId;
  const frame = useMemo(() => {
    const at = !plain && !picture && placedOn && placedNode ? placedImageField(field, placedOn, placedNode) : null;
    return !!at && leavesEmptyFrame(state, placedOn!, placedNode!, at);
  }, [state, field, plain, picture, placedOn, placedNode]);
  const frameNote = frame && !v.assetId;
  // Said before Remove only where it goes through: a required picture stays, and so does one shown in Content mode.
  const leavesFrame = frame && !mark && !contentMode(snapshot);
  const altAi = useAltWriter({
    now: () => {
      const cur = latest.current;
      const assets = useStore.getState().snapshot?.state.assets.assets ?? state.assets.assets;
      const a = cur.assetId && Object.hasOwn(assets, cur.assetId) ? assets[cur.assetId] : undefined;
      return {
        assetId: cur.assetId,
        hash: a?.hash,
        // Where an empty description publishes the library's, that is the text already there.
        alt: cur.alt.trim() || (place?.inheritsLibraryAlt ? libraryAlt(a) : ''),
        decorative: !!cur.decorative,
        typing: !!typedOn.current
      };
    },
    write: (alt) => {
      setCarried(false);
      onChange({ ...latest.current, alt }, OWN_STEP);
    },
    decorate: () => onChange({ ...latest.current, decorative: true }, OWN_STEP),
    request: () => place?.request(item) ?? null,
    field: `${field}\u0000${v.assetId ?? ''}\u0000${asset?.hash ?? ''}`,
    name: title ? `${title} alt text` : 'Alt text',
    hidden: !place || !details || !asset || !!why || !!v.decorative || locked || !!copyOnly
  });
  dropAi.current = altAi.drop;
  // Remove takes its own button away: focus that was on it goes to the chooser once the image is gone.
  const removedAt = useRef(0);
  useEffect(() => {
    if (asset || v.assetId || !removedAt.current) return;
    const recent = Date.now() - removedAt.current < MOVE_PENDING_MS;
    removedAt.current = 0;
    const at = document.activeElement;
    if (recent && (!at || at === document.body)) chooseBtn.current?.focus();
  }, [asset, v.assetId]);
  const thing = title ? title.toLowerCase() : 'image';
  // A portrait is of a person: a photo, chosen or not, and the library's name for its file says nothing about them.
  const portrait = plain === 'portrait';
  const emptyName = picture?.none ?? (portrait ? 'No photo chosen' : 'No image chosen');
  const name = shownAsset
    ? (labels(state, shownAsset.id) ?? shownAsset.name)
    : gone
      ? named
        ? named.name
        : 'Removed from Assets'
      : emptyName;
  // An ordinary empty picture is the placeholder and Choose image on one line: the empty name is still read with the
  // button, but drawn it only repeats what the placeholder shows. A favicon, logo, social or background picture says
  // its own empty name, and a copy editor, which has no button to add one, keeps the words.
  const bare = !shownAsset && !gone && !plain && !picture && !copyOnly;
  return (
    <>
      <div
        ref={card}
        className={`insp-image${over ? ' drop-over' : ''}${plain ? ` plain-${plain}` : ''}${shownAsset ? ' filled' : ''}`}
        role={title ? 'group' : undefined}
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={
          title
            ? [describedBy ?? '', info ? `${titleId}-info` : '', why ? `${titleId}-why` : ''].filter(Boolean).join(' ') || undefined
            : undefined
        }
        onKeyDown={(e) => {
          if (e.key === 'Escape' && browsing && !e.defaultPrevented) (e.stopPropagation(), closeBrowser());
        }}
        {...(copyOnly ? {} : dropProps)}
      >
        {title &&
          (info ? (
            // Beside the title, not in it: the title names the group.
            <div className="field-head">
              <div className="insp-group-title" id={titleId}>
                {title}
                {mark}
              </div>
              <InfoTip label={title}>{info}</InfoTip>
              <span id={`${titleId}-info`} hidden>
                {info}
              </span>
            </div>
          ) : (
            <div className="insp-group-title" id={titleId}>
              {title}
              {mark}
            </div>
          ))}
        <span className="sr-only" role="status">
          {carriedSaid.text}
        </span>
        <div className="insp-image-top">
          {/* A second way to open the library for a pointer; the button beside it is the one keyboard stop. */}
          <div
            className={`insp-image-thumb${shownAsset && !fileGone ? '' : blank && !gone && !fileGone ? ' blank' : ' empty'}`}
            data-testid={plain ? `${plain}-preview` : undefined}
            aria-hidden="true"
            onClick={() => !importing && choosable && (browsing ? closeBrowser() : setBrowsing(true))}
          >
            {shownAsset && devUrl && !fileGone ? (
              <AssetImage
                key={missingKey(snapshot, shownAsset.id)}
                asset={shownAsset}
                devUrl={devUrl}
                cover={!fitFor(shownAsset).contain}
                className={fitFor(shownAsset).contain ? 'contain' : undefined}
                alt=""
              />
            ) : gone || fileGone ? (
              <ImageOff />
            ) : (
              (blank ?? <ImageIcon />)
            )}
          </div>
          <div className="insp-image-body">
            <span
              className={`insp-image-name${shownAsset || gone ? '' : ' none'}${bare || (portrait && !gone) ? ' sr-only' : ''}`}
              id={`${titleId}-now`}
            >
              {name}
            </span>
            {/* Whose image this is, when it is not the field's own. */}
            {fallback && <span className="faint insp-note">{picture!.from}</span>}
            {status && (
              <span className="insp-image-state" id={`${titleId}-state`}>
                <span className="insp-pick-gone">
                  <TriangleAlert aria-hidden="true" /> {status}
                </span>
                <span className="insp-image-state-note">{statusNote}</span>
                {damage && snapshot && (
                  <button type="button" className="link-btn" onClick={() => showAsset(snapshot.workspaceKey, shownAsset!.id)}>
                    Fix in Assets
                  </button>
                )}
              </span>
            )}
            <span className="insp-image-acts">
              {/* A copy editor replaces a picture but never adds one where there is none: that changes the layout. */}
              {(!copyOnly || asset) && (
                <button
                  ref={chooseBtn}
                  type="button"
                  className="btn btn-sm"
                  aria-describedby={`${titleId}-now${status ? ` ${titleId}-state` : ''}${why ? ` ${titleId}-why` : ''}${frameNote ? ` ${titleId}-frame` : ''}`}
                  aria-haspopup="dialog"
                  aria-expanded={browsing}
                  aria-controls={browsing ? browseId : undefined}
                  onClick={() => (browsing ? closeBrowser(false) : setBrowsing(true))}
                  disabled={importing || locked}
                >
                  <ImagePlus />
                  {importing
                    ? 'Adding…'
                    : asset || gone
                      ? 'Change…'
                      : (fallback && picture?.choose) || (portrait ? 'Choose photo…' : 'Choose image…')}
                </button>
              )}
              {(asset || gone) && !copyOnly && (
                <Tooltip state={picture || gone ? undefined : leavesFrame ? LEAVES_FRAME : 'It stays in Assets'} silent={!!picture || gone}>
                  <button
                    type="button"
                    className={`btn btn-sm${picture?.inherited ? '' : ' btn-ghost insp-image-remove'}`}
                    aria-label={picture ? picture.back : `Remove ${thing}`}
                    onClick={() => {
                      if (!picture) setCarried(false);
                      removedAt.current = Date.now();
                      send({ assetId: null, alt: latest.current.alt, decorative: latest.current.decorative });
                    }}
                  >
                    {picture ? picture.back : 'Remove'}
                  </button>
                </Tooltip>
              )}
            </span>
          </div>
          {over && (
            <div className="insp-image-drop" aria-hidden="true">
              <Upload />
              <b>{shownAsset || gone ? 'Drop to replace this image' : 'Drop to use this image'}</b>
            </div>
          )}
        </div>
        {browsing && choosable && (
          <ImageBrowser
            id={browseId}
            box={browser}
            anchor={card}
            trigger={chooseBtn}
            label={title ? `Choose ${title.toLowerCase()}` : 'Choose an image'}
            state={state}
            value={v.assetId}
            importing={importing}
            onImport={copyOnly ? undefined : () => void importAndPick()}
            onStock={
              // Never for a live session's guest, whose stock photos would be the host's computer's, or a read-only project.
              copyOnly || guest || snapshot?.readOnly
                ? undefined
                : () => {
                    const opening = snapshot?.workspaceKey;
                    closeBrowser(false);
                    if (opening) setStock(opening);
                  }
            }
            onPick={(a) => {
              pick(a.id, a.altSuggestion);
              closeBrowser();
            }}
            onClose={closeBrowser}
          />
        )}
        {frameNote && (
          <div className="field-hint" id={`${titleId}-frame`}>
            {EMPTY_FRAME_NOTE}
          </div>
        )}
        {why && (
          <div className="field-hint" id={`${titleId}-why`}>
            {why}
          </div>
        )}
        {details && !why && !v.decorative && (
          <Field
            label="Alt text"
            action={altAi.action}
            hint={
              carried ? (
                // The problem under the field, and its one repair under that: not a box of its own inside the card.
                <span className="insp-check">
                  <TriangleAlert aria-hidden="true" />
                  Kept from the previous image. Check it still describes this one.
                </span>
              ) : asset && !v.alt.trim() ? (
                'Say what it shows, for screen readers and when it can’t load. Or mark it decorative.'
              ) : (
                'For screen readers, and shown if the image can’t load.'
              )
            }
          >
            <DraftInput
              prose
              id={altId}
              multiline
              rows={2}
              className="textarea insp-alt"
              value={v.alt}
              placeholder="What the image shows"
              limit={TEXT_LIMITS.imageAlt}
              keep={home ? `${home.key}|alt` : undefined}
              keepWhile={home?.alive}
              onDirty={(dirty) => {
                if (!dirty) typedOn.current = null;
                else typedOn.current ??= v;
              }}
              onCommit={(alt) => {
                // Built on only when the save will be made: typed on the image shown, with the AI idle. Only then are
                // the kept words checked: a save held (and perhaps discarded) leaves them as they were, still to check.
                if ((!typedOn.current || sameImage(typedOn.current, v)) && !useStore.getState().snapshot?.aiBusy) {
                  setCarried(false);
                  saving.current = { alt, from: v, field: home?.key };
                  latest.current = { ...latest.current, alt };
                }
                onChange({ ...shownNow, alt });
              }}
            />
          </Field>
        )}
        {details && !why && !v.decorative && altAi.panel}
        {details && !why && !v.decorative && carried && (
          <button
            type="button"
            className="btn btn-sm insp-image-fits"
            onClick={() => {
              setCarried(false);
              requestAnimationFrame(() => document.getElementById(altId)?.focus());
            }}
          >
            It still fits
          </button>
        )}
        {details && !copyOnly && !why && (
          <SwitchRow
            checked={!!v.decorative}
            onChange={(d) => send({ ...latest.current, decorative: d })}
            label="Decorative image"
            hint={v.decorative ? 'Screen readers skip it, so it needs no alt text.' : undefined}
          />
        )}
        {action && (
          <button type="button" className="btn btn-sm insp-inline-btn" onClick={action.run}>
            {action.label}
          </button>
        )}
      </div>
      {/* Outside the card: a file dropped on the dialog, or a key pressed in it, is not for the field. */}
      {stock && stock === snapshot?.workspaceKey && (
        <StockPhotoDialog
          addLabel="Use photo"
          onClose={() => {
            setStock(null);
            requestAnimationFrame(() => chooseBtn.current?.focus());
          }}
          onDownloaded={(path, release) => {
            const opening = stock;
            setStock(null);
            // Only into the project it was searched for: another opened meanwhile has nothing of it.
            if (useStore.getState().snapshot?.workspaceKey !== opening) return release();
            // Into this field as it is now, as an image imported from the browser goes (importAndPick).
            void importAndPick([path]).finally(() => {
              release();
              // The import's review cancelled, or the photo refused: focus left with the dialogs comes back to the field,
              // once the chooser is drawn enabled again.
              requestAnimationFrame(() => {
                const at = document.activeElement;
                if (alive.current && (!at || at === document.body)) chooseBtn.current?.focus();
              });
            });
          }}
        />
      )}
    </>
  );
}

const sameImage = (a: ImageValue, b: ImageValue) => a.assetId === b.assetId && a.alt === b.alt && !!a.decorative === !!b.decorative;
