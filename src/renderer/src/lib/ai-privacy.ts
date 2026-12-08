/**
 * What the assistant is given of the files and images in a message, said in the same words by Settings and Chat: each
 * fact is what it is about and what happens to it. Settings runs them on as sentences; Chat lists them, one fact a
 * line, so the one an author is looking for (are my image files uploaded?) is found at a glance.
 *
 * A text file attached as source copy (#1925) sends its name and text with the message, like the message's own words.
 * An image attachment sends its name and ID; searching the library also gives text such as its alt suggestion and
 * description (`assetSummary`, agent/tools.ts), so the list is not a closed one (#1144). A library picture the assistant
 * has described goes, as a small copy, only where the chat itself goes (#4267).
 */
import type { DescriberChoice, DescriberRoute } from '@shared/api';
import { choiceIsRoute } from '@shared/auto-alt';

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
  { what: 'Image files', sent: 'are not uploaded with a message.' },
  // A canvas screenshot (#4538) is the one picture that goes: the request it is attached to shows it to the model.
  { what: 'Canvas screenshots you capture', sent: 'are sent with the message, as pictures the model sees.' },
  { what: 'Library images', sent: 'are referred to by ID, with text such as name, alt text and private note.' },
  // Write with AI beside an image's alt text (#4265) sends a library picture at the author's request.
  {
    what: 'Write with AI for alt text',
    sent: 'gives a small copy of that one picture, and for a placed image its page title and nearby words, to the model that describes it, which may be at a provider over the internet, on a server you set up, or on this computer.'
  },
  // The assistant has a picture it places described (#4267), only where the chat itself goes.
  {
    what: 'Library images the assistant describes',
    sent: 'are sent as a small copy, without location or camera details, with the page’s title and language, only where the chat itself goes: to GPT-6 Luna for a chat on OpenAI, to Claude Haiku 5.5 for a chat on Anthropic, or to a local chat’s own model, wherever its server runs. That model writes their alt text. A chat on the free SiteOrigin AI model sends none.'
  }
];

/** Every fact, in the order Chat lists them. */
export const AI_ATTACHMENT_FACTS: readonly AiPrivacyFact[] = [...AI_TEXT_FILE_FACTS, ...AI_IMAGE_FACTS];

const sentences = (facts: readonly AiPrivacyFact[]) => facts.map((f) => `${f.what} ${f.sent}`).join(' ');

export const AI_IMAGE_PRIVACY = sentences(AI_IMAGE_FACTS);

export const AI_TEXT_FILE_PRIVACY = sentences(AI_TEXT_FILE_FACTS);

/**
 * What Write with AI sends of a picture, and to which model, as Settings stand (#4265): said beside the alt text before
 * the first description and in Settings > AI. It is the model a bulk run names too (`DescriberChoice`, #4266), and the
 * description is made by that model alone. Null when no model can describe images (the reason says why).
 */
export function describerPrivacy(c: DescriberChoice): string | null {
  if (!c.ok) return null;
  const to = c.leaves ? `${c.label} at ${c.providerName}, which is not this computer` : `${c.label}, on this computer`;
  return `Write with AI gives a small copy of the picture to ${to}, with the language to write in and, for a placed image, its page title and nearby words.${c.leaves ? '' : ' Nothing leaves this computer.'}`;
}

/**
 * What the switch that writes alt text for new images automatically (#4269) says beside it: where small copies go, with
 * the model the Settings now describe with, or why nothing is written. `on` is the model it was turned on for: Settings
 * that would describe with another pause it until it is turned on for that one. No answer yet (null): it is being asked.
 */
export function autoAltNote(c: DescriberChoice | null, on: DescriberRoute | null): string {
  if (!c) return 'Checking which model would describe new images.';
  if (!c.ok) return on ? `Paused: ${c.message}` : c.message;
  const to = c.leaves ? `${c.label} at ${c.providerName}, which is not this computer` : `${c.label}, on this computer`;
  if (on && !choiceIsRoute(c, on))
    return `Paused, because new images would now go to ${to}. Turn this off and on again to send them there.`;
  return `Images you add, and pictures the assistant adds from the web, get suggested alt text marked for you to check. A small copy of each goes to ${to}.${c.leaves ? '' : ' Nothing leaves this computer.'}`;
}
