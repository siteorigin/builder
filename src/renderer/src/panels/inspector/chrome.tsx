import { type ReactNode, useRef, useEffect, Children, useState } from 'react';
import {
  Pilcrow,
  Heading,
  Image as ImageIcon,
  MousePointerClick,
  Link as LinkIcon,
  Shapes,
  SquareDashed,
  Lock,
  LockOpen,
  CircleAlert,
  CircleArrowRight,
  UserPen
} from 'lucide-react';
import type { ProjectState, InstanceNode, GraphNode, ElementRef, PropSchema, ComponentDefinition } from '@shared/types';
import { followNote, TAGLINE_PROP } from '@shared/site-name';
import { effectiveTokens } from '@engine/effective-tokens';
import { displayName } from '@engine/tree';
import { type SelectionLock, lockCommand } from '../../lib/locks';
import { useStore } from '../../store';
import { CutTip } from '../../components/CutTip';
import { SiteDetailsNote } from '../../components/LinkedText';
import { SITE_DETAILS_CONTROLS } from '../../lib/site-settings';
import { Section as PanelSection } from '../../components/ui';
import { contentMode } from '../../lib/content-mode';
import type { ContentLanguage } from '../../lib/content-language';
import { isHeadingLevel, isMotionProp } from '../../lib/component-contract';
import { announce } from './reveal';
import { holderName } from '@shared/live/lock-target';
import type { LockHolder } from '@shared/live/element-locks';
import { displacedFocus, takeOverElement } from '../../lib/element-lock';

/**
 * The Inspector's sections that change only the site's design (its styles, a design's choices, columns, a page's
 * header and footer and language, a placement's component and advanced settings), and what a button does when clicked
 * in place of going somewhere: Content mode (#2403) leaves them out.
 */
const DESIGN_SECTIONS: ReadonlySet<string> = new Set([
  'style',
  'prim-style',
  'part-style',
  'def-style',
  'design',
  'columns',
  'page-shell',
  'page-language',
  'component',
  'advanced',
  'prim-advanced',
  'prim-click'
]);

/** Whether the Inspector leaves out the section `id` for the project shown, so nothing offers to go to it. */
export const sectionHidden = (id: string, snap: Parameters<typeof contentMode>[0]): boolean => DESIGN_SECTIONS.has(id) && contentMode(snap);

export function Section(props: Parameters<typeof PanelSection>[0]) {
  const hidden = useStore((s) => !!props.id && sectionHidden(props.id, s.snapshot));
  return hidden ? null : <PanelSection {...props} />;
}

export type Tokens = ReturnType<typeof effectiveTokens>;

type Tone = 'local' | 'shared' | 'definition';

/** Inspector sections are headings one level below the selection's name. */
export const LEVEL = 4;

/** Under a form's Turnstile site key: where its secret key goes, and what is wrong with the one entered. */
/** A form's page after sending, with why a visitor without JavaScript never reaches it (#3684), under what it is for. */
export function redirectHint(description: string | undefined, note: string): ReactNode {
  return (
    <>
      {description}
      <span className="field-hint-note">{note}</span>
    </>
  );
}

/**
 * Under the shared header's or footer's name and copyright line: whether it follows the site's name, which Site
 * details sets, and for a name of its own a way back to following it (#31).
 */
export function siteNameHint(state: ProjectState, node: InstanceNode, prop: string, useSiteName: () => void): ReactNode | undefined {
  const note = followNote(state, node, prop);
  if (!note) return undefined;
  // The footer's tagline follows the site's description, which Site details sets: those words open it there (#4052).
  if (note.follows || prop !== 'siteName')
    return prop === TAGLINE_PROP ? <SiteDetailsNote text={note.text} control={SITE_DETAILS_CONTROLS.description} /> : note.text;
  return (
    <>
      {note.text}{' '}
      <button type="button" className="link-btn" onClick={useSiteName}>
        Use the site name
      </button>
    </>
  );
}

/** What kind of basic element a node is, in words and as an icon. */
export function elementKind(node: GraphNode): { name: string; icon: ReactNode } {
  switch (node.kind) {
    case 'text':
      if (node.rich) return { name: 'Rich text', icon: <Pilcrow /> };
      if (typeof node.tag === 'string' && /^h[1-6]$/.test(node.tag)) return { name: 'Heading', icon: <Heading /> };
      return node.tag === 'p' ? { name: 'Paragraph', icon: <Pilcrow /> } : { name: 'Text', icon: <Pilcrow /> };
    case 'image':
      return { name: 'Image', icon: <ImageIcon /> };
    case 'link':
      return node.appearance === 'primary' || node.appearance === 'secondary'
        ? { name: 'Button', icon: <MousePointerClick /> }
        : { name: 'Link', icon: <LinkIcon /> };
    case 'icon':
      return { name: 'Icon', icon: <Shapes /> };
    case 'element':
      return { name: 'Container', icon: <SquareDashed /> };
    default:
      return { name: 'Element', icon: <SquareDashed /> };
  }
}

/**
 * The Inspector, with one status line that outlives every selection's panel: problems a selection brings are said
 * through it as the selection arrives.
 */
/**
 * A project component's property on a placement (#2831): the field, and under it whether the placement shows the
 * component's default (and follows it when it changes) or a value set here, which Reset gives up.
 */
export function PropDefaultState({
  own,
  label,
  from,
  varies,
  reset,
  children
}: {
  own: boolean;
  label: string;
  /** The condition, in words, that chose the default it shows (#4531): one of its conditional defaults. */
  from?: string;
  /** The default it shows is chosen only as the page runs, by what the design around it passes in (#4531). */
  varies?: boolean;
  reset?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="insp-prop-default">
      {children}
      <div className="insp-prop-default-state field-hint" data-default-state={own ? 'own' : 'default'}>
        <span>
          {own
            ? 'Set on this placement.'
            : from
              ? `Uses the component’s default while ${from}.`
              : varies
                ? 'Uses the component’s default, which follows what the design around it passes in.'
                : 'Uses the component’s default.'}
        </span>
        {own && reset && (
          <button type="button" className="btn btn-sm insp-inline-btn" aria-label={`Reset to default: ${label}`} onClick={reset}>
            Reset to default
          </button>
        )}
      </div>
    </div>
  );
}

/** Says the selection is locked (#2404), by its own lock or the section it sits in, with the one change it takes. */
export function LockNotice({ state, selection, lock }: { state: ProjectState; selection: ElementRef; lock: SelectionLock }) {
  const cmd = lockCommand(state, selection);
  const name = displayName(state, lock.node);
  return (
    <div className="scope-note info blocked-note insp-lock" role="status">
      <Lock aria-hidden="true" />
      <span>
        {lock.own
          ? 'Locked: it can’t be changed, moved or deleted until it is unlocked.'
          : `Inside “${name}”, which is locked: nothing in it can be changed until it is unlocked.`}{' '}
        {cmd?.locked && (
          <button type="button" className="btn btn-sm insp-inline-btn" onClick={() => void cmd.run()}>
            <LockOpen aria-hidden="true" /> {lock.own ? 'Unlock' : `Unlock “${name}”`}
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * Someone else in the live session is editing what is selected (#4647): it shows as it stands, read-only, under who is
 * editing it and the way to take it over from them.
 */
export function EditLockNotice({ holder }: { holder: LockHolder }) {
  const name = holderName(holder);
  const text = `${name} is editing this, so it can’t be changed here for now.`;
  const take = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Said in the Inspector's own status line, which is always there to be heard; and a field of it left as it turned
    // read-only hands its focus to the way to take it back, not to the page. Focus anywhere else stays where it is.
    announce(text);
    if (displacedFocus() && (!document.activeElement || document.activeElement === document.body))
      take.current?.focus({ preventScroll: true });
  }, [text]);
  return (
    <div className="scope-note info blocked-note insp-lock insp-edit-lock">
      <UserPen aria-hidden="true" />
      <span>
        {text}{' '}
        <button
          ref={take}
          type="button"
          className="btn btn-sm insp-inline-btn"
          aria-label={`Take over editing from ${name}`}
          onClick={() => void takeOverElement()}
        >
          Take over
        </button>
      </span>
    </div>
  );
}

/**
 * Sticky inspector header, the same anatomy for every selection: a kind tile, the name, what kind of thing it
 * is, then who a change affects. Commands for the selection sit at the right of the name.
 */
export function Header({
  title,
  titleLanguage,
  kind,
  icon,
  tone = 'local',
  actions,
  children
}: {
  title: string;
  /** The language of a title the author wrote (a page's), so it keeps its own order among the editor's words. */
  titleLanguage?: ContentLanguage;
  kind: ReactNode;
  icon: ReactNode;
  tone?: Tone;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  // The name takes focus (not a tab stop) when an Inspector link changes the selection, so focus stays here.
  // Keyboard focus scrolls fields clear of this header at whatever height it wraps to.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const body = el?.closest<HTMLElement>('.panel-body');
    if (!el || !body) return;
    // Written only when the height changes. The style controls measure this header for their own allowance.
    const ro = new ResizeObserver(() => {
      // Room for the label above a focused field as well as the field.
      const h = `${Math.ceil(el.offsetHeight) + 32}px`;
      if (body.style.getPropertyValue('--insp-head-h') !== h) body.style.setProperty('--insp-head-h', h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="insp-head insp-sel" ref={ref}>
      <div className="insp-id">
        <span className={`insp-kind ${tone}`} aria-hidden="true">
          {icon}
        </span>
        <div className="insp-name">
          <CutTip text={title}>
            <h3 tabIndex={-1}>
              {titleLanguage ? (
                <bdi lang={titleLanguage.lang} dir={titleLanguage.dir}>
                  {title}
                </bdi>
              ) : (
                title
              )}
            </h3>
          </CutTip>
          <span className="insp-kind-label">{kind}</span>
        </div>
        {actions && <div className="insp-actions">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

/** One line saying who a change affects. Ordinary page-only edits stay quiet; shared and definition scopes keep their hue. */
export function Scope({ tone, icon, children, aside }: { tone: Tone; icon: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className={`insp-scope ${tone}`}>
      {icon}
      <span className="grow">{children}</span>
      {aside}
    </div>
  );
}

/**
 * Setup problems that stop something working on the site, between the header and the sections, so a closed Content
 * can't hide them. The strip is always mounted, so a problem that appears while the panel is open is announced.
 */
export function Problems({ children }: { children: ReactNode }) {
  const rows = Children.toArray(children);
  const [all, setAll] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const said = useRef<string | null>(null);
  // Said through the Inspector's lasting status line, so a problem is heard when its selection arrives, not only
  // when it appears while the panel is already open. Each selection says its problems once; leaving clears them.
  useEffect(() => {
    const text = [...(ref.current?.querySelectorAll('.grow') ?? [])].map((el) => el.textContent ?? '').join(' ');
    if (text !== said.current) announce((said.current = text));
  });
  useEffect(() => () => announce(''), []);
  // Many broken list items would push Content out of view: the first stays, the rest are one click away.
  const shown = all || rows.length <= 2 ? rows : rows.slice(0, 1);
  return (
    <div className={rows.length ? 'insp-problems' : 'insp-problems empty'} ref={ref}>
      {shown}
      {shown.length < rows.length && (
        <button className="insp-mini insp-more" onClick={() => setAll(true)}>
          Show {rows.length - shown.length} more {rows.length - shown.length === 1 ? 'problem' : 'problems'}
        </button>
      )}
    </div>
  );
}

/**
 * One problem: what visitors will experience, then what is missing, with a way to the field when it is here. `todo` is
 * the calm kind (#6771): a step not taken yet, such as a Video just inserted with no video, never an attempt that
 * failed, which stays `danger`.
 */
export function Problem({
  children,
  onGo,
  go = 'Go to field',
  tone = 'danger'
}: {
  children: ReactNode;
  onGo?: () => void;
  go?: string;
  tone?: 'danger' | 'todo';
}) {
  return (
    <div className={`insp-scope ${tone}`}>
      {tone === 'todo' ? <CircleArrowRight /> : <CircleAlert />}
      <span className="grow">{children}</span>
      {onGo && (
        <button className="insp-mini" onClick={onGo}>
          {go}
        </button>
      )}
    </div>
  );
}

/**
 * What a code component's part shows for a style with no value set and none under it: a theme's component takes the
 * theme's look, and one of the project's own its own code's, which is said by its name.
 */
export const codeDefault = (def: Pick<ComponentDefinition, 'owner' | 'name' | 'provenance'>): string =>
  def.owner === 'theme' || def.provenance?.pack ? 'Theme default' : `${def.name} default`;

export function CodeImportantNote({ name, props }: { name: string; props: string[] }) {
  if (!props.length) return null;
  return (
    <p className="insp-note muted">
      {name}’s own code marks {props.map((p) => `“${p}”`).join(', ')} as !important, so a style set here for{' '}
      {props.length === 1 ? 'it' : 'those'} may not show. Remove !important from the component’s source to let these styles win.
    </p>
  );
}

/**
 * Content's fields, in the order given, as groupFields takes them. A heading level moved after the content
 * (`levelsLast`, placementOrder) leaves the group it was declared in, rather than drawing a second group of that name around itself. A leading group named
 * "Text" holds the section's own opening words: under Content they are the section's first fields, as they are in a
 * section that declares no groups, not a second heading that adds nothing. A motion setting (isMotionProp), which the
 * caller puts last (motionLast), joins a Motion group there, whatever group it was declared in.
 */
export function contentEntries(properties: Record<string, PropSchema>, keys: string[], levelsLast = false) {
  const lead = keys.length ? properties[keys[0]].group : undefined;
  let leading = lead?.trim().toLowerCase() === 'text';
  return keys.map((key) => {
    const schema = properties[key];
    if (isMotionProp(key, schema)) return { key, schema: { ...schema, group: 'Motion' }, data: null };
    const inLead = leading && schema.group === lead;
    if (!inLead) leading = false;
    return {
      key,
      schema: (inLead || (levelsLast && isHeadingLevel(schema))) && schema.group ? { ...schema, group: undefined } : schema,
      data: null
    };
  });
}
