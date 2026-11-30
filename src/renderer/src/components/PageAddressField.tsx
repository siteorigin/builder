import { useState } from 'react';
import { planPageAddress } from '@shared/page-address';
import { pagesWithin } from '@shared/page-tree';
import { wasPublishedFor } from '@shared/published';
import type { PageDoc, ProjectState } from '@shared/types';
import { followsPageOrder } from '@engine/header-order';
import { pageAlive, type PageUpd } from '../lib/page-settings';
import { useStore } from '../store';
import { DraftInput, Field } from './ui';

/** What a change of address also does, when it does more than move the page: one line under the field, or nothing. */
function addressNote(published: boolean, inside: number): string | undefined {
  const parts = [published ? 'Old address still works' : '', inside ? `moves ${inside === 1 ? '1 page' : `${inside} pages`} inside` : ''].filter(Boolean);
  if (!parts.length) return undefined;
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/**
 * A page's address, wherever it is edited: the Inspector and the SEO view. Why a typed address can't be saved shows
 * beside it while the text stays, and the text is kept under the page's own place, so the field finds it again wherever
 * it next shows. `lockedBecause` shows the saved address read-only, with that reason.
 */
export function PageAddressField({ page, state, upd, id, lockedBecause }: { page: PageDoc; state: ProjectState; upd: PageUpd; id?: string; lockedBecause?: string }) {
  const isHome = page.id === state.site.homePageId;
  // A reason is kept with the field it was given for: made Home (or another page shown), the field is another one. Held
  // so rather than cleared by an effect, which would run after a field taking up refused text had just said why.
  const place = `${page.id}:${isHome}`;
  const [problem, setProblem] = useState<{ place: string; message: string } | null>(null);
  const error = problem?.place === place ? problem.message : null;
  const hint = isHome ? 'The home page is always at /' : lockedBecause ?? addressNote(wasPublishedFor(state, page.route, page.id), pagesWithin(state.pages, page.id).length);
  return (
    <Field
      label="Address"
      error={isHome || lockedBecause ? null : error}
      hint={hint}
      info={isHome || lockedBecause ? undefined : `Change it and links on this site follow. ${followsPageOrder(state) ? 'Its link stays in the same part of the header menu, in the order the pages are listed.' : 'The page keeps its place in the header menu.'}`}
    >
      {isHome ? (
        <input id={id} className="input" value="/" readOnly aria-label="Page address" />
      ) : lockedBecause ? (
        <input id={id} className="input" value={page.route} readOnly aria-label="Page address" />
      ) : (
        <DraftInput
          id={id}
          value={page.route}
          keep={`page:${page.id}:route`}
          // Kept while the page can still take an address: not once it is Home, which is always at "/".
          keepWhile={() => pageAlive(page.id)() && useStore.getState().snapshot?.state.site.homePageId !== page.id}
          check={(v) => {
            const plan = planPageAddress(state, page.id, v);
            return 'error' in plan ? { message: plan.error } : null;
          }}
          onProblem={(p) => setProblem(p ? { place, message: p.message } : null)}
          onCommit={(v) => upd({ route: v }, 'Change page address')}
          ariaLabel="Page address"
        />
      )}
    </Field>
  );
}
