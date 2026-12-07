/**
 * What the assistant is given of the files and images in a message, said in the same words by Settings and Chat: each
 * fact is what it is about and what happens to it. Settings runs them on as sentences; Chat lists them, one fact a
 * line, so the one an author is looking for (are my image files uploaded?) is found at a glance.
 *
 * A text file attached as source copy (#1925) sends its name and text with the message, like the message's own words.
 * An image attachment sends its name and ID; searching the library also gives text such as its alt suggestion and
 * description (`assetSummary`, agent/tools.ts), so the list is not a closed one (#1144).
 */
export interface AiPrivacyFact {
  /** What the fact is about, which leads its line. */
  what: string;
  /** What is sent of it, continuing the sentence. */
  sent: string;
}

export const AI_TEXT_FILE_FACTS: readonly AiPrivacyFact[] = [
  { what: 'Text files you attach', sent: 'are sent with their names and contents.' }
];

export const AI_IMAGE_FACTS: readonly AiPrivacyFact[] = [
  { what: 'Image files', sent: 'are not uploaded.' },
  // A canvas screenshot (#4538) is the one picture that goes: the request it is attached to shows it to the model.
  { what: 'Canvas screenshots you capture', sent: 'are sent with the message, as pictures the model sees.' },
  { what: 'Library images', sent: 'are referred to by ID, with text such as name, alt text and private note.' }
];

/** Every fact, in the order Chat lists them. */
export const AI_ATTACHMENT_FACTS: readonly AiPrivacyFact[] = [...AI_TEXT_FILE_FACTS, ...AI_IMAGE_FACTS];

const sentences = (facts: readonly AiPrivacyFact[]) => facts.map((f) => `${f.what} ${f.sent}`).join(' ');

export const AI_IMAGE_PRIVACY = sentences(AI_IMAGE_FACTS);

export const AI_TEXT_FILE_PRIVACY = sentences(AI_TEXT_FILE_FACTS);
