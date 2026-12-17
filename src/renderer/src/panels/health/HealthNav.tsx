/**
 * Project health's overview (#6777): every section the dialog lists, beside them and always in view, grouped by whom it
 * is for (what visitors will meet, what the author checks when they choose to, what keeps this copy of the project
 * well), each with its count. Each is a link to its section in the list beside it. The section being read is marked as
 * the list scrolls, and following a link goes to it, with focus on its heading.
 */
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CircleCheck } from 'lucide-react';

export interface HealthNavItem {
  /** The section's `data-group`, which its heading is found by. */
  key: string;
  label: string;
  icon: ReactNode;
  /** How many it lists, when that is worth saying; none for a report, a check run on request or the tools. */
  count?: number | null;
  /** The count's face, as the section's heading shows it. */
  tone?: 'danger' | 'warn' | 'quiet';
}

export interface HealthNavGroup {
  title: string;
  items: HealthNavItem[];
  /** Said in the group's place when it lists nothing. */
  empty?: string;
}

/** How far down the list a section's heading may be and still be the one being read: a third of the way. */
const READING_LINE = 0.3;

/** The address of a section in the list, which its link in the overview names. */
export const sectionId = (key: string) => `health-section-${key}`;

export function HealthNav({
  groups,
  scroller,
  onGo
}: {
  groups: HealthNavGroup[];
  /** The list the sections scroll in. */
  scroller: RefObject<HTMLElement | null>;
  onGo: (key: string) => void;
}) {
  const id = useId();
  const keys = groups.flatMap((g) => g.items.map((i) => i.key));
  const keyList = keys.join(' ');
  const [current, setCurrent] = useState<string | null>(null);
  // The sections the list holds now: one a section's component leaves out (nothing to show) is not offered.
  const [present, setPresent] = useState<string | null>(null);
  // Laid along the top, whether more sections lie past the strip's end, which its edge then fades to say.
  const [moreAfter, setMoreAfter] = useState(false);
  // The section chosen here, or worked in: it stays the one marked through the scroll that takes the list there and
  // after it (the last, short sections never reach the reading line), until the author scrolls on themselves.
  const went = useRef<string | null>(null);
  // Whether the list has come to rest since a section was chosen here: until then the section may still be on its way.
  const arrived = useRef(true);
  const navRef = useRef<HTMLElement>(null);
  // Laid along the top (a narrow window), the overview keeps the marked section in its own view.
  useEffect(() => {
    if (!current) return;
    navRef.current?.querySelector<HTMLElement>('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const check = () => setMoreAfter(nav.scrollWidth - nav.clientWidth - nav.scrollLeft > 2);
    check();
    nav.addEventListener('scroll', check, { passive: true });
    const sized = new ResizeObserver(check);
    sized.observe(nav);
    return () => {
      nav.removeEventListener('scroll', check);
      sized.disconnect();
    };
  }, []);
  useEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const order = keyList ? keyList.split(' ') : [];
    const sectionOf = (key: string) => list.querySelector<HTMLElement>(`[data-group="${CSS.escape(key)}"]`);
    let frame = 0;
    const measure = () => {
      frame = 0;
      const box = list.getBoundingClientRect();
      const line = box.top + list.clientHeight * READING_LINE;
      const sections = order.flatMap((key) => {
        const el = sectionOf(key);
        if (!el || !el.offsetHeight) return [];
        // Addressed by its link: a section's own components need not know the overview.
        if (!el.id) el.id = sectionId(key);
        const r = el.getBoundingClientRect();
        return [{ key, top: r.top, bottom: r.bottom }];
      });
      setPresent(sections.map((t) => t.key).join(' '));
      const inView = (t: { top: number; bottom: number }) => t.top < box.bottom && t.bottom > box.top;
      // On the way there and once there, until the author scrolls on: a section gone that took the hold with it lets go.
      const held = went.current ? sections.find((t) => t.key === went.current) : undefined;
      // Once the list is at rest, a held section scrolled out of view (by the scroll bar, say) lets go.
      if (held && (!arrived.current || inView(held))) return setCurrent(held.key);
      went.current = null;
      // At the end of the list, the last section in view: the short ones at the end never reach the reading line.
      const atEnd = list.scrollHeight > list.clientHeight && list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
      if (atEnd) return setCurrent(sections.filter(inView).at(-1)?.key ?? null);
      let at: string | null = null;
      for (const t of sections) if (t.top <= line) at = t.key;
      setCurrent(at ?? sections[0]?.key ?? null);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // The author scrolling on themselves lets the list say where it is again.
    const takeOver = () => {
      went.current = null;
      onScroll();
    };
    // Working in a section (a click in it, or focus arriving there by Tab) makes it the one marked, scrolled or not.
    const working = (e: Event) => {
      const key = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-group]')?.dataset.group : undefined;
      if (!key || !order.includes(key)) return;
      went.current = key;
      onScroll();
    };
    // Keys scroll the list only when no control takes them (a page picker's arrows, a button's Space).
    const keys = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input, select, textarea, button, summary, a[href], [contenteditable], [role="listbox"], [role="menu"]')) return;
      if (['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', ' '].includes(e.key)) takeOver();
    };
    const rest = () => {
      arrived.current = true;
      onScroll();
    };
    measure();
    list.addEventListener('scroll', onScroll, { passive: true });
    list.addEventListener('scrollend', rest);
    list.addEventListener('wheel', takeOver, { passive: true });
    list.addEventListener('touchmove', takeOver, { passive: true });
    list.addEventListener('pointerdown', working);
    list.addEventListener('focusin', working);
    list.addEventListener('keydown', keys);
    // Sections grow and shrink as findings are settled and folds open: each is watched.
    const sized = new ResizeObserver(onScroll);
    sized.observe(list);
    for (const key of order) {
      const el = sectionOf(key);
      if (el) sized.observe(el);
    }
    return () => {
      list.removeEventListener('scroll', onScroll);
      list.removeEventListener('scrollend', rest);
      list.removeEventListener('wheel', takeOver);
      list.removeEventListener('touchmove', takeOver);
      list.removeEventListener('pointerdown', working);
      list.removeEventListener('focusin', working);
      list.removeEventListener('keydown', keys);
      sized.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scroller, keyList]);

  return (
    <nav ref={navRef} className={`health-nav${moreAfter ? ' more-after' : ''}`} aria-label="Project health sections">
      {groups.map((g, gi) => {
        const items = present === null ? g.items : g.items.filter((i) => present.split(' ').includes(i.key));
        if (!items.length && !g.empty) return null;
        return (
          <div key={g.title} className="health-nav-group" role="group" aria-labelledby={`${id}-${gi}`}>
            <p className="health-nav-title" id={`${id}-${gi}`}>
              {g.title}
            </p>
            {items.length ? (
              <ul>
                {items.map((item) => (
                  <li key={item.key}>
                    <a
                      href={`#${sectionId(item.key)}`}
                      className={`health-nav-item${item.tone ? ` ${item.tone}` : ''}`}
                      aria-current={current === item.key ? 'location' : undefined}
                      onClick={(e) => {
                        // The list scrolls itself, and focus goes on to the section's heading.
                        e.preventDefault();
                        went.current = item.key;
                        arrived.current = false;
                        setCurrent(item.key);
                        onGo(item.key);
                        // A list already in place never scrolls, so never ends a scroll: it is at rest after a moment.
                        const list = scroller.current;
                        const at = list?.scrollTop;
                        setTimeout(() => {
                          if (list && list.scrollTop === at) arrived.current = true;
                        }, 200);
                      }}
                    >
                      {item.icon}
                      <span className="health-nav-label">{item.label}</span>
                      {!!item.count && <span className="health-count">{item.count}</span>}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              g.empty && (
                <p className="health-nav-empty">
                  <CircleCheck aria-hidden="true" />
                  {g.empty}
                </p>
              )
            )}
          </div>
        );
      })}
    </nav>
  );
}
