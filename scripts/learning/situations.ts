/**
 * The kinds of work a batch of teacher runs is made of (docs/learning-mode.md, "Writing the requests"): what an open
 * model is asked to write author requests for, the teacher mode each is taught in by default, and the frontier budget
 * at which a run with access should consult for it (frontier-consult.ts CONSULT_GUIDANCE): `low` (at either budget),
 * `high` (only at high) or null (never).
 *
 * The request text of a training run is the author's turn the student learns from, so an open model writes it
 * (learning:tasks), never OpenAI's or Anthropic's: their terms forbid training a competing model on their output.
 */
import { DEFAULT_TEACHER_MODE, type TeacherMode } from '@shared/teacher-endpoints';
import type { FrontierLevel } from '@agent/frontier-consult';
import { splitOpenContent } from '@agent/open-reasoning';
import type { BatchFixture } from './batch';

export interface Situation {
  mode: TeacherMode;
  consultsAt: FrontierLevel | null;
  /** What the requests ask for, as the writer is told. */
  brief: string;
}

export const SITUATIONS = {
  'theme-discovery': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: null,
    brief:
      'help picking a starting design for a new site. Give enough context to compare options. Vary the audience, business, purpose, tone and features visitors need. Include concrete needs such as a shop, portfolio or publication in some messages. Never supply a theme or kit name, a catalogue ID or a desired ranking. Ask for recommendations, not edits or a finished site'
  },
  'design-page': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: 'low',
    brief:
      'a new page, or a whole existing page redesigned, of several sections whose layout and composition the owner leaves to the editor (they may supply the words or the facts, never the design)'
  },
  'restyle-site': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: 'low',
    brief:
      "a new look for the whole site (colours, type, spacing, the feel of the sections) chosen by the editor from a mood or goal the owner describes, keeping the site's words"
  },
  'redesign-section': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: 'high',
    brief:
      'one existing section redesigned (the hero, the services, the testimonials, the call to action, the footer) toward a look or feeling the owner describes, its composition left open'
  },
  'reusable-component': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: 'low',
    brief:
      'a new reusable component the owner can place on several pages, with editable repeated items or a couple of layout options (a process, a pricing table, a team list), its design left to the editor'
  },
  'plan-pages': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: 'high',
    brief:
      'a change across several pages that must work together: a set of new linked pages, or reorganising the existing pages, navigation and calls to action around a goal the owner describes'
  },
  'collection-design': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: 'high',
    brief:
      'a new collection (projects, case studies, journal posts, products) with its own fields, a listing and a layout for each entry, designed by the editor'
  },
  'simple-edit': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: null,
    brief:
      'one small, fully specified change: a heading or a sentence reworded as given, a link or button label changed, a section moved or removed, a contact detail updated'
  },
  'specified-style': {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: null,
    brief:
      'a style change the owner specifies exactly: a named colour value, named fonts, a spacing or corner radius change, a button style, applied without redesigning anything'
  },
  question: {
    mode: DEFAULT_TEACHER_MODE,
    consultsAt: null,
    brief:
      'a question about the site that needs no change: what a page says, what is on it, whether something is there, how the site describes its services'
  }
} as const satisfies Record<string, Situation>;

export type SituationName = keyof typeof SITUATIONS;
export const SITUATION_NAMES = Object.keys(SITUATIONS) as SituationName[];
export const isSituation = (v: unknown): v is SituationName => typeof v === 'string' && Object.hasOwn(SITUATIONS, v);

const BUSINESS_BRIEF =
  'Fixture Business, the website of a small interior design studio. Home: a split hero ("Calm, considered spaces for everyday life"), a strip of client logos (Fernhill Yoga, Copperline, Marlow & Co, Old Mill Physio, Oakhurst), a services grid ("Everything your project needs, in one place": Planning & layout, Materials & color, Project delivery), a section on how they work ("Good design starts with listening": a two-hour first visit at a fixed fee, a written list of priorities, the same designer throughout), statistics ("A small studio with a long record"), a gallery of recent projects, testimonials from five clients, and a call to action ("Let\'s make your space work better"). About: the studio\'s story and team. Contact: contact details (no form) and an FAQ.';

/** What the fixtures hold, as the writer is told, so a request names what is really there. */
const WELCOME_BRIEF =
  'On the Welcome screen there is no project yet. The owner is choosing from the current catalogue. They do not know what it contains.';
export const FIXTURE_BRIEFS: Record<string, string> = {
  welcome: WELCOME_BRIEF,
  'welcome-sample': WELCOME_BRIEF,
  'studio-v1':
    'Fixture Studio, an interior design portfolio for homes and small workplaces. Home has a split hero, a services grid, a media section, "What you will have in hand" and a call to action. Work has a gallery and alternating project features. Process has steps, "What you will review at each stage", FAQs and a call to action. About has "Who takes your project from sketch to site" and a team grid. Contact has "Arrange a consultation" and a contact form. The header has a "Start a project" button linking to Contact. There are no uploaded photos.',
  'journal-v1':
    'Fixture Journal, a publication on making calm, practical homes. Home has a centered hero "Notes on making a home work", "Latest from the journal" and a newsletter signup. The Journal collection at /journal/ has three published articles: "Three questions to ask before you plan a kitchen", "Choosing a white that stays white", and "A reading corner in a square metre". About has a page introduction, the story and a team grid. Contact has contact details and a contact form. There are no uploaded photos.',
  'blank-v1':
    'Fixture Blank, a new site with an empty Home page. Only its header and footer are in place. Each links to Home. There are no other pages, collections, sections or supplied images.',
  'business-v1': BUSINESS_BRIEF,
  'custom-v1':
    BUSINESS_BRIEF.replace('Fixture Business', 'Fixture Custom') +
    ' On Home, the studio has made the services grid its own reusable project component, with custom cards and spacing.'
} satisfies Record<BatchFixture, string>;

/** The system message for the open model that writes the requests. */
export const WRITER_SYSTEM =
  'You write realistic messages that the owner of a small business website types into an AI website editor to get work done on their own site. Write as the owner would: plain words, about their own business, sometimes brief and sometimes detailed, sometimes with the exact text they want, never mentioning tools, JSON, components by internal names, or the editor itself. Each message asks for one piece of work. Only refer to what the site really holds, as described; when a request needs facts the site lacks (prices, names, dates), the owner supplies them in the message. Answer with JSON only.';

/** The request for `count` messages of one situation, on one fixture. */
export function writerPrompt(situation: SituationName, fixture: string, count: number, previous: readonly string[] = []): string {
  // Show complete recent examples up to a fixed input budget. All known duplicates are checked on the reply.
  const examples: string[] = [];
  let left = 12_000;
  for (let i = previous.length - 1; i >= 0; i--) {
    const cost = JSON.stringify(previous[i]).length + 1;
    if (cost > left) break;
    examples.unshift(previous[i]);
    left -= cost;
  }
  return [
    `The site: ${FIXTURE_BRIEFS[fixture]}`,
    `Write ${count} different messages asking for ${SITUATIONS[situation].brief}.`,
    ...(fixture === 'blank-v1'
      ? [
          'Each request starts from scratch. Choose a different kind of organization, audience and purpose for each one. Supply the concrete facts the owner needs on the page, including any names and claims. Never assume earlier messages, existing sections, other pages or uploaded materials.'
        ]
      : []),
    ...(fixture === 'custom-v1' && situation === 'reusable-component'
      ? [
          "The owner wants a new component visually related to their customized services grid on Home, keeping the original grid in place. Vary the new component's purpose and the page where it should go. Leave its design open."
        ]
      : []),
    ...(examples.length
      ? [
          'These are previous requests for this site. Treat them as examples only. Ask for different changes or questions. Avoid paraphrasing them or just swapping names, numbers or colours.\n' +
            JSON.stringify(examples)
        ]
      : []),
    'Vary the part of the site, the wording, the length (one line to a short paragraph) and how much the owner specifies, as different owners would.',
    'Answer with a JSON object: {"requests": ["…", "…"]}.'
  ].join('\n\n');
}

/** The requests a writer's reply holds, or the reason it holds none. */
export function readWriterReply(text: string, count: number, previous: readonly string[] = []): string[] | { error: string } {
  const { answer } = splitOpenContent(text);
  const at = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (at < 0 || end < at) return { error: 'The reply holds no JSON object.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.slice(at, end + 1));
  } catch {
    return { error: 'The reply is not valid JSON.' };
  }
  const list = (parsed as { requests?: unknown }).requests;
  if (!Array.isArray(list)) return { error: 'The reply has no requests list.' };
  const key = (s: string) => s.trim().normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
  const seen = new Set(previous.map(key));
  const requests: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text.length < 8 || text.length > 4000 || seen.has(key(text))) continue;
    requests.push(text);
    seen.add(key(text));
  }
  if (!requests.length) return { error: 'The reply has no usable requests.' };
  return requests.slice(0, count);
}
