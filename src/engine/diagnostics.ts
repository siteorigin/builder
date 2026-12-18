/** What a check of a project finds: the engine's checks report these, and pipeline/validate.ts gathers them. */
import type { SampleEntryField } from '@shared/api';
import type { ContentField } from './content-field';

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  owner?: { kind: string; id: string };
  nodeId?: string;
  /**
   * Where in its owner the problem is, for telling it apart from others of its kind (see `introducedDiagnostics` and
   * `diagnosticKey`): unlike the message, it stays the same when a page or component it names is renamed, or a repair
   * changes the wording. It identifies the problem where its message cannot: a compile error's file and construct (its
   * message names a line that moves), or which of several links in one placement it is.
   */
  site?: string;
  /**
   * For a finding in a collection's layout (a link to a draft): the published entry whose page shows it, so Project
   * health opens the layout on that entry. Where to look, not what the problem is: no part of telling it apart.
   */
  entryId?: string;
  /**
   * For a finding about what a code component renders: where in its source, which Project health opens in the code
   * workspace. `owner` and `nodeId` stay the element the website shows it in. No part of telling it apart.
   */
  codeLocation?: { definitionId: string; line: number; column: number };
  /**
   * For sample content (pipeline/sample-content.ts): what holds it, named within its section or setting ("Eyebrow",
   * "Card 1 → Title", "Heading", "Search description"), and the words or the photo's name it still shows, so Project
   * health can list it in short under its page and section. No part of telling it apart either.
   */
  sample?: SampleNaming;
  /**
   * For text a placement's design makes hard to read (pipeline/element-contrast.ts): the placement's site style property
   * its colour comes from, so Project health opens that control. Where to fix it, not what the problem is: no part of
   * telling it apart.
   */
  prop?: string;
  /**
   * The content field that holds what it is about (an image with no description or no picture, a button with no link, a
   * link to a draft), so Project health opens that field. Where to fix it, not what the problem is: no part of telling it apart.
   */
  at?: ContentField;
  /**
   * For a picture with no description that no field of its own holds (a page list's card showing its page's sharing
   * image): the library image, which Project health opens in Assets, where its suggested alt text is written. Where to
   * fix it, not what the problem is: no part of telling it apart.
   */
  assetId?: string;
  /**
   * For a link a redesign left with no page to go to (shared/former-pages.ts): the ID it keeps of the page it went to,
   * so Project health offers another page for it. Where to fix it, not what the problem is: no part of telling it apart.
   */
  formerPageId?: string;
  /**
   * For a link to a section hidden where the link shows: the element that hides the section, which Project health shows
   * beside the link's own field, since either can be changed. No part of telling it apart.
   */
  related?: { owner: { kind: string; id: string }; nodeId: string; entryId?: string };
  /**
   * For a link to a section "on this page" that a component's design sets for every placement (#6046): that design,
   * the section's ID, the pages the link finds no such section on, and whether collection entries or index pages lack
   * it too (said, not listed: a blog has hundreds), which Edit everywhere names beside the link. No part of telling it apart.
   */
  designLink?: DesignSectionLink;
}

/** Where a design's link to a section "on this page" finds none (Diagnostic.designLink). */
export interface DesignSectionLink {
  definitionId: string;
  fragment: string;
  pages: string[];
  entries?: true;
  archives?: true;
}

/** A sample finding's short name (Diagnostic.sample). */
export interface SampleNaming {
  what: string;
  words?: string;
  /** What else of the same sample a list item still shows (#6851), each by its field: kept, or replaced, with `words`. */
  also?: Array<{ label: string; words: string }>;
  /** For a starter's entry edited in part (#6931): its fields that still hold what the starter gave them, each with its place. */
  fields?: SampleEntryField[];
  /** For a sample photo: its ID in the project's library, so Project health can show the picture itself. */
  photo?: string;
}
