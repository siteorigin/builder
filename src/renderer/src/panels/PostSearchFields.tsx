import { useId } from 'react';
import type { Collection, EntryDoc, EntrySeo, EntryStructuredType, ProjectState } from '@shared/types';
import { collectionLanguage } from '@shared/languages';
import { cardPicture } from '@shared/entry-fields';
import { siteDescriptionIn, siteNameIn } from '@shared/site-text';
import {
  ENTRY_STRUCTURED_TYPES,
  ENTRY_STRUCTURED_TYPE_LABELS,
  ENTRY_TYPE_FACTS,
  collectionEntryType,
  isEntryStructuredType
} from '@shared/entry-structured-data';
import { hasDetailPages } from '@shared/collections';
import { entryRoute, isScheduledEntry } from '@shared/collections';
import { entryProtected } from '@shared/route-protection';
import { publicUrl } from '@shared/public-url';
import { routeUrl } from '@shared/routes';
import { TEXT_LIMITS } from '@shared/text-limits';
import { DraftInput, Field, LockedFields, SwitchRow, useLockedFields } from '../components/ui';
import { CanonicalUrlField } from '../components/SeoFields';
import { SHARING_IMAGE_SHAPE, type PictureStandIn } from '../lib/sharing';
import { getState, useStore } from '../store';
import { aiHandoffOffered, guestSeoScope, isRemoteShell } from '../lib/remote-session';
import { ImageEditor } from './PropEditors';
import { SiteSettingLink, useCropWarning } from './SharingPreview';
import type { DocumentPreview } from '../lib/seo-preview';
import { entryNounLower } from '@shared/content';
import { postSeoEdit, type PostSeoChange, type PostSeoEdit } from '../lib/post-seo';
import { DescriptionHint, LengthMeter, SeoFieldAiAction, type SeoFieldAi, type TypedSeoOn } from './SeoPreview';
import type { SeoFieldSection } from './PageSearchFields';

/**
 * A post's Search & sharing settings (#703): its search title and description with their length meters, its sharing
 * image, whether search engines and site search list it, and its canonical URL, in the order a page's are in. The post writer shows them beside its
 * previews, and the SEO view beside the view's: both work out each change the same way (`postSeoEdit`: text trimmed,
 * the same undo step) and hand it to `save`. `on` hears what the title, description and canonical URL fields show as
 * they are typed, for the previews beside them, and `doc` is what those previews show, for the meters.
 */
export function PostSearchFields({
  state,
  collection,
  entry,
  doc,
  on,
  save,
  ids,
  ai,
  section = (_, fields) => fields
}: {
  state: ProjectState;
  collection: Collection;
  entry: EntryDoc;
  doc: DocumentPreview | null;
  on: TypedSeoOn;
  save: (edit: PostSeoEdit) => unknown;
  /** Starts the title's and description's ids, for a place that leads to them (the SEO view's findings). */
  ids?: string;
  /** Puts Write or Improve with AI on the search title and description (#3109). */
  ai?: SeoFieldAi;
  /** Sets each part of the fields apart, as a page's are (the SEO view's cards). */
  section?: SeoFieldSection;
}) {
  // A live session's guest writes only what its role does (guestSeoScope, #2187): the rest shows, locked.
  const outer = useLockedFields();
  const scope = useStore(guestSeoScope);
  const textLocked = outer || scope === 'none';
  const locked = outer || (scope !== 'all' && scope !== 'sharing');
  const hostLocked = outer || scope !== 'all';
  const cropId = useId();
  // A live session's guest is offered a suggestion to paste in, since the host takes no edit of a post from one.
  const suggests = useStore((s) => isRemoteShell(s) && aiHandoffOffered(s));
  // Where text a field refused is kept, so it is still there when the post shows again, here or in the writer.
  const home = `entry:${collection.settings.id}:${entry.id}`;
  const alive = () => {
    const c = getState().snapshot?.state.collections;
    return !!c && Object.hasOwn(c, collection.settings.id) && Object.hasOwn(c[collection.settings.id].entries, entry.id);
  };
  // The post's search and sharing settings, and what it falls back to without each.
  const seo: EntrySeo = entry.seo && typeof entry.seo === 'object' ? entry.seo : {};
  // The site's name and description in the post's language (shared/site-text.ts), as its page uses them.
  const language = collectionLanguage(state, collection.settings);
  const defaultTitle = `${entry.title} · ${siteNameIn(state.site, language)}`;
  const siteDescription = siteDescriptionIn(state.site, language);
  const base = publicUrl(state.site);
  // An entry with no page of its own (see pagesPrefix) has no address of its own either.
  const route = entryRoute(collection, entry);
  const ownUrl = base && route !== undefined ? base + routeUrl(route) : null;
  const published = entry.draft === false;
  // Out of drafts but waiting for its time (#5504): the website leaves it out until the first publish after then.
  const scheduled = isScheduledEntry(entry);
  const passworded = entryProtected(state, collection.settings.id);
  // What one entry is called in a sentence: "post", or the collection's own noun.
  const noun = entryNounLower(collection);
  const isImage = (id: string | null | undefined): id is string =>
    !!id && Object.hasOwn(state.assets.assets, id) && state.assets.assets[id].kind === 'image';
  // What a shared link shows without a picture of the post's own: its card picture (its featured image, or a record's
  // photo in a field of its own, #4124), else the site's sharing image.
  const card = cardPicture(state, collection, entry);
  const featured = card.picture.assetId;
  const fieldLabel = card.field ? collection.settings.fields?.[card.field]?.label?.trim() || card.field : '';
  const siteImage = isImage(state.site.socialImage);
  const picker: PictureStandIn = {
    inherited: featured ?? (siteImage ? state.site.socialImage! : null),
    from: !featured ? 'The site’s sharing image.' : fieldLabel ? `The ${noun}’s ${fieldLabel}.` : `The ${noun}’s featured image.`,
    none: 'No sharing image',
    back: !featured
      ? siteImage
        ? 'Use the site’s image'
        : 'Remove image'
      : fieldLabel
        ? `Use the ${fieldLabel}`
        : 'Use the featured image',
    // Over the post alone, as a page's says, beside the way to the site's own.
    choose: `Choose for this ${noun}…`
  };
  const shownId = seo.socialImage || picker.inherited;
  const imageName = shownId && isImage(shownId) ? state.assets.assets[shownId].name : undefined;
  const imageNote = seo.socialImage
    ? `This ${noun}’s own choice for shared links.`
    : featured && fieldLabel
      ? `This ${noun} has no sharing image or featured image of its own, so a shared link shows its ${fieldLabel}. Choose one to use a different image.`
      : featured
        ? `This ${noun} has no sharing image of its own, so a shared link shows its featured image. Choose one to use a different image.`
        : siteImage
          ? `This ${noun} has no sharing image or featured image, so a shared link shows the site’s sharing image. Choose one to use a different image.`
          : `Neither this ${noun} nor the site has a sharing image, so a shared link to it shows no picture.`;
  const crop = useCropWarning(state, shownId);
  const subject = { kind: 'entry' as const, collectionId: collection.settings.id, entryId: entry.id };
  const withAi = !!ai && !textLocked;
  // Each text field's AI action (#3109), named by what the field shows now, typed or saved.
  const aiFor = (field: 'title' | 'description') =>
    ai && withAi ? (
      <SeoFieldAiAction state={state} subject={subject} field={field} shown={ai.typed[field] ?? seo[field]} ai={ai} />
    ) : undefined;
  const guestNote = withAi && suggests ? ' The AI suggests one for you to paste in.' : '';
  /** Save a change, when it changes anything. */
  const change = (c: PostSeoChange) => {
    const edit = postSeoEdit(entry, c);
    return edit ? save(edit) : undefined;
  };
  return (
    <>
      {section(
        'search',
        <LockedFields value={textLocked}>
          {/* What each field is for is behind its ⓘ, as a page's are: under it, only its length meter. */}
          <div data-entry-field="seoTitle" style={{ display: 'contents' }}>
            <Field
              label="Search title"
              action={aiFor('title')}
              hint={<LengthMeter kind="title" doc={doc} />}
              info={`The title search results and the browser tab show. ${textLocked ? 'With none of its own it uses' : 'Leave empty to use'} “${defaultTitle}”.${guestNote}`}
            >
              {/* One line that wraps, as the title above does: a 50 to 70 character title reads whole in the narrow column. */}
              <DraftInput
                wrap
                className="input input-wrap"
                id={ids && `${ids}-title`}
                keep={`${home}:seoTitle`}
                keepWhile={alive}
                value={seo.title ?? ''}
                placeholder={defaultTitle}
                quietCount
                metered
                limit={TEXT_LIMITS.seoTitle}
                onDirty={on.title}
                onCommit={(v) => change({ kind: 'title', text: v })}
              />
            </Field>
          </div>
          <div data-entry-field="seoDescription" style={{ display: 'contents' }}>
            <Field
              label="Description"
              action={aiFor('description')}
              hint={<DescriptionHint doc={doc} docKey={home} inherited={!entry.excerpt?.trim() && !!siteDescription} noun={noun} />}
              info={`What search results and link previews show under the title. ${textLocked ? 'With none of its own it uses' : 'Leave empty to use'} ${
                entry.excerpt?.trim() ? `the ${noun}’s excerpt` : `the site’s description (this ${noun} has no excerpt)`
              }.${guestNote}`}
            >
              <DraftInput
                id={ids && `${ids}-description`}
                keep={`${home}:seoDescription`}
                keepWhile={alive}
                multiline
                rows={3}
                quietCount
                metered
                value={seo.description ?? ''}
                limit={TEXT_LIMITS.pageDescription}
                placeholder={entry.excerpt || siteDescription || `Describe this ${noun}`}
                onDirty={on.description}
                onCommit={(v) => change({ kind: 'description', text: v })}
              />
            </Field>
          </div>
        </LockedFields>
      )}
      {section(
        'sharing',
        <LockedFields value={locked}>
          {/* The post's own choice, or what it follows while it has none: the picker shows both, as a page's does. */}
          <div className="col seo-field-group" style={{ gap: 6 }} data-seo-field="socialImage">
            <fieldset
              className="col seo-field-group"
              disabled={locked}
              style={{ gap: 4 }}
              aria-label={`Sharing image: ${imageName ?? 'none'}`}
              aria-describedby={crop ? cropId : undefined}
            >
              <ImageEditor
                title="Sharing image"
                value={{ assetId: seo.socialImage || null, alt: '' }}
                state={state}
                picture={picker}
                info={locked ? undefined : `${imageNote} ${SHARING_IMAGE_SHAPE}`}
                onChange={(v) => void change({ kind: 'socialImage', assetId: v.assetId })}
              />
            </fieldset>
            {/* While it shows the site's image, that image is changed where the site keeps it, as a page's picker offers. */}
            {!seo.socialImage && !featured && !hostLocked && (
              <div className="field-hint seo-image-status">
                <SiteSettingLink field="socialImage" label={siteImage ? 'Change site image' : 'Set a site image'} />
              </div>
            )}
            {crop && (
              <div className="field-hint" id={cropId}>
                {crop}
              </div>
            )}
          </div>
        </LockedFields>
      )}
      {section(
        'visibility',
        <LockedFields value={hostLocked}>
          <SwitchRow
            id={ids && `${ids}-noindex`}
            checked={!!seo.noindex}
            onChange={(v) => void change({ kind: 'noindex', on: v })}
            label="Hide from search engines"
            hint={
              // A password protected collection's entries (#5515) are left out whatever the switch says. A scheduled
              // entry is not on the website yet, so nobody can open it at its address until its first publish.
              passworded
                ? 'Its collection requires a password, so search engines are asked not to list it whatever this says.'
                : seo.noindex && published && !scheduled
                  ? 'Anyone with the address can still open it'
                  : undefined
            }
            info={
              published && !scheduled
                ? 'When on, search engines are asked not to list it, and the sitemap leaves it out. Anyone with the address can still open it.'
                : 'When on, once it is published, search engines are asked not to list it, and the sitemap leaves it out.'
            }
          />
          <SwitchRow
            checked={!!seo.searchHidden}
            onChange={(v) => void change({ kind: 'searchHidden', on: v })}
            label="Hide from site search"
            info={`When on, this ${noun} is left out of the site’s own search results, whatever search engines are told.`}
          />
          <div data-entry-field="canonical" style={{ display: 'contents' }}>
            <CanonicalUrlField
              id={ids && `${ids}-canonical`}
              keep={`${home}:canonical`}
              keepWhile={alive}
              value={seo.canonical}
              ownUrl={ownUrl}
              what={noun}
              onTyped={on.canonical}
              onCommit={(url) => change({ kind: 'canonical', url })}
            />
          </div>
        </LockedFields>
      )}
      {/* What its page is about (#1913): its collection's type, or one of its own, read with that type's fields. */}
      {hasDetailPages(collection.settings) &&
        section(
          'structured',
          <LockedFields value={hostLocked}>
            <div data-entry-field="structuredType" style={{ display: 'contents' }}>
              <Field
                label="Search engines read it as"
                controlId={ids && `${ids}-type`}
                hint={
                  isEntryStructuredType(seo.structuredType)
                    ? ENTRY_TYPE_FACTS[seo.structuredType].length
                      ? `Its own choice. Its facts are read from the ${ENTRY_STRUCTURED_TYPE_LABELS[seo.structuredType].toLowerCase()} fields chosen in the ${collection.settings.name} settings.`
                      : 'Its own choice.'
                    : `As every ${noun} of ${collection.settings.name} is, set in its settings.`
                }
              >
                <select
                  id={ids && `${ids}-type`}
                  className="select"
                  disabled={hostLocked}
                  value={isEntryStructuredType(seo.structuredType) ? seo.structuredType : ''}
                  onChange={(e) => void change({ kind: 'structuredType', type: (e.target.value || null) as EntryStructuredType | null })}
                >
                  <option value="">{`As its collection says (${ENTRY_STRUCTURED_TYPE_LABELS[collectionEntryType(collection.settings)]})`}</option>
                  {ENTRY_STRUCTURED_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {ENTRY_STRUCTURED_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </LockedFields>
        )}
    </>
  );
}
