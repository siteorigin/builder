/**
 * The Studio Help an answer was given from (#5815), under the answer: each section the run read, as a row that opens
 * Studio Help at that heading, and once per answer the place a section can take the person (DestinationAction), the
 * same button and the same checks Help itself offers. Used by the editor's chat (a plain reply and a result card alike)
 * and Welcome's.
 *
 * What a row says comes from the installed Help, never the answer: a stored answer keeps only references
 * (storedHelpSources), each read here in the editor's language. A reference no section has any more (Help changed with
 * an update) is left out, and so is anything that isn't a reference. Reading starts no search and no model: it is the
 * reader's own lookup. A row only opens Help, and only while the answer is still on screen as it was.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronRight } from 'lucide-react';
import { storedHelpSources } from '@shared/help-docs/ref';
import type { HelpDestination } from '@shared/help-docs/destinations';
import { editorDirection, type EditorLocale } from '@shared/i18n/locales';
import { dialogOpener, openDialogs } from './ui';
import { DestinationAction } from './DestinationAction';
import { offeredDestination, type DestinationContext, type HelpHere } from '../lib/help-destinations';
import { useI18n } from '../lib/i18n';
import { api, getConfirm, getState, setState } from '../store';

/** A cited section as the installed Help names it now, with the place it can take the person from here. */
interface Cited {
  ref: string;
  /** The section's heading, or the article's title for its opening. */
  title: string;
  /** The language the title is in: the editor's when the section is translated, otherwise English. */
  locale: EditorLocale;
  /** The first place this answer offers to go, under the first section that names it: each place once. */
  destination: HelpDestination | null;
}

/** What has been read for the answer's references (`refs`, joined), in one language. */
interface Read {
  refs: string;
  cited: Cited[];
}

/**
 * `sources`: what the answer carries, as stored. `here`: where the answer is shown, which says where its sections can
 * take the person. `guard`: asked as a row or its action is pressed, it answers whether the answer is still the one on
 * screen as it was then, asked again then and after every wait in between.
 */
export function HelpSources({ sources, here, guard }: { sources: unknown; here: HelpHere; guard?: () => () => boolean }) {
  const { t, locale } = useI18n('help');
  const refs = useMemo(() => storedHelpSources(sources).map((s) => s.ref), [sources]);
  const joined = refs.join('\n');
  const key = `${locale}\n${joined}`;
  const [read, setRead] = useState<Read | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  useEffect(() => {
    if (!refs.length) return;
    let current = true;
    void Promise.all(refs.map((ref) => api.help.read(ref, locale).catch(() => null))).then((answers) => {
      if (!current) return;
      const offered = new Set<HelpDestination>();
      const cited: Cited[] = [];
      for (const [i, answer] of answers.entries()) {
        // Only the very section cited: an article's opening read for a section that has gone is another section.
        if (answer?.status !== 'ok' || answer.section.ref !== refs[i]) continue;
        const s = answer.section;
        let destination = offeredDestination(s.destinations, here.surface);
        if (destination && offered.has(destination)) destination = null;
        if (destination) offered.add(destination);
        cited.push({ ref: s.ref, title: s.anchor === null ? s.articleTitle : s.heading, locale: s.locale, destination });
      }
      setRead({ refs: joined, cited });
    });
    return () => void (current = false);
    // `key` is the references and the language; `here` is fixed for the surface showing the answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // In another language the rows read so far stay, the same elements, until the new words come: focus on one, or a
  // dialog it opened that gives focus back to it, keeps its place.
  const cited = read?.refs === joined ? read.cited : [];
  if (!cited.length) return null;
  /** From a press: whether the answer is still as it was shown then. */
  const standing = () => {
    const still = guard?.();
    return () => live.current && (still?.() ?? true);
  };
  const openHelp = (ref: string) => {
    if (!standing()() || getState().modal || getConfirm() || openDialogs.length) return;
    setState({ modal: { kind: 'help', ref } });
  };
  const context = (): DestinationContext => ({
    surface: here.surface,
    opener: dialogOpener(),
    replacing: null,
    still: standing(),
    ...(here.openWelcomeGuide ? { openWelcomeGuide: here.openWelcomeGuide } : {})
  });
  return (
    <ul className="help-sources" aria-label={t('sources.label')}>
      {cited.map((c) => (
        <li key={c.ref} data-help-source={c.ref}>
          <button type="button" className="location-link help-source-link" onClick={() => openHelp(c.ref)}>
            <span className="location-icon" aria-hidden="true">
              <BookOpen />
            </span>
            <span className="location-text">
              <span className="location-path" {...(c.locale === locale ? {} : { lang: c.locale, dir: editorDirection(c.locale) })}>
                {c.title}
              </span>
              <span className="location-where">{t('sources.read')}</span>
            </span>
            <ChevronRight className="change-go help-source-go" aria-hidden="true" />
          </button>
          {c.destination && <DestinationAction destination={c.destination} surface={here.surface} context={context} from="answer" />}
        </li>
      ))}
    </ul>
  );
}
