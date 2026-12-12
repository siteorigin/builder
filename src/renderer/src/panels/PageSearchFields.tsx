import type { ReactNode } from 'react';
import type { PageDoc, ProjectState } from '@shared/types';
import { isHomeVersion, pageLanguage } from '@shared/languages';
import { defaultPageTitle } from '@shared/sharing';
import { siteDescriptionIn } from '@shared/site-text';
import { publicUrl } from '@shared/public-url';
import { routeUrl } from '@shared/routes';
import { pageProtected } from '@shared/route-protection';
import { TEXT_LIMITS } from '@shared/text-limits';
import { pageAlive, type PageUpd } from '../lib/page-settings';
import { DraftInput, Field, LockedFields, SwitchRow, useLockedFields } from '../components/ui';
import { useStore } from '../store';
import { guestSeoScope } from '../lib/remote-session';
import { CanonicalUrlField, RevisionDateField } from '../components/SeoFields';
import { SHARING_IMAGE_SHAPE, sharingView } from '../lib/sharing';
import type { DocumentPreview } from '../lib/seo-preview';
import { ImageEditor } from './PropEditors';
import { SiteSettingLink, useCropWarning } from './SharingPreview';
import { DescriptionHint, LengthMeter, SeoFieldAiAction, type SeoFieldAi, type TypedSeoOn } from './SeoPreview';

/** A part of a document's search settings, for a place that sets each part apart. */
export type SeoFieldPart = 'search' | 'sharing' | 'visibility' | 'structured';
/**
 * Lays out one part's fields: the SEO view puts each part in a titled card of its own (Site settings' card); the
 * Inspector and the post writer, which leave it out, run them on as one list.
 */
export type SeoFieldSection = (part: SeoFieldPart, fields: ReactNode) => ReactNode;
const runOn: SeoFieldSection = (_, fields) => fields;

/**
 * A page's Search & sharing settings: its search title (the browser tab's too) and description with their length meters, sharing image,
 * canonical URL, whether search engines and the site's own search list it, and when it was last revised. They are the
 * same fields in the Inspector and the SEO view (#702), saving through `upd` alike. Text typed and not saved yet is
 * reported through `on`, for the previews; `doc` is what those previews show, for the meters. Text refused for being
 * too long is kept under the page's own place, so the field finds it again wherever it next shows. `ids` starts each
 * field's id, so the two places never share one. `ai` puts Write or Improve with AI on the search title and
 * description (#3109). A live session's guest writes only what its role does
 * (guestSeoScope, #2187): the rest shows, locked.
 */
export function PageSearchFields({
  page,
  state,
  draft,
  upd,
  on,
  doc,
  ids = 'page-seo',
  ai,
  section = runOn
}: {
  page: PageDoc;
  state: ProjectState;
  draft: boolean;
  upd: PageUpd;
  on: TypedSeoOn;
  doc: DocumentPreview | null;
  ids?: string;
  ai?: SeoFieldAi;
  section?: SeoFieldSection;
}) {
  const outer = useLockedFields();
  const scope = useStore(guestSeoScope);
  const textLocked = outer || scope === 'none';
  const locked = outer || (scope !== 'all' && scope !== 'sharing');
  const hostLocked = outer || scope !== 'all';
  // The way to the site's image, a link away from every page, one with its own too (page-sharing e2e).
  const siteImageLink = !hostLocked;
  // How a shared link to the page looks, and whose sharing image it carries.
  const sharing = sharingView(state, page);
  const crop = useCropWarning(state, page.seo.socialImage || sharing.picker.inherited);
  const imageDescribedBy =
    [sharing.imageStatus && `${ids}-image-status`, crop && `${ids}-image-crop`].filter(Boolean).join(' ') || undefined;
  const base = publicUrl(state.site);
  const ownUrl = base ? base + routeUrl(page.route) : null;
  const passworded = pageProtected(state, page);
  // What results and the browser tab show while it has no title of its own, said in the field too.
  const defaultTitle = defaultPageTitle(state, page);
  // The site's description in the page's language, which it falls back to.
  const siteDescription = siteDescriptionIn(state.site, pageLanguage(state.site, page));
  // Locked, the explanation says which image is in use, never what to do about it.
  const imageInfo = `${hostLocked ? sharing.imageNote.replace(/ Choose (one|another)[^.]*\.$/, '') : sharing.imageNote} ${SHARING_IMAGE_SHAPE}`;
  // Each text field's AI action (#3109), named by what the field shows now, typed or saved.
  const aiFor = (field: 'title' | 'description') =>
    ai && !textLocked ? (
      <SeoFieldAiAction
        state={state}
        subject={{ kind: 'page', pageId: page.id }}
        field={field}
        shown={ai.typed[field] ?? page.seo[field]}
        ai={ai}
      />
    ) : undefined;
  return (
    <>
      {section(
        'search',
        <LockedFields value={textLocked}>
          <Field
            label="Search title"
            action={aiFor('title')}
            hint={<LengthMeter kind="title" doc={doc} />}
            info={
              page.seo.title
                ? `The title search results and the browser tab show. ${textLocked ? 'With none of its own it uses' : 'Leave empty to use'} “${defaultTitle}”.`
                : 'The title search results and the browser tab show.'
            }
          >
            {/* One line that wraps, as a post's title does: a 50 to 70 character title reads whole in the narrow column. */}
            <DraftInput
              prose
              wrap
              className="input input-wrap"
              id={`${ids}-title`}
              limit={TEXT_LIMITS.seoTitle}
              keep={`page:${page.id}:seoTitle`}
              keepWhile={pageAlive(page.id)}
              value={page.seo.title ?? ''}
              placeholder={defaultTitle}
              quietCount
              metered
              onDirty={on.title}
              onCommit={(v) => upd({ seoTitle: v }, 'Change browser title')}
            />
          </Field>
          <Field
            label="Description"
            action={aiFor('description')}
            hint={
              <DescriptionHint
                doc={doc}
                docKey={`page:${page.id}`}
                inherited={!!siteDescription && !isHomeVersion(state, page.id)}
                noun="page"
              />
            }
            info={
              page.seo.description
                ? `What search results and link previews show under the title. ${textLocked ? 'With none of its own it uses' : 'Leave empty to use'} the site’s description.`
                : 'What search results and link previews show under the title.'
            }
          >
            <DraftInput
              prose
              id={`${ids}-description`}
              multiline
              rows={3}
              quietCount
              metered
              limit={TEXT_LIMITS.pageDescription}
              keep={`page:${page.id}:description`}
              keepWhile={pageAlive(page.id)}
              value={page.seo.description ?? ''}
              placeholder={siteDescription || 'Describe this page'}
              onDirty={on.description}
              onCommit={(v) => upd({ description: v }, 'Change page description')}
            />
          </Field>
        </LockedFields>
      )}
      {section(
        'sharing',
        <LockedFields value={locked}>
          {/* The page's own choice, or the site's while it has none: the picker shows both, and Use the site’s image returns to it. */}
          <div className="col seo-field-group" style={{ gap: 6 }} data-seo-field="socialImage">
            <fieldset
              className="col seo-field-group"
              disabled={locked}
              style={{ gap: 4 }}
              aria-label={`Sharing image: ${sharing.imageName ?? 'none'}`}
              aria-describedby={imageDescribedBy}
            >
              <ImageEditor
                title="Sharing image"
                value={{ assetId: page.seo.socialImage || null, alt: '' }}
                state={state}
                picture={sharing.picker}
                info={locked ? undefined : imageInfo}
                onChange={(v) =>
                  upd(
                    { socialImage: v.assetId },
                    v.assetId ? 'Change sharing image' : sharing.picker.inherited ? 'Use the site’s sharing image' : 'Remove sharing image'
                  )
                }
              />
            </fieldset>
            {/* One line for what the picker can't show itself, with the way to the site's image, which only the host
            changes. Locked, the picker says whose image it is, and there is nothing to change. */}
            {(sharing.imageStatus || siteImageLink) && (
              <div className="field-hint seo-image-status">
                {sharing.imageStatus && <span id={`${ids}-image-status`}>{sharing.imageStatus}</span>}
                {siteImageLink && (
                  <SiteSettingLink field="socialImage" label={sharing.imageSource === 'none' ? 'Set a site image' : 'Change site image'} />
                )}
              </div>
            )}
            {crop && (
              <div className="field-hint" id={`${ids}-image-crop`}>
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
            id={`${ids}-noindex`}
            checked={!!page.seo.noindex}
            onChange={(v) => upd({ noindex: v })}
            label="Hide from search engines"
            hint={
              // A password protected page (#5515) is left out whatever the switch says: the cause is named here, so an
              // off switch never reads as the page being listed.
              passworded
                ? 'It requires a password, so search engines are asked not to list it whatever this says.'
                : page.seo.noindex && !draft
                  ? 'Anyone with the address can still open it'
                  : undefined
            }
            info={
              page.seo.noindex
                ? draft
                  ? 'Once the page is published, search engines are asked not to list it. Anyone with the address can still open it.'
                  : 'Search engines are asked not to list this page.'
                : draft
                  ? 'Once published, anyone with the address can open this page. Turn this on to ask search engines not to list it.'
                  : 'Turn it on to ask search engines not to list this page. Anyone with the address can still open it.'
            }
          />
          <SwitchRow
            checked={!!page.seo.searchHidden}
            onChange={(v) => upd({ searchHidden: v })}
            label="Hide from site search"
            info={
              draft
                ? 'Once published, hides the page from this site’s own search. Search engines follow the setting above.'
                : 'Hides the page from this site’s own search. Search engines follow the setting above.'
            }
          />
          <CanonicalUrlField
            id={`${ids}-canonical`}
            keep={`page:${page.id}:canonical`}
            keepWhile={pageAlive(page.id)}
            value={page.seo.canonical}
            ownUrl={ownUrl}
            what="page"
            onTyped={on.canonical}
            onCommit={(url) => upd({ canonical: url }, url ? 'Change canonical URL' : 'Clear canonical URL')}
          />
          <RevisionDateField
            id={`${ids}-updated`}
            label="Last revised"
            info="When the page’s content last changed, for the sitemap."
            value={page.updatedAt}
            onSet={(v) => upd({ updatedAt: v }, 'Change revision date')}
            onClear={() => upd({ updatedAt: null }, 'Clear revision date')}
          />
        </LockedFields>
      )}
    </>
  );
}
