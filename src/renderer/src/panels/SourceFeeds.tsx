/**
 * The feeds a website names (#4557), as Connect external source shows them once a Test of the website's address has
 * read its page: each with what the site calls it, what kind of feed it is and its address, for the author to choose
 * one, which takes the website's place in the address box. A Test of the feed then reads its items.
 */
import type { FeedChoice, FeedFormat } from '@shared/feed-source';

const FORMAT_WORDS: Readonly<Record<FeedFormat, string>> = { rss: 'RSS', atom: 'Atom', rdf: 'RSS 1.0' };

export function FeedChooser({ choice, onChoose }: { choice: FeedChoice; onChoose: (url: string) => void }) {
  const one = choice.feeds.length === 1;
  return (
    <section className="sd-feeds" aria-label="The website’s feeds" data-testid="source-feeds">
      <p className="sd-part-hint">
        {one
          ? 'This website names one feed. Use it, then test the settings to read its posts.'
          : `This website names ${choice.feeds.length} feeds. Choose the one to read, then test the settings to read its posts.`}
      </p>
      <ul className="sd-feeds-list">
        {choice.feeds.map((f) => (
          <li key={f.url} className="sd-feed">
            <div className="sd-feed-text">
              <span className="sd-feed-title">{f.title ?? `${FORMAT_WORDS[f.format]} feed`}</span>
              <span className="badge">{FORMAT_WORDS[f.format]}</span>
              <code className="sd-feed-url">{f.url}</code>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => onChoose(f.url)}
              aria-label={`Use ${f.title ?? `${FORMAT_WORDS[f.format]} feed`}, ${f.url}`}
            >
              Use this feed
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
