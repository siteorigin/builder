/**
 * The kinds of work a batch of teacher runs is made of (docs/learning-mode.md, "Writing the requests"): what an open
 * model is asked to write author requests for, the teacher mode each is taught in by default, and the frontier budget
 * at which a run with access should consult for it (frontier-consult.ts CONSULT_GUIDANCE): `low` (at either budget),
 * `high` (only at high) or null (never).
 *
 * The request text of a training run is the author's turn the student learns from, so an open model writes it
 * (learning:tasks), never OpenAI's or Anthropic's: their terms forbid training a competing model on their output.
 */
import type { TeacherMode } from '@shared/teacher-endpoints';
import type { FrontierLevel } from '@agent/frontier-consult';

export interface Situation {
  mode: TeacherMode;
  consultsAt: FrontierLevel | null;
  /** What the requests ask for, as the writer is told. */
  brief: string;
}

export const SITUATIONS = {
  'design-page': {
    mode: 'strong',
    consultsAt: 'low',
    brief:
      'a new page, or a whole existing page redesigned, of several sections whose layout and composition the owner leaves to the editor (they may supply the words or the facts, never the design)'
  },
  'restyle-site': {
    mode: 'strong',
    consultsAt: 'low',
    brief:
      "a new look for the whole site (colours, type, spacing, the feel of the sections) chosen by the editor from a mood or goal the owner describes, keeping the site's words"
  },
  'redesign-section': {
    mode: 'strong',
    consultsAt: 'high',
    brief:
      'one existing section redesigned (the hero, the services, the testimonials, the call to action, the footer) toward a look or feeling the owner describes, its composition left open'
  },
  'reusable-component': {
    mode: 'strong',
    consultsAt: 'high',
    brief:
      'a new reusable component the owner can place on several pages, with editable repeated items or a couple of layout options (a process, a pricing table, a team list), its design left to the editor'
  },
  'plan-pages': {
    mode: 'strong',
    consultsAt: 'high',
    brief:
      'a change across several pages that must work together: a set of new linked pages, or reorganising the existing pages, navigation and calls to action around a goal the owner describes'
  },
  'collection-design': {
    mode: 'strong',
    consultsAt: 'high',
    brief:
      'a new collection (projects, case studies, journal posts, products) with its own fields, a listing and a layout for each entry, designed by the editor'
  },
  'simple-edit': {
    mode: 'fast',
    consultsAt: null,
    brief:
      'one small, fully specified change: a heading or a sentence reworded as given, a link or button label changed, a section moved or removed, a contact detail updated'
  },
  'specified-style': {
    mode: 'fast',
    consultsAt: null,
    brief:
      'a style change the owner specifies exactly: a named colour value, named fonts, a spacing or corner radius change, a button style, applied without redesigning anything'
  },
  question: {
    mode: 'fast',
    consultsAt: null,
    brief:
      'a question about the site that needs no change: what a page says, what is on it, whether something is there, how the site describes its services'
  }
} as const satisfies Record<string, Situation>;

export type SituationName = keyof typeof SITUATIONS;
export const SITUATION_NAMES = Object.keys(SITUATIONS) as SituationName[];
export const isSituation = (v: unknown): v is SituationName => typeof v === 'string' && Object.hasOwn(SITUATIONS, v);

/** What the fixtures hold, as the writer is told, so a request names what is really there. */
export const FIXTURE_BRIEFS: Record<string, string> = {
  'business-v1':
    'Fixture Business, the website of a small interior design studio. Home: a split hero ("Calm, considered spaces for everyday life"), a strip of client logos (Fernhill Yoga, Copperline, Marlow & Co, Old Mill Physio, Oakhurst), a services grid ("Everything your project needs, in one place": Planning & layout, Materials & color, Project delivery), a section on how they work ("Good design starts with listening": a two-hour first visit at a fixed fee, a written list of priorities, the same designer throughout), statistics ("A small studio with a long record"), a gallery of recent projects, testimonials from five clients, and a call to action ("Let\'s make your space work better"). About: the studio\'s story and team. Contact: contact details (no form) and an FAQ.'
};

/** The system message for the open model that writes the requests. */
export const WRITER_SYSTEM =
  'You write realistic messages that the owner of a small business website types into an AI website editor to get work done on their own site. Write as the owner would: plain words, about their own business, sometimes brief and sometimes detailed, sometimes with the exact text they want, never mentioning tools, JSON, components by internal names, or the editor itself. Each message asks for one piece of work. Only refer to what the site really holds, as described; when a request needs facts the site lacks (prices, names, dates), the owner supplies them in the message. Answer with JSON only.';

/** The request for `count` messages of one situation, on one fixture. */
export function writerPrompt(situation: SituationName, fixture: string, count: number): string {
  return [
    `The site: ${FIXTURE_BRIEFS[fixture]}`,
    `Write ${count} different messages asking for ${SITUATIONS[situation].brief}.`,
    'Vary the part of the site, the wording, the length (one line to a short paragraph) and how much the owner specifies, as different owners would.',
    'Answer with a JSON object: {"requests": ["…", "…"]}.'
  ].join('\n\n');
}

/** The requests a writer's reply holds, or the reason it holds none. */
export function readWriterReply(text: string, count: number): string[] | { error: string } {
  const at = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (at < 0 || end < at) return { error: 'The reply holds no JSON object.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(at, end + 1));
  } catch {
    return { error: 'The reply is not valid JSON.' };
  }
  const list = (parsed as { requests?: unknown }).requests;
  if (!Array.isArray(list)) return { error: 'The reply has no requests list.' };
  const requests = [...new Set(list.filter((r): r is string => typeof r === 'string').map((r) => r.trim()))].filter(
    (r) => r.length >= 8 && r.length <= 4000
  );
  if (!requests.length) return { error: 'The reply has no usable requests.' };
  return requests.slice(0, count);
}
