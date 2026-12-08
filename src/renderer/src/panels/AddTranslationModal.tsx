import { useEffect, useMemo, useState } from 'react';
import { Languages } from 'lucide-react';
import { pageLanguage } from '@shared/languages';
import {
  languageName,
  liveOldAddresses,
  setLanguageKeys,
  translationAddress,
  translationCopyProblem,
  translationLanguageProblem
} from '@shared/translation-copy';
import { normalizeRoute } from '@shared/routes';
import { isDraftPage } from '@engine/published-state';
import { applyOps, getState, setState, toast, useStore } from '../store';
import { Field, Modal } from '../components/ui';
import { BlockedNote, BlockedStatus } from '../components/BlockedNote';
import { projectBlock } from '../lib/blocked';
import { selectPage, setMode } from '../lib/actions';
import { isImeComposing } from '../lib/ime';
import { languageCodeFor } from './site-details';
import { LanguageSuggestions } from './LanguageSuggestions';
import { Badge, SafeButton } from './Dialogs';

/** The language as typed, by name ("Spanish") or code ("es"), as the code the page saves. */
const codeOf = (typed: string) => languageCodeFor(typed) ?? typed.trim();

/**
 * Add translation (#4164): the page's version in another language, made in one step from the page's options in Pages
 * or its Language settings. The author picks the language and can change the suggested title and address; the copy is
 * linked to the page as its translation, opens ready to translate, and is one Undo.
 */
export function AddTranslationModal({ pageId }: { pageId: string }) {
  const snap = useStore((s) => s.snapshot);
  const runStatus = useStore((s) => s.runStatus);
  const st = snap?.state;
  const page = st && Object.hasOwn(st.pages, pageId) ? st.pages[pageId] : undefined;
  const [language, setLanguage] = useState('');
  // The title is the page's own until the author types another, so a rename meanwhile is followed.
  const [typedTitle, setTitle] = useState<string | null>(null);
  // A language half typed ("Span") isn't wrong yet: its problem shows once the author leaves the field or tries to add.
  const [leftLanguage, setLeftLanguage] = useState(false);
  // The address follows the language chosen until the author types one of their own.
  const [route, setRoute] = useState<string | null>(null);
  const [draft, setDraft] = useState(true);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => setState({ modal: null });
  // The page was removed meanwhile (an undo, the AI): there is nothing to translate.
  useEffect(() => {
    if (st && !page) setState({ modal: null });
  }, [st, page]);
  // Worked out once per project state, as the address is checked on every key.
  const kept = useMemo(() => (st ? liveOldAddresses(st) : new Set<string>()), [st]);
  if (!snap || !st || !page) return null;
  const title = typedTitle ?? page.title;
  const code = codeOf(language);
  const languageProblem = translationLanguageProblem(st, page, code);
  const suggested = languageProblem ? '' : translationAddress(st, page, code);
  const address = route ?? suggested;
  const routeProblem = languageProblem ? null : (translationCopyProblem(st, page, code, address, kept)?.message ?? null);
  const titleProblem = title.trim() ? null : 'A page needs a title.';
  const shownLanguageProblem = (leftLanguage && language.trim()) || tried ? languageProblem : null;
  const hold = projectBlock(snap, 'add a translation', runStatus);
  // The languages the page and its versions have already aren't suggested: each would be refused.
  const have = setLanguageKeys(st, page);
  const name = languageProblem ? null : languageName(code);
  const own = languageName(pageLanguage(st.site, page));
  const add = async () => {
    setTried(true);
    if (busy || hold || languageProblem || routeProblem || titleProblem) return;
    setBusy(true);
    let r: Awaited<ReturnType<typeof applyOps>> = null;
    try {
      r = await applyOps(
        [
          {
            type: 'page.duplicate',
            pageId,
            title: title.trim(),
            ...(draft && !isDraftPage(st, page) ? { draft: true } : {}),
            translation: { language: code, route: normalizeRoute(address) }
          }
        ],
        `Add ${name} version of ${page.title}`,
        undefined,
        snap.revision
      );
    } finally {
      setBusy(false);
    }
    const id = r?.[0]?.pageId as string | undefined;
    if (!id) return;
    close();
    selectPage(id);
    // Ready to translate: the page opens for editing, and its row shows in Pages, clearing a find that would hide it.
    if (getState().mode !== 'edit') setMode('edit');
    const reveal = getState().pageReveal;
    if (reveal?.pageId === id) setState({ pageReveal: { ...reveal, find: true } });
    toast(
      draft
        ? `Added the ${name} version of ${page.title} as a draft. Translate it, then publish it.`
        : `Added the ${name} version of ${page.title}. Translate it on the page.`,
      'info'
    );
  };
  const onEnter = (e: React.KeyboardEvent) => e.key === 'Enter' && !isImeComposing(e) && void add();
  return (
    <Modal
      title={`Add a translation of “${page.title}”`}
      describedBy={`add-translation-desc${hold ? ' add-translation-held' : ''}`}
      icon={<Badge icon={<Languages />} />}
      onClose={close}
      busy={busy}
      footer={
        <>
          {hold && <BlockedNote block={hold} id="add-translation-held" live={false} className="foot-blocked" />}
          <BlockedStatus block={hold} lifted="You can add a translation now." />
          <span className="grow" />
          <SafeButton onClick={close} disabled={busy}>
            Cancel
          </SafeButton>
          <button
            className="btn btn-primary"
            data-add-translation-submit
            onClick={() => void add()}
            disabled={busy || !!hold}
            aria-describedby={hold ? 'add-translation-held' : undefined}
          >
            Add translation
          </button>
        </>
      }
    >
      <div className="confirm page-dialog">
        <p id="add-translation-desc" className="confirm-lead">
          A copy of “{page.title}” ({own}) in another language, linked to it as its translation, so search engines show each visitor theirs.
        </p>
        <Field label="Language" error={shownLanguageProblem} hint={!shownLanguageProblem && name ? name : undefined}>
          <input
            className="input"
            autoFocus
            readOnly={busy}
            aria-required="true"
            data-add-translation-language
            list="add-translation-languages"
            value={language}
            placeholder="e.g. Spanish or es"
            onChange={(e) => (setLanguage(e.target.value), setLeftLanguage(false))}
            onBlur={() => setLeftLanguage(true)}
            onKeyDown={onEnter}
          />
        </Field>
        <LanguageSuggestions id="add-translation-languages" exclude={have} />
        <Field label="Title" error={tried ? titleProblem : null}>
          <input
            className="input"
            readOnly={busy}
            aria-required="true"
            data-add-translation-title
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={onEnter}
          />
        </Field>
        <Field
          label="Address"
          error={routeProblem}
          hint={!routeProblem && address && normalizeRoute(address) !== address ? `Saved as ${normalizeRoute(address)}` : undefined}
        >
          <input
            className="input"
            readOnly={busy}
            aria-required="true"
            data-add-translation-route
            value={address}
            placeholder={languageProblem ? 'Chosen with the language' : undefined}
            onChange={(e) => setRoute(e.target.value)}
            onKeyDown={onEnter}
          />
        </Field>
        {!isDraftPage(st, page) && (
          <div className="page-dialog-option">
            <label>
              <input
                type="checkbox"
                data-add-translation-draft
                checked={draft}
                disabled={busy}
                onChange={(e) => setDraft(e.target.checked)}
              />
              <span>Keep it out of the website until it is translated</span>
            </label>
          </div>
        )}
      </div>
    </Modal>
  );
}
