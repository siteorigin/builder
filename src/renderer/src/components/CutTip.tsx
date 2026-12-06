import { cloneElement, useCallback, useLayoutEffect, useRef, useState, type ReactElement, type Ref } from 'react';
import { Tooltip } from './Tooltip';

/** Whether `el` shows less than its `text`: a line cut off at its edge, or lines clamped away. */
export function isCut(el: HTMLElement, text: string): boolean {
  if (!text) return false;
  if (el instanceof HTMLSelectElement) {
    // A closed select does not report that its chosen option is cut: measure the text in its own font against the room it has.
    const style = getComputedStyle(el);
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return false;
    ctx.font = style.font;
    // The right padding already holds the chevron.
    const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return ctx.measureText(text).width > room + 1;
  }
  // The element itself, or a part of it that is shortened with an ellipsis (a summary's values).
  return [el, ...el.querySelectorAll<HTMLElement>('*')].some(
    (e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1
  );
}

/**
 * The full `text` of a name the control shows cut short, as the app's tooltip: nothing while the whole of it is on
 * screen (the tooltip would only repeat it). It wraps the one element that shows the name.
 */
export function CutTip({
  text,
  within,
  children
}: {
  text: string;
  /** A selector for the part of the element that shows the name, when it is not the element itself (a button's label). */ within?: string;
  children: ReactElement<{ ref?: Ref<HTMLElement> }>;
}) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [cut, setCut] = useState(false);
  // The element's own ref keeps working beside the one that measures it.
  const own = useRef<Ref<HTMLElement> | undefined>(undefined);
  own.current = children.props.ref;
  const ref = useCallback((node: HTMLElement | null) => {
    setEl(node);
    const mine = own.current;
    if (typeof mine === 'function') mine(node);
    else if (mine) mine.current = node;
  }, []);
  useLayoutEffect(() => {
    if (!el) return;
    const shown = (within ? el.querySelector<HTMLElement>(within) : null) ?? el;
    const measure = () => setCut(isCut(shown, text));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(shown);
    return () => watch.disconnect();
  }, [el, text, within]);
  return (
    <Tooltip label={text} silent={!cut}>
      {cloneElement(children, { ref })}
    </Tooltip>
  );
}
