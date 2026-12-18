/**
 * Site details (#2894): the website's name, default search description, public address, language and direction, its
 * favicon and sharing image, and who publishes it. Shown in the Site settings workspace; every field saves on its own.
 */
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import type { EntityKind, ProjectState, SiteIdentity } from '@shared/types';
import { languageSelectorSets } from '@generator/index';
import './SiteStyles.css';
import { applyOps, setState, useStore } from '../store';
import { openSiteSettings } from '../lib/site-settings';
import { editHeaderLogo, shownHeaderLogo } from '../lib/edit-header-logo';
import { offeredRightTabs } from '../lib/right-rail';
import { guestReaches, isRemoteShell, viewRole } from '../lib/remote-session';
import { openSiteStyles } from '../lib/actions';
import { openEditorDestination } from '../lib/open-destination';
import { activeWorkspace } from '../lib/workspace';
import { ownContactLinks, ownLinksNote, type OwnContactLink } from '../lib/own-contact-links';
import { Disclosure } from '../components/Disclosure';
import { LinkedText } from '../components/LinkedText';
import { OptionSelect } from '../components/OptionSelect';
import { ChoiceField, DraftInput, Field, SwitchRow, useLockedFields, type DraftHandle, type DraftProblem } from '../components/ui';
import { TEXT_LIMITS } from '@shared/text-limits';
import { SiteImageField } from './PropEditors';
import { useCropWarning, useFaviconWarning } from './SharingPreview';
import { LanguageSuggestions, suggestionLabel } from './LanguageSuggestions';
import { directionHint, LANGUAGE_SUGGESTIONS, languageCodeFor, namedLanguage } from './site-details';
import { checkSiteUrl, publicUrl, siteMount } from '@shared/public-url';
import { directionIn, isLanguageCode, siteLanguage, siteLanguageProblem } from '@shared/languages';
import { inheritedSiteText, otherSiteLanguages, ownSiteTextFor, siteTextLanguage, SITE_TEXT_LIMITS } from '@shared/site-text';
import { carrySiteName, siteDescriptionNote, siteNameNote, siteNameText } from '@shared/site-name';
import {
  clearedDetailNotes,
  clearingDetailNote,
  DETAIL_NAMES,
  publisherDetailNotes,
  type BusinessDetail,
  type ClearedDetailNote
} from '@engine/business-details';
import {
  ADDRESS_PARTS,
  BUSINESS_TYPES,
  ENTITY_KIND_LABELS,
  ENTITY_KIND_UNSET_LABEL,
  ENTITY_KINDS,
  IDENTITY_LIMITS,
  checkCoordinates,
  checkCuisineList,
  checkAreaList,
  checkEmail,
  checkHoursList,
  checkProfileUrl,
  checkProfiles,
  checkTelephone,
  checkTwitterHandle,
  coordinatesText,
  isBusinessType,
  isEntityKind,
  isFoodBusiness,
  type AddressPart,
  type Checked,
  type IdentityPatch
} from '@shared/site-identity';

/** Site details, wherever the author has gone since: Keep editing returns to a field in it. */
const revealSiteDetails = () => void openSiteSettings(null, { group: 'details' });

/** What the Public URL field is for, and how a site served from a folder (#2916) or on a private network is set. */
const PUBLIC_URL_INFO =
  'Where the site is published, for links search engines follow and the sitemap. Typing an address here doesn’t register it or connect it to a host. If you export files or publish with Git, enter the address once you know where the website will be served. A folder after the address, as in https://example.com/handbook, builds the site to be served from that folder; enter only the folder, such as /handbook, when the address is not public. A site on a private network can use http://.';

/** What an empty Public URL means for someone with no address yet (#6835): a host gives one as the website is published. */
const NO_ADDRESS_YET =
  'No address yet? Leave this empty. When you publish with a supported host, such as Cloudflare, SiteOrigin Studio can use the address it gives you.';
/** The same for someone who can't publish the website: a live session's guest. */
const NO_ADDRESS_YET_GUEST =
  'No address yet? Leave this empty. It can be filled in when the website is published with a supported host, such as Cloudflare.';

/** Why the Public URL field can't save this text, with the address most likely meant. */
function publicUrlProblem(text: string): DraftProblem | null {
  const c = checkSiteUrl(text);
  if (c.ok) return null;
  return c.suggestion
    ? { message: c.message, suggestion: c.suggestion, fix: /^http:/i.test(text.trim()) ? 'Use https://' : 'Add https://' }
    : { message: c.message };
}

/**
 * A site setting checked before it is saved. Text it can't take stays in the field as an unsaved draft, with the
 * reason, the value still saved, and a correction when there is one, until it is corrected or discarded (Escape).
 * A saved value that can't be used (saved by hand or by an earlier version) is pointed out the same way.
 */
function CheckedField({
  label,
  hint,
  footnote,
  info,
  value: saved,
  check,
  onCommit,
  unusable,
  className,
  placeholder,
  id,
  multiline,
  rows,
  list,
  action,
  handle: ownHandle,
  onText
}: {
  /** Hears the text the field holds. */
  onText?: (text: string) => void;
  handle?: MutableRefObject<DraftHandle | null>;
  /** A control at the end of the label's row. */
  action?: ReactNode;
  list?: string;
  id?: string;
  label: string;
  hint?: ReactNode;
  footnote?: ReactNode;
  info?: ReactNode;
  value: unknown;
  check: (v: string) => DraftProblem | null;
  onCommit: (v: string) => unknown;
  unusable: string;
  className?: string;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
}) {
  // A value of another kind (written by hand into the project's files) is shown as text, to be corrected.
  const value = typeof saved === 'string' ? saved : saved == null ? '' : JSON.stringify(saved);
  const [problem, setProblem] = useState<DraftProblem | null>(null);
  const [dirty, setDirty] = useState(false);
  const innerHandle = useRef<DraftHandle | null>(null);
  const handle = ownHandle ?? innerHandle;
  const dirtied = useCallback(
    (isDirty: boolean, text: string) => {
      setDirty(isDirty);
      onText?.(text);
    },
    [onText]
  );
  // What is wrong with the saved value describes the field only while it shows that value.
  const shown = problem ?? (value && !dirty ? check(value) : null);
  const fix = shown?.suggestion;
  const error = shown && (
    <>
      <span role={problem ? 'alert' : undefined}>
        {shown.message}{' '}
        {problem ? (
          <span className="field-saved">
            Not saved.{' '}
            {value ? (
              <>
                The saved value is still <bdi>{value}</bdi>.
              </>
            ) : (
              'Nothing is saved here yet.'
            )}
          </span>
        ) : (
          unusable
        )}
      </span>
      {fix && (
        <button type="button" className="link-btn field-fix" onClick={() => handle.current?.commit(fix)}>
          {shown.fix ?? `Use ${fix}`}
        </button>
      )}
    </>
  );
  return (
    <Field label={label} hint={hint} footnote={footnote} info={info} error={error} action={action}>
      <DraftInput
        id={id}
        className={className}
        value={value}
        placeholder={placeholder}
        multiline={multiline}
        rows={rows}
        list={list}
        check={check}
        onProblem={setProblem}
        onDirty={dirtied}
        reveal={revealSiteDetails}
        handle={handle}
        onCommit={onCommit}
      />
    </Field>
  );
}

/**
 * A site picture with its guidance: the card names it (the title sits inside, as every image field has it) and the
 * guidance under it is read with that name.
 */
function SiteImage({ id, hint, ...field }: { id: string; hint: string } & Parameters<typeof SiteImageField>[0]) {
  const hintId = `${id}-hint`;
  return (
    <div className="field" id={id}>
      <SiteImageField {...field} describedBy={hintId} />
      <div className="field-hint" id={hintId}>
        {hint}
      </div>
    </div>
  );
}

/** The longest language code a site can save (the site.update operation's limit). */
const LANGUAGE_CODE_MAX = 20;
/** The code the Language field saves for what was typed: a language's name ("French") as its code ("fr"), else the text. */
const languageTyped = (v: string) => languageCodeFor(v) ?? v.trim();
/** What the Language field says about text that is neither a code nor a language it knows by name. */
const LANGUAGE_TYPED_ERROR = 'Type a language, such as Spanish, or a code, such as en-AU.';
/** The site's language, typed as a code or as a language's name; either is checked as the code it saves. */
function siteLanguageCheck(state: ProjectState) {
  return (v: string): DraftProblem | null => {
    const code = languageTyped(v);
    if (!isLanguageCode(code)) return { message: LANGUAGE_TYPED_ERROR };
    if (code.length > LANGUAGE_CODE_MAX) return { message: `A language code can be at most ${LANGUAGE_CODE_MAX} characters.` };
    const problem = siteLanguageProblem(state, code);
    return problem ? { message: problem } : null;
  };
}
/**
 * The site name can't be empty, nor longer than a header or footer text that follows it can hold: the rename is tried
 * on a copy of the shared header and footer, so checking it changes nothing.
 */
function siteNameCheck(state: ProjectState) {
  return (v: string): DraftProblem | null => {
    const name = siteNameText(v);
    if (!name) return { message: 'Enter a site name.' };
    if (name === state.site.name) return null;
    const problem = carrySiteName({ ...state, site: { ...state.site, shell: structuredClone(state.site.shell) } }, state.site.name, name);
    return problem ? { message: problem } : null;
  };
}

/** A check's refusal as a field shows it. */
const refusalOf = <T,>(c: Checked<T>): DraftProblem | null => (c.ok ? null : { message: c.message });
/**
 * Saves a field's checked value, or refuses the text (false) without saving anything: a field that leaves with text
 * its check refuses (one unmounted while focused) must never clear what was saved.
 */
const commitChecked = <T,>(c: Checked<T>, save: (value: T) => unknown): unknown => (c.ok ? save(c.value) : false);
const textOf = (v: unknown) => (typeof v === 'string' ? v : '');
const linesOf = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('\n') : textOf(v));

/**
 * A local business's postal address in parts (#4107), each saved on its own: what search engines and maps read as its
 * address, while the site goes on showing the Address line as the author wrote it.
 */
const ADDRESS_PART_FIELDS: Record<AddressPart, { label: string; id: string; hint?: string; info?: string }> = {
  streetAddress: {
    label: 'Street address',
    id: 'site-identity-street',
    info: 'Optional: the address in parts, which search engines and maps read as where the business is. Google’s business details in search results take an address given this way. The site still shows the Address above, as you wrote it.'
  },
  addressLocality: { label: 'City or locality', id: 'site-identity-locality' },
  addressRegion: { label: 'Region', id: 'site-identity-region', info: 'The state, province or region, such as OR or Western Cape.' },
  postalCode: { label: 'Postal code', id: 'site-identity-postal-code' },
  addressCountry: { label: 'Country', id: 'site-identity-country', hint: 'Two-letter code, such as US or ZA' }
};

/**
 * Under Published by while no local business is chosen: what choosing one adds, so an author of a shop or practice
 * learns of the fields without switching to see them (#4052). A business starter leaves the kind unset on purpose.
 */
const LOCAL_BUSINESS_ADDS = 'Local business adds opening hours, service area, map position and more';
/** Published by's explanation: what each kind is for, and everything Local business adds. */
const PUBLISHED_BY_INFO =
  'Who search engines and AI answer engines are told the site belongs to. Choose Local business for a shop, practice or other business customers visit or call: it adds opening hours, a service area, the business type, a price range, the map position and the address in parts, which search engines and maps show.';
/** The everyday profiles a business or person has elsewhere, as Profiles asks for them (#4052). */
const PROFILES_INFO =
  'Its pages elsewhere that say who it is, such as Instagram, Facebook, LinkedIn or YouTube, or its Google Business Profile.';
const PROFILES_PLACEHOLDER = 'https://www.instagram.com/…';

/**
 * Beside the field of a detail cleared earlier, what the pages still show of it (#6841): each place the note names opens
 * there, at the field that shows it, and once the site has a new value a button gives it to them all, in one undo step.
 * The button goes with the note, so focus returns to the field (`control`). A live session's guest is taken only to the
 * places its editor opens; the site's details are the host's to change.
 */
function ClearedNote({ detail, note, control }: { detail: BusinessDetail; note: ClearedDetailNote; control: string }) {
  const locked = useLockedFields();
  const role = useStore(viewRole);
  const state = useStore((s) => s.snapshot?.state);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const links = note.places.map(({ words, place: { owner, node, prop, itemId, field } }) => {
    const dest = { kind: 'prop' as const, owner, nodeId: node.id, prop, itemId, field };
    return role && state && !guestReaches(dest, role, state) ? { words } : { words, run: () => openEditorDestination(dest) };
  });
  const update = async () => {
    const done = await applyOps([{ type: 'site.update', reconnectDetails: [detail] }], `Update the ${DETAIL_NAMES[detail]} on the pages`);
    if (done) document.getElementById(control)?.focus();
  };
  return (
    <span className="field-warning">
      <LinkedText text={note.text} links={links} />
      {note.use && !role && (
        <button type="button" className="btn small field-warning-fix" disabled={locked || readOnly} onClick={() => void update()}>
          {note.use}
        </button>
      )}
    </span>
  );
}

/**
 * Under Telephone or Email, the links a change there leaves as they are (#6856): each named by a button that opens the
 * field holding it, or in plain words for a guest whose editor can't go there.
 */
function OwnLinks({ state, links, detail }: { state: ProjectState; links: readonly OwnContactLink[]; detail: 'telephone' | 'email' }) {
  const role = useStore(viewRole);
  const [all, setAll] = useState(false);
  const note = ownLinksNote(links, detail, all ? Infinity : undefined);
  if (!note) return null;
  // Each button keeps its link, so one removed elsewhere never moves another under the focus.
  const times = new Map<string, number>();
  const keyOf = (l: OwnContactLink) => {
    const id = JSON.stringify([l.place, l.name, l.opens]);
    const n = times.get(id) ?? 0;
    times.set(id, n + 1);
    return `${id}${n}`;
  };
  return (
    <span className="field-hint-note own-links">
      {note.links.map(({ name, opens, place }) => (
        <Fragment key={keyOf({ detail, name, opens, place })}>
          {role && !guestReaches(place, role, state) ? (
            name
          ) : (
            <button type="button" className="link-btn linked-text" onClick={() => openEditorDestination(place)}>
              {name}
            </button>
          )}{' '}
          {note.verb} <bdi>{opens}</bdi>.{' '}
        </Fragment>
      ))}
      {note.more && (
        <>
          <button type="button" className="link-btn linked-text" onClick={() => setAll(true)}>
            {note.more}
          </button>
          .{' '}
        </>
      )}
      {note.closing}
    </span>
  );
}

/**
 * Who publishes the site (shared/site-identity.ts), as its pages tell search engines and AI answer engines: its kind,
 * name, home page, logo, profiles elsewhere and contact details, and a local business's service areas, hours, prices and place on the
 * map. Each field saves on its own, and text it can't take stays in it with the reason, as the Public URL does.
 */
function IdentityFields({
  state,
  workspaceKey,
  onPatch
}: {
  state: ProjectState;
  workspaceKey?: string;
  onPatch: (patch: IdentityPatch) => unknown;
}) {
  const uid = useId();
  // A select is held by its place, as LockedFields asks of every control that is not a text field or a switch.
  const locked = useLockedFields();
  const raw: unknown = state.site.identity;
  const identity = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Partial<Record<keyof SiteIdentity, unknown>>;
  const kind: EntityKind | '' = isEntityKind(identity.kind) ? identity.kind : '';
  const unusable = 'The website leaves it out until it is corrected.';
  // Keyed by the project's opening: text one project refused never shows in the next.
  const key = (field: string) => `identity-${field}-${workspaceKey}`;
  // Where the sections, links and footer show each contact detail, which change with it (#1368).
  // Read only while Site settings shows: it stays built behind the canvas, where every edit would read the whole site.
  const open = useStore((s) => activeWorkspace(s) === 'site');
  const shown = useMemo(() => (open ? publisherDetailNotes(state) : {}), [open, state]);
  const shownAt = (detail: BusinessDetail) => shown[detail];
  // The call and email links that go to a number or address of their own (#6856).
  const ownLinks = useMemo(() => (open ? ownContactLinks(state) : []), [open, state]);
  const ownNote = (detail: 'telephone' | 'email') =>
    ownLinks.some((l) => l.detail === detail) && <OwnLinks key={key(detail)} state={state} links={ownLinks} detail={detail} />;
  // The fields emptied and not saved yet, whose pages would keep the old value (#6528, #6841), and what each detail
  // cleared earlier left on the pages.
  const [emptied, setEmptied] = useState<Partial<Record<BusinessDetail | 'hoursNote', boolean>>>({});
  const hear = useMemo(() => {
    const told = (field: BusinessDetail | 'hoursNote') => (text: string) =>
      setEmptied((was) => (!!was[field] === !text.trim() ? was : { ...was, [field]: !text.trim() }));
    const [address, hoursNote] = [told('address'), told('hoursNote')];
    return {
      telephone: told('telephone'),
      email: told('email'),
      openingHours: told('openingHours'),
      address: (_dirty: boolean, text: string) => address(text),
      hoursNote: (_dirty: boolean, text: string) => hoursNote(text)
    };
  }, []);
  const clearing = (field: BusinessDetail | 'hoursNote') => {
    const note = emptied[field] ? clearingDetailNote(state, field) : undefined;
    return note && <span className="field-warning">{note}</span>;
  };
  const cleared = useMemo(() => (open ? clearedDetailNotes(state) : {}), [open, state]);
  const leftBehind = (detail: BusinessDetail, control: string) => {
    const note = cleared[detail];
    return note && <ClearedNote detail={detail} note={note} control={control} />;
  };
  const contact = (detail: 'telephone' | 'email') => {
    const note = clearing(detail) || leftBehind(detail, `site-identity-${detail}`);
    const own = ownNote(detail);
    return (
      (note || own) && (
        <>
          {note}
          {own}
        </>
      )
    );
  };
  // Said as they come, from a region that is always there: a screen reader can miss one added with its words.
  const told = [
    ...(Object.keys(emptied) as Array<BusinessDetail | 'hoursNote'>).map((f) => emptied[f] && clearingDetailNote(state, f)),
    ...Object.values(cleared).map((note) => note.text)
  ];
  return (
    <section className="ssv-card" aria-labelledby={`${uid}-identity`}>
      <div className="sr-only" role="status">
        {told.filter(Boolean).join(' ')}
      </div>
      <h3 className="ssv-card-title" id={`${uid}-identity`}>
        Publisher
      </h3>
      <Field
        label="Published by"
        hint={
          kind === 'LocalBusiness' &&
          (ADDRESS_PARTS.some((part) => identity[part]) ||
            identity.areaServed ||
            identity.openingHours ||
            identity.hoursNote ||
            identity.priceRange ||
            identity.geo ||
            identity.businessType)
            ? 'Another kind clears address parts, service areas, hours, prices and map position'
            : kind === 'LocalBusiness'
              ? undefined
              : (cleared.openingHours || kind !== 'Person') && (
                  <>
                    {kind !== 'Person' && LOCAL_BUSINESS_ADDS}
                    {leftBehind('openingHours', 'site-identity-kind')}
                  </>
                )
        }
        info={PUBLISHED_BY_INFO}
      >
        <select
          id="site-identity-kind"
          disabled={locked}
          className="select"
          value={kind}
          onChange={(e) => onPatch({ kind: isEntityKind(e.target.value) ? e.target.value : null })}
        >
          <option value="">{ENTITY_KIND_UNSET_LABEL}</option>
          {ENTITY_KINDS.map((k) => (
            <option key={k} value={k}>
              {ENTITY_KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Name" hint={textOf(identity.name).trim() ? undefined : 'Uses the site name until you give another'}>
        <DraftInput
          id="site-identity-name"
          value={textOf(identity.name)}
          placeholder={state.site.name}
          limit={IDENTITY_LIMITS.name}
          quietCount
          onCommit={(v) => onPatch({ name: v.trim() || null })}
        />
      </Field>
      <CheckedField
        key={key('url')}
        id="site-identity-url"
        label="Home page"
        info="The publisher’s own website, when it is not this one."
        value={identity.url}
        placeholder="https://"
        check={(v) => refusalOf(checkProfileUrl(v, 'The home page address'))}
        unusable={unusable}
        onCommit={(v) => commitChecked(checkProfileUrl(v), (url) => onPatch({ url: url || null }))}
      />
      {/* Search metadata, not the header's logo (#3777): the Images card links to that one. */}
      <SiteImage
        id="site-identity-logo"
        title={kind === 'Person' ? 'Publisher photo' : 'Publisher logo'}
        plain="logo"
        state={state}
        value={textOf(identity.logo) || null}
        onChange={(id) => onPatch({ logo: id })}
        hint={
          kind === 'Person'
            ? 'Tells search engines who publishes the site, and shows on its holding pages. Not the header’s logo.'
            : 'Square. Tells search engines who publishes the site, and shows on its holding pages. Not the header’s logo.'
        }
      />
      <CheckedField
        key={key('profiles')}
        id="site-identity-profiles"
        label="Profiles"
        hint="One address per line"
        info={PROFILES_INFO}
        value={linesOf(identity.sameAs)}
        placeholder={PROFILES_PLACEHOLDER}
        multiline
        rows={3}
        check={(v) => refusalOf(checkProfiles(v))}
        unusable={unusable}
        onCommit={(v) => commitChecked(checkProfiles(v), (sameAs) => onPatch({ sameAs }))}
      />
      <CheckedField
        key={key('x')}
        id="site-identity-x"
        label="X handle"
        value={identity.twitterSite}
        placeholder="@"
        check={(v) => refusalOf(checkTwitterHandle(v))}
        unusable={unusable}
        onCommit={(v) => commitChecked(checkTwitterHandle(v), (handle) => onPatch({ twitterSite: handle || null }))}
      />
      <h4 className="ssv-card-part">Contact</h4>
      <Field label="Address" hint={clearing('address') || leftBehind('address', 'site-identity-address')} info={shownAt('address')}>
        <DraftInput
          id="site-identity-address"
          value={textOf(identity.address)}
          limit={IDENTITY_LIMITS.address}
          quietCount
          onDirty={hear.address}
          onCommit={(v) => onPatch({ address: v.trim() || null })}
        />
      </Field>
      {/* A local business's address in parts, beside the line the site shows (#4107). Keyed by the project's opening, so
          a draft one project refused never shows in the next. */}
      {kind === 'LocalBusiness' &&
        ADDRESS_PARTS.map((part) => {
          const { label, id, hint, info } = ADDRESS_PART_FIELDS[part];
          return (
            <Field key={key(part)} label={label} hint={hint} info={info}>
              <DraftInput
                id={id}
                value={textOf(identity[part])}
                limit={IDENTITY_LIMITS[part]}
                quietCount
                onCommit={(v) => onPatch({ [part]: v.trim() || null } as IdentityPatch)}
              />
            </Field>
          );
        })}
      <CheckedField
        key={key('telephone')}
        id="site-identity-telephone"
        label="Telephone"
        hint="With the country code"
        footnote={contact('telephone')}
        onText={hear.telephone}
        info={shownAt('telephone')}
        placeholder="+27 21 555 0134"
        value={identity.telephone}
        check={(v) => refusalOf(checkTelephone(v))}
        unusable={unusable}
        onCommit={(v) => commitChecked(checkTelephone(v), (telephone) => onPatch({ telephone: telephone || null }))}
      />
      <CheckedField
        key={key('email')}
        id="site-identity-email"
        label="Email"
        footnote={contact('email')}
        onText={hear.email}
        info={shownAt('email')}
        value={identity.email}
        check={(v) => refusalOf(checkEmail(v))}
        unusable={unusable}
        onCommit={(v) => commitChecked(checkEmail(v), (email) => onPatch({ email: email || null }))}
      />
      {kind === 'LocalBusiness' && (
        <>
          <h4 className="ssv-card-part">Local business</h4>
          <CheckedField
            key={key('areas')}
            id="site-identity-areas"
            label="Service area"
            hint="One area per line"
            info="Where the business works, such as Cape Town Southern Suburbs. Enough on its own for a business with no street address to give."
            placeholder="Cape Town Southern Suburbs"
            value={linesOf(identity.areaServed)}
            multiline
            rows={2}
            check={(v) => refusalOf(checkAreaList(v))}
            unusable={unusable}
            onCommit={(v) => commitChecked(checkAreaList(v), (areaServed) => onPatch({ areaServed }))}
          />
          <CheckedField
            key={key('hours')}
            id="site-identity-hours"
            label="Opening hours"
            hint="One period per line"
            footnote={clearing('openingHours')}
            onText={hear.openingHours}
            info={['Days then hours, such as Mon-Fri 9am-5pm, Saturday 10:00-14:00 or Mo-Fr 09:00-17:00.', shownAt('openingHours')]
              .filter(Boolean)
              .join(' ')}
            placeholder="Mon-Fri 9am-5pm"
            value={linesOf(identity.openingHours)}
            multiline
            rows={3}
            check={(v) => refusalOf(checkHoursList(v))}
            unusable={unusable}
            onCommit={(v) => commitChecked(checkHoursList(v), (openingHours) => onPatch({ openingHours }))}
          />
          <Field
            label="Hours note"
            hint={clearing('hoursNote') || leftBehind('openingHours', 'site-identity-hours')}
            info={[
              'Shown with the opening hours, or on its own for a business with no fixed hours, such as By appointment only. Search engines read only the periods.',
              shownAt('openingHours')
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <DraftInput
              id="site-identity-hours-note"
              placeholder="By appointment only"
              value={textOf(identity.hoursNote)}
              limit={IDENTITY_LIMITS.hoursNote}
              quietCount
              onDirty={hear.hoursNote}
              onCommit={(v) => onPatch({ hoursNote: v.trim() || null })}
            />
          </Field>
          <Field label="Business type" info="The Schema.org type search engines are told it is, such as Restaurant or Dentist.">
            <select
              id="site-identity-business-type"
              disabled={locked}
              className="select"
              value={isBusinessType(identity.businessType) ? identity.businessType : ''}
              onChange={(e) => onPatch({ businessType: isBusinessType(e.target.value) ? e.target.value : null })}
            >
              <option value="">Local business (general)</option>
              {BUSINESS_TYPES.map(([type, label]) => (
                <option key={type} value={type}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {isFoodBusiness(identity.businessType) && (
            <>
              <CheckedField
                key={key('cuisine')}
                id="site-identity-cuisine"
                label="Cuisine"
                hint="One per line"
                placeholder="Italian"
                value={linesOf(identity.servesCuisine)}
                multiline
                rows={2}
                check={(v) => refusalOf(checkCuisineList(v))}
                unusable={unusable}
                onCommit={(v) => commitChecked(checkCuisineList(v), (servesCuisine) => onPatch({ servesCuisine }))}
              />
              <CheckedField
                key={key('menu')}
                id="site-identity-menu"
                label="Menu"
                info="The address of the page or file with the menu."
                value={identity.hasMenu}
                placeholder="https://"
                check={(v) => refusalOf(checkProfileUrl(v, 'The menu address'))}
                unusable={unusable}
                onCommit={(v) => commitChecked(checkProfileUrl(v, 'The menu address'), (hasMenu) => onPatch({ hasMenu: hasMenu || null }))}
              />
              <Field label="Reservations">
                <select
                  id="site-identity-reservations"
                  disabled={locked}
                  className="select"
                  value={typeof identity.acceptsReservations === 'boolean' ? String(identity.acceptsReservations) : ''}
                  onChange={(e) => onPatch({ acceptsReservations: e.target.value === '' ? null : e.target.value === 'true' })}
                >
                  <option value="">Not said</option>
                  <option value="true">Accepted</option>
                  <option value="false">Not accepted</option>
                </select>
              </Field>
            </>
          )}
          <Field label="Price range">
            <DraftInput
              id="site-identity-price"
              placeholder="$$ or R100–R400"
              value={textOf(identity.priceRange)}
              limit={IDENTITY_LIMITS.priceRange}
              quietCount
              onCommit={(v) => onPatch({ priceRange: v.trim() || null })}
            />
          </Field>
          <CheckedField
            key={key('geo')}
            id="site-identity-geo"
            label="Map position"
            hint="Latitude, longitude, or a map link"
            placeholder="-33.92, 18.42"
            value={coordinatesText(identity.geo as SiteIdentity['geo'])}
            check={(v) => refusalOf(checkCoordinates(v))}
            unusable={unusable}
            onCommit={(v) => commitChecked(checkCoordinates(v), (geo) => onPatch({ geo }))}
          />
        </>
      )}
    </section>
  );
}

/**
 * The site's name and default search description in each of its other languages: pages in one end their default title
 * with its name and fall back to its description. A field left empty uses the site's own, which it shows as its placeholder.
 */
function LocalizedSiteFields({
  state,
  onPatch
}: {
  state: ProjectState;
  onPatch: (patch: { language: string; name?: string; description?: string }) => void;
}) {
  const languages = otherSiteLanguages(state);
  if (!languages.length) return null;
  const site = state.site;
  return (
    <>
      {languages.map((language) => {
        const own = ownSiteTextFor(site, language);
        const named = namedLanguage(language) ?? language;
        const dir = directionIn(site, language);
        const key = siteTextLanguage(language);
        // Text a field refused is kept only while the site still has the language to show the field for.
        const alive = () => {
          const now = useStore.getState().snapshot?.state;
          return !!now && otherSiteLanguages(now).some((l) => siteTextLanguage(l) === key);
        };
        return (
          <div key={key} role="group" aria-label={`Site name and description in ${named}`}>
            <Field
              label={`Site name in ${named}`}
              info={`Pages in ${named} end their default title with this name. Left empty, they use the name shown in the field.`}
            >
              <DraftInput
                id={`site-name-${key}`}
                lang={language}
                dir={dir}
                limit={SITE_TEXT_LIMITS.name}
                quietCount
                keep={`site:siteText:${key}:name`}
                keepWhile={alive}
                value={own.name ?? ''}
                placeholder={inheritedSiteText(site, language, 'name')}
                onCommit={(v) => onPatch({ language, name: v })}
              />
            </Field>
            <Field
              label={`Search description in ${named}`}
              info={`Pages in ${named} without a description of their own use this one. Left empty, they use the description shown in the field.`}
            >
              <DraftInput
                id={`site-description-${key}`}
                lang={language}
                dir={dir}
                multiline
                limit={SITE_TEXT_LIMITS.description}
                quietCount
                keep={`site:siteText:${key}:description`}
                keepWhile={alive}
                value={own.description ?? ''}
                placeholder={inheritedSiteText(site, language, 'description')}
                onCommit={(v) => onPatch({ language, description: v })}
              />
            </Field>
          </div>
        );
      })}
    </>
  );
}

/**
 * Where the rest of the site's look is set (#3777): the logo visitors see is the shared header's, and the theme, colours
 * and fonts are Site styles'. Each link shows only where it leads somewhere here: a header with a logo a page shows, in
 * a project this computer can edit, and Site styles where this view offers it.
 */
function BrandingLinks() {
  // A live session's guest is left out: the host's header can be locked, or out of a guest's reach.
  const logo = useStore((s) => !!s.snapshot && !s.snapshot.readOnly && !isRemoteShell(s) && !!shownHeaderLogo(s.snapshot.state, s.pageId));
  const styles = useStore((s) => offeredRightTabs(s).includes('styles'));
  if (!logo && !styles) return null;
  return (
    <div className="ssv-links" role="group" aria-label="Site branding">
      {logo && (
        <button type="button" id="site-edit-header-logo" className="link-btn" onClick={() => editHeaderLogo()}>
          Edit the header logo
        </button>
      )}
      {styles && (
        <button type="button" id="site-open-styles" className="link-btn" onClick={() => openSiteStyles()}>
          Theme, colors and fonts in Site styles
        </button>
      )}
    </div>
  );
}

/**
 * The site's language (#4943), chosen by its name from the languages the editor knows. A code that is not on the list is
 * typed instead, in a checked field that takes a name too; a saved value that is no code at all shows there, with what is
 * wrong with it.
 */
function LanguageField({ state, onChange }: { state: ProjectState; onChange: (language: string) => void }) {
  const saved: unknown = state.site.language;
  const readable = typeof saved === 'string' && isLanguageCode(saved);
  const [typing, setTyping] = useState(!readable);
  // It stays in the field once there, so a correction never swaps the control under the person's hand.
  if (!readable && !typing) setTyping(true);
  // A choice the site couldn't take, said while the language it was made over is still saved and it still can't.
  const [refused, setRefused] = useState<{ code: string; over: unknown } | null>(null);
  const handle = useRef<DraftHandle | null>(null);
  const [text, setText] = useState(typeof saved === 'string' ? saved : '');
  // Read-only (a project open to read only): the list shows the language but takes no other, nor offers a code to type.
  const locked = useLockedFields();
  // A save on its way, or a language held to be sent later (while the AI works, or a live session is away).
  const waiting = useStore(
    (s) =>
      s.pendingSave > 0 ||
      s.heldEdits.some(
        (h) => h.workspace === s.snapshot?.workspaceKey && h.operations.some((o) => o.type === 'site.update' && o.language !== undefined)
      )
  );
  // The list is offered only while no typed code can still land. Until one does, the list would show the language being
  // replaced, where choosing that one sends nothing. Text the field refuses is never sent.
  const listable = readable && !waiting && (languageTyped(text) === saved || !!siteLanguageCheck(state)(text));
  // The person switched between the list and the field: focus follows to the one now shown.
  const follow = useRef(false);
  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    document.getElementById('site-language')?.focus();
  }, [typing]);
  const swap = (next: boolean) => {
    follow.current = true;
    setRefused(null);
    setTyping(next);
  };

  if (typing)
    return (
      <>
        <CheckedField
          id="site-language"
          list="site-language-suggestions"
          label="Language"
          hint={namedLanguage(siteLanguage(state.site))}
          info="Type a language, in English or in its own name, or a code, such as Español or en-SG."
          value={saved}
          check={siteLanguageCheck(state)}
          unusable="The website is built in English (en) until it is corrected."
          handle={handle}
          onText={setText}
          action={
            listable && (
              <button
                type="button"
                className="link-btn"
                // Focus stays in the field, so a press never saves there and takes this button away before its click.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  // Going back to the list gives up text the field couldn't save.
                  handle.current?.discard();
                  swap(false);
                }}
              >
                Choose from the list
              </button>
            )
          }
          onCommit={(v) => onChange(languageTyped(v))}
        />
        <LanguageSuggestions id="site-language-suggestions" />
      </>
    );

  const current = saved as string;
  const options = LANGUAGE_SUGGESTIONS.map((l) => ({ value: l.code, label: suggestionLabel(l), status: l.code }));
  // A code saved in other capitals ("EN") is the listed language, not a second one.
  let code = options.find((o) => o.value.toLowerCase() === current.toLowerCase())?.value;
  if (!code) {
    code = current;
    options.unshift({ value: code, label: namedLanguage(code) ?? code, status: code });
  }
  const problem =
    (refused && refused.over === current ? siteLanguageProblem(state, refused.code) : null) ?? siteLanguageProblem(state, current);
  return (
    <Field
      controlId="site-language"
      label="Language"
      info="The language the site is written in. For one not on the list, such as a regional form, enter its code."
      error={problem && <span role="alert">{problem}</span>}
      action={
        !locked && (
          <button type="button" className="link-btn" onClick={() => swap(true)}>
            Enter a code
          </button>
        )
      }
    >
      <OptionSelect
        id="site-language"
        disabled={locked}
        className="ss-language"
        listClassName="ss-language-list"
        labelledBy="site-language-label"
        describedBy={problem ? 'site-language-note site-language-info' : 'site-language-info'}
        value={code}
        options={options}
        search={{ label: 'Search languages', placeholder: 'Search languages', empty: 'No language matches. Use Enter a code instead.' }}
        tabChooses={false}
        // Looking again drops what was said about the last choice: choosing the saved language says nothing back.
        onOpenChange={(open) => open && setRefused(null)}
        onChange={(next) => {
          // Checked against the project as it is now: it may have changed while the list was open.
          const now = useStore.getState().snapshot?.state ?? state;
          if (siteLanguageProblem(now, next)) return setRefused({ code: next, over: current });
          setRefused(null);
          onChange(next);
        }}
      />
    </Field>
  );
}

/**
 * How visitors change language (#4943), folded away while the site has one: neither control shows anything until pages
 * are in another language. The fold starts open for a site that has one, or that has either control on.
 */
function MultipleLanguages({ state, onPatch }: { state: ProjectState; onPatch: (patch: Record<string, unknown>) => void }) {
  const site = state.site;
  const several = otherSiteLanguages(state).length > 0;
  const wanted = several || site.languageSwitcher === true || site.languageSelector === true;
  const [open, setOpen] = useState(wanted);
  // Opens as the site comes to need it, and never closes under the person's hand.
  const [wasWanted, setWasWanted] = useState(wanted);
  if (wanted !== wasWanted) {
    setWasWanted(wanted);
    if (wanted) setOpen(true);
  }
  return (
    <Disclosure className="ss-languages" summary="Multiple languages" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <p className="field-hint">
        {several
          ? 'Offer visitors the other languages as links in the header menu, as a bar above the header, or both.'
          : 'The site is in one language, so neither of these shows yet. Add another with Translations in Page settings.'}
      </p>
      <SwitchRow
        id="site-language-switcher"
        checked={site.languageSwitcher === true}
        onChange={(v) => onPatch({ languageSwitcher: v })}
        label="Language switcher in the header"
        hint="Links to the other languages at the end of the header’s menu"
        infoLabel="Language switcher in the header"
        info="The header’s menu ends with a link to each of the site’s other languages, named in its own language: from each page to its translation, else to that language’s home page. It shows once pages are in more than one language."
      />
      <SwitchRow
        id="site-language-selector"
        checked={site.languageSelector === true}
        onChange={(v) => onPatch({ languageSelector: v })}
        label="Language selector"
        hint={
          site.languageSelector === true && !languageSelectorSets(state).length
            ? 'No page shows it yet: it shows on pages with the header and a published translation (Translations in Page settings).'
            : 'A bar above the header on pages that have translations'
        }
        info="A bar above the header, listing each language by its own name."
      />
    </Disclosure>
  );
}

/** The Site details group's fields, for the project open now. */
export function SiteDetailsFields() {
  const snap = useStore((s) => s.snapshot);
  const shownPageId = useStore((s) => s.pageId);
  // Publishing is the author's, on the project's own computer. (No role the author can view as has Site details.)
  const publishes = useStore((s) => !isRemoteShell(s));
  const socialCrop = useCropWarning(snap?.state, snap?.state.site.socialImage);
  const faviconNote = useFaviconWarning(snap?.state, snap?.state.site.favicon);
  if (!snap) return null;
  const st = snap.state;
  const site = st.site;
  // The newest website export said it had no public URL to build from, and one is saved now: it needs exporting again.
  const lastSite = snap.recentExports?.find((e) => e.kind === 'site');
  const urlSinceExport =
    !!publicUrl(site) && !!lastSite?.notes?.some((n) => n.destination?.kind === 'site' && n.destination.field === 'baseUrl');
  const updSite = (patch: Record<string, unknown>) => void applyOps([{ type: 'site.update', ...patch }], 'Update site settings');
  return (
    <>
      <section className="ssv-card" aria-labelledby="site-details-website">
        <h3 className="ssv-card-title" id="site-details-website">
          Website
        </h3>
        <CheckedField
          key={`name-${snap?.workspaceKey}`}
          id="site-name"
          label="Site name"
          info={siteNameNote(st)}
          value={site.name}
          check={siteNameCheck(st)}
          unusable=""
          onCommit={(v) => (v.trim() ? updSite({ name: v.trim() }) : false)}
        />
        {/* Visitors' words for the whole site, apart from the project's private description and a page's own. */}
        <Field label="Default search description" info={siteDescriptionNote(st)}>
          <DraftInput
            id="site-description"
            multiline
            limit={TEXT_LIMITS.siteDescription}
            keep="site:description"
            value={site.description}
            onCommit={(v) => updSite({ description: v })}
          />
        </Field>
        <LocalizedSiteFields state={st} onPatch={(siteText) => updSite({ siteText })} />
        {/* Keyed by the project's opening: text one project refused never shows in the next. */}
        <CheckedField
          key={`url-${snap?.workspaceKey}`}
          id="site-public-url"
          label="Public URL"
          hint={
            !site.baseUrl
              ? publishes
                ? NO_ADDRESS_YET
                : NO_ADDRESS_YET_GUEST
              : urlSinceExport
                ? 'Export again to include it'
                : siteMount(site)
                  ? `Served from the ${siteMount(site)} folder`
                  : undefined
          }
          // Always there, so saving a typed address as the press leaves the field never takes the button away first.
          action={
            publishes && (
              <button type="button" className="link-btn" onClick={() => setState({ modal: { kind: 'export', tab: 'publish' } })}>
                Go to Publish
              </button>
            )
          }
          info={`${PUBLIC_URL_INFO}${urlSinceExport ? ' The website you last exported was built without it.' : ''}`}
          value={site.baseUrl}
          placeholder="https://example.com"
          check={publicUrlProblem}
          unusable="The website is built without it until it is corrected."
          onCommit={(v) => updSite({ baseUrl: v.trim() })}
        />
      </section>
      <section className="ssv-card" aria-labelledby="site-details-language">
        <h3 className="ssv-card-title" id="site-details-language">
          Language and direction
        </h3>
        <LanguageField key={`lang-${snap.workspaceKey}`} state={st} onChange={(language) => updSite({ language })} />
        <div id="site-direction">
          <ChoiceField
            label="Text direction"
            full
            value={site.direction === 'ltr' || site.direction === 'rtl' ? site.direction : 'auto'}
            options={[
              { value: 'auto', label: 'Automatic' },
              { value: 'ltr', label: 'Left to right' },
              { value: 'rtl', label: 'Right to left' }
            ]}
            hint={directionHint(site, shownPageId && Object.hasOwn(st.pages, shownPageId) ? st.pages[shownPageId] : null)}
            onChange={(direction) => updSite({ direction })}
          />
        </div>
        {/* Keyed by the project's opening: a fold left open in one project doesn't stay open in the next. */}
        <MultipleLanguages key={`languages-${snap.workspaceKey}`} state={st} onPatch={updSite} />
      </section>
      <section className="ssv-card" aria-labelledby="site-details-images">
        <h3 className="ssv-card-title" id="site-details-images">
          Images
        </h3>
        <SiteImage
          id="site-favicon"
          title="Favicon"
          plain="favicon"
          state={st}
          value={site.favicon}
          onChange={(id) => updSite({ favicon: id })}
          hint={faviconNote ? `Square, larger than 48 × 48 pixels. ${faviconNote}` : 'Square, larger than 48 × 48 pixels'}
        />
        <SiteImage
          id="site-social-image"
          title="Social sharing image"
          plain="social"
          state={st}
          value={site.socialImage}
          onChange={(id) => updSite({ socialImage: id })}
          hint={socialCrop ? `Wide, about 1200 × 630 pixels. ${socialCrop}` : 'Wide, about 1200 × 630 pixels'}
        />
        <BrandingLinks />
      </section>
      <IdentityFields state={st} workspaceKey={snap?.workspaceKey} onPatch={(identity) => updSite({ identity })} />
    </>
  );
}
