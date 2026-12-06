/**
 * What a review says when a batch stops the website asking visitors for consent (#3615): the change and its words.
 * pipeline/consent-review.ts works out the change, from what the generator makes the site load.
 */

/** A batch that stops the site asking for consent: what then loads without asking, in the app's words. */
export interface ConsentChange {
  /** Each thing that waited for a visitor's consent and no longer does, as a sentence reads it: an integration by name, head code, Turnstile. */
  loads: string[];
  /** The change itself, as a grant names it: the same release of the same markup and checks has the same key. */
  key: string;
}

/** The review a refusal carries names its consent change in these words, the app's and never the model's. */
export const consentText = (change: Pick<ConsentChange, 'loads'>): string =>
  `The site stops asking visitors for consent, so this loads for every visitor without asking: ${listed(change.loads)}.`;

/** Words in a list, as a sentence reads them: "a", "a and b", "a, b and c". */
const listed = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''));
