/**
 * The Reference tab of a code component's editor (#4121): SiteOrigin Studio's own conventions a Svelte component follows to
 * work with the visual editor, each with a small example, and the CSS variables this site defines. Shown in New code
 * component and in a code component's editor, in Developer mode only.
 */
import { useMemo, type ReactNode } from 'react';
import { useStore } from '../store';
import { codeTokenGroups } from '../lib/code-reference';

const ENTRIES: ReadonlyArray<{ id: string; title: string; body: ReactNode; example: string }> = [
  {
    id: 'props',
    title: 'Properties and their defaults',
    body: (
      <>
        Each property on the Properties tab is a field in the Inspector. Read it from <code>$props()</code> under the same name. The default
        set on the Properties tab is what a new placement starts with, so keep the fallback in the code the same.
      </>
    ),
    example: `<script>
	let { heading = 'Hello' } = $props();
</script>

<h2>{heading}</h2>`
  },
  {
    id: 'slots',
    title: 'Slots',
    body: (
      <>
        A property named <code>slot_</code> followed by a name, rendered with <code>{'{@render …?.()}'}</code>, is a slot: elements can be
        dropped into it on the canvas, or added to it from the Inspector. The name is letters and digits starting with a lowercase letter,
        such as <code>slot_content</code> or <code>slot_cardBody</code>; <code>slot_card_body</code> is no slot. Svelte’s own{' '}
        <code>children</code> and other snippet properties are not slots. Slots need no row on the Properties tab.
      </>
    ),
    example: `<script>
	let { slot_content } = $props();
</script>

<div class="content">
	{@render slot_content?.()}
</div>`
  },
  {
    id: 'parts',
    title: 'Styleable parts',
    body: (
      <>
        Mark an element with <code>data-so-part</code> and give it the class <code>so_o</code> holds under the same name. The Inspector can
        then style that part for each placement on its own.
      </>
    ),
    example: `<script>
	let { heading, so_o } = $props();
</script>

<h2 class={so_o?.heading} data-so-part="heading">{heading}</h2>`
  },
  {
    id: 'layout',
    title: 'Layout controls',
    body: (
      <>
        A number your CSS reads can be a control each placement sets for itself, in the Inspector or by dragging a handle on the canvas. Set
        a custom property on the part’s class to its starting value and read it with <code>var()</code>, save the code, then add the control
        on the Layout tab.
      </>
    ),
    example: `<div class={['row', so_o?.row]} data-so-part="row">…</div>

<style>
	.row {
		--copy-share: 6;
		display: grid;
	}
	@media (min-width: 48rem) {
		.row {
			grid-template-columns: repeat(12, minmax(0, 1fr));
		}
		.copy {
			grid-column: span var(--copy-share);
		}
	}
</style>`
  },
  {
    id: 'root',
    title: 'The root class',
    body: (
      <>
        Put the <code>class</code> property on the component’s outermost element. It carries the styles the Inspector gives a placement of
        the whole component.
      </>
    ),
    example: `<script>
	let { class: className = '' } = $props();
</script>

<section class={['custom', className]}>…</section>`
  },
  {
    id: 'tokens',
    title: 'Site style variables',
    body: (
      <>
        Read the site’s styles in <code>{'<style>'}</code> through its <code>--so-</code> variables, so the component follows Site styles
        when they change. The variables this site defines are listed below.
      </>
    ),
    example: `.custom {
	padding: var(--so-space-section);
	font-family: var(--so-text-h2-family);
}`
  }
];

export function CodeReference() {
  const state = useStore((s) => s.snapshot?.state);
  // The catalogue reloading can change the theme's tokens with the project unchanged.
  const packs = useStore((s) => s.packs);
  const groups = useMemo(() => (state ? codeTokenGroups(state) : []), [state, packs]);
  return (
    <div className="code-ref" tabIndex={0} aria-label="Code component reference">
      <p className="code-ref-lead">How a Svelte component works with the visual editor.</p>
      {ENTRIES.map((e) => (
        <section key={e.id} className="code-ref-entry" aria-labelledby={`code-ref-${e.id}`}>
          <h3 id={`code-ref-${e.id}`}>{e.title}</h3>
          <p>{e.body}</p>
          <pre className="code-ref-example">
            <code>{e.example}</code>
          </pre>
        </section>
      ))}
      <section className="code-ref-entry" aria-labelledby="code-ref-vars">
        <h3 id="code-ref-vars">This site’s variables</h3>
        {groups.length ? (
          groups.map((g) => (
            <div key={g.label} className="code-ref-group">
              <h4>{g.label}</h4>
              {g.scoped && (
                <p className="code-ref-muted">
                  Some of these are set only inside the theme’s own elements. Give them a fallback, such as{' '}
                  <code>var(--so-name, 1rem)</code>, unless you know where the component sits.
                </p>
              )}
              <ul className="code-ref-vars" aria-label={g.label}>
                {g.vars.map((v) => (
                  <li key={v}>
                    <code>{v}</code>
                  </li>
                ))}
              </ul>
            </div>
          ))
        ) : (
          <p className="code-ref-muted">Open a project to see its variables.</p>
        )}
      </section>
    </div>
  );
}
