import { useRef, useState } from 'react';
import { planPageAddress } from '@shared/page-address';
import { pagesWithin, routeFolder, routeLeaf } from '@shared/page-tree';
import { wasPublishedFor } from '@shared/published';
import type { PageDoc, ProjectState } from '@shared/types';
import { followsPageOrder } from '@engine/header-order';
import { pageAlive, type PageUpd } from '../lib/page-settings';
import { openEditorDestination } from '../lib/open-destination';
import { useStore } from '../store';
import { DraftInput, Field, type DraftHandle } from './ui';

/** What a change of address also does, when it does more than move the page: one line under the field, or nothing. */
function addressNote(published: boolean, inside: number): string | undefined {
  const parts = [
    published ? 'Old address still works' : '',
    inside ? `moves ${inside === 1 ? '1 page' : `${inside} pages`} inside` : ''
  ].filter(Boolean);
  if (!parts.length) return undefined;
  // Two separate facts, so two sentences.
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('. ');
}

/**
 * The address typed in the field of a page at `route`: a last part alone ("lawn-care", or "lawn-care/" as the field
 * writes addresses) names the page's new place in its folder, so for "/services/garden-care/" it is
 * "/services/lawn-care/", never the top level. An address starting with a slash, or with one inside it, is taken whole:
 * "/lawn-care/" moves the page to the top level.
 */
export function typedAddress(route: string, text: string): string {
  const folder = routeFolder(route);
  const name = text.trim().replace(/\/+$/, '');
  return folder && name && !name.includes('/') ? `${folder}${name}` : text;
}

/**
 * A page's address, wherever it is edited: the Inspector and the SEO view. Why a typed address can't be saved shows
 * beside it while the text stays, and the text is kept under the page's own place, so the field finds it again wherever
 * it next shows. `lockedBecause` shows the saved address read-only, with that reason.
 */
export function PageAddressField(props: Props) {
  // Made Home (or another page shown), the field is another one: a reason given for the last one's text goes with it.
  return <AddressField key={`${props.page.id}:${props.page.id === props.state.site.homePageId}`} {...props} />;
}

type Props = { page: PageDoc; state: ProjectState; upd: PageUpd; id?: string; lockedBecause?: string };

function AddressField({ page, state, upd, id, lockedBecause }: Props) {
  const isHome = page.id === state.site.homePageId;
  const [error, setError] = useState<string | null>(null);
  const handle = useRef<DraftHandle | null>(null);
  const folder = routeFolder(page.route);
  // Inside another page, the field says where a name typed alone puts it (#3096).
  const note = [
    addressNote(wasPublishedFor(state, page.route, page.id), pagesWithin(state.pages, page.id).length),
    folder ? `A name alone stays inside ${folder}` : ''
  ]
    .filter(Boolean)
    .join('. ');
  const hint = isHome ? 'The home page is always at /' : (lockedBecause ?? (note || undefined));
  return (
    <Field
      label="Address"
      error={
        isHome || lockedBecause || !error ? null : (
          <span role="alert">
            {error}{' '}
            <span className="field-saved">
              Not saved: <bdi>{page.route}</bdi> is still saved.
            </span>{' '}
            {/* The way back to the saved address, in sight wherever the refused text is kept (#3096): Esc does it too.
                Pressed, it leaves the caret where it is, so a field still being typed in is never left (and saved) first. */}
            <button
              type="button"
              className="link-btn field-fix"
              aria-label={`Put back ${page.route}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handle.current?.discard()}
            >
              Put it back
            </button>
          </span>
        )
      }
      hint={hint}
      info={
        isHome || lockedBecause
          ? undefined
          : `Change it and links on this site follow. ${folder ? `To move it to the top level, type its whole address, such as /${routeLeaf(page.route)}/. ` : ''}${followsPageOrder(state) ? 'Its link stays in the same part of the header menu, in the order the pages are listed.' : 'The page keeps its place in the header menu.'}`
      }
    >
      {isHome ? (
        <input id={id} className="input" value="/" readOnly aria-label="Page address" />
      ) : lockedBecause ? (
        <input id={id} className="input" value={page.route} readOnly aria-label="Page address" />
      ) : (
        <DraftInput
          id={id}
          value={page.route}
          handle={handle}
          keep={`page:${page.id}:route`}
          // Kept while the page can still take an address: not once it is Home, which is always at "/".
          keepWhile={() => pageAlive(page.id)() && useStore.getState().snapshot?.state.site.homePageId !== page.id}
          // Refused text kept for the page once another one is selected is gone back to on the page's own settings.
          reopen={() => openEditorDestination({ kind: 'pageSeo', pageId: page.id, field: 'route' })}
          check={(v) => {
            const plan = planPageAddress(state, page.id, typedAddress(page.route, v));
            return 'error' in plan ? { message: plan.error } : null;
          }}
          onProblem={(p) => setError(p?.message ?? null)}
          onCommit={(v) => upd({ route: typedAddress(page.route, v) }, 'Change page address')}
          ariaLabel="Page address"
        />
      )}
    </Field>
  );
}
