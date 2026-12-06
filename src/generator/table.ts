/**
 * The site runtime's Table helper (`src/lib/siteorigin/runtime/Table.svelte` in every generated project): a table
 * property drawn as an accessible table, for any component, a theme's or the project's own. It is ordinary site source
 * with no Builder runtime in it, written beside Link.svelte, which draws its link cells.
 */

/** Where the helper sits beside the other runtime files, and the path a component imports it by. */
export const TABLE_FILE = 'Table.svelte';

/**
 * The Table helper. It takes a table as a component receives it (`ResolvedTableValue` in shared/types.ts): each
 * cell's links already resolved to `{ href, newTab?, rel?, download? }`. The value stored in a document
 * (`TableValue`) holds links as `{ type, target }`, which Link.svelte cannot follow, so a stored table passed straight
 * in shows its linked words as plain text.
 */
export const TABLE_SVELTE = String.raw`<script>
	/**
	 * A table from a table property, as the component receives it: { columns: [{ id, label, align? }], rows: [{ id,
	 * cells: { [columnId]: spans } }] }. A cell is a line of spans ({ text, strong?, em?, link? }), each link already
	 * resolved to { href, newTab?, rel?, download? }; a link whose target is gone has been dropped, leaving its words.
	 * (The value saved in the site's documents keeps links as { type, target }: pass what the component is given, never
	 * the saved value.) A plain string cell reads as its words.
	 *
	 * Each column's name is a header cell (scope="col"), so a screen reader announces it with every cell below it; with
	 * "rowHeaders", the first column names its row the same way (scope="row") and stays pinned at the start while the
	 * other columns scroll past. A table wider than its container scrolls sideways inside its own region, which the
	 * keyboard can reach and scroll, and which is named by "caption" (shown above the table), else by "label" (the
	 * heading of the section around it, say), else by the site's word for a table. A column aligned to the end (or the
	 * centre) sits there whichever way the page reads, and lines up figures on their last digit. Figures alone in a cell
	 * (a phone number, a time, a price) keep their own reading order in a right-to-left page. Printed, every column is
	 * on the sheet and each row stays whole.
	 *
	 * "class" goes on the scrolling region; "tableClass", "columnHeadClass", "rowHeadClass" and "cellClass" go on the
	 * table, each column heading, each row heading and each other cell, so a component can give its parts' classes to
	 * them. The pinned headings are drawn on --so-table-pin-fill (the page's background colour unless a component sets
	 * it, as on a section of another tone) in --so-table-pin-text. A cell's padding is --so-table-cell-padding-block and
	 * --so-table-cell-padding-inline, which a component sets for a tighter or roomier table.
	 */
	import SoLink from './Link.svelte';
	import { visitorText } from './visitor-text.js';

	let {
		table = null,
		caption = '',
		label = '',
		rowHeaders = false,
		class: className = '',
		tableClass = '',
		columnHeadClass = '',
		rowHeadClass = '',
		cellClass = '',
		...rest
	} = $props();

	const uid = $props.id();
	// Other attributes (an id, data-*) and attachments ({@attach}) go on the region; its role, its place in the tab order
	// and its name are its own, however a caller spells them.
	const attrs = $derived.by(() => {
		const out = { ...rest };
		for (const key of Object.keys(out)) if (/^(role|tabindex|aria-label|aria-labelledby)$/i.test(key)) delete out[key];
		return out;
	});
	const isEntry = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
	const text = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
	const columns = $derived((Array.isArray(table?.columns) ? table.columns : []).filter((c) => isEntry(c) && typeof c.id === 'string'));
	const rows = $derived((Array.isArray(table?.rows) ? table.rows : []).filter(isEntry));
	// A cell's spans; plain text reads as its words.
	const cell = (row, column) => {
		const v = isEntry(row.cells) && Object.hasOwn(row.cells, column.id) ? row.cells[column.id] : undefined;
		if (Array.isArray(v)) return v.filter((s) => isEntry(s) && typeof s.text === 'string');
		const words = text(v);
		return words ? [{ text: words }] : [];
	};
	// Figures (a phone number, a time, a price: digits and no letter) take their own direction, left to right unless a
	// right-to-left mark sets it, so in a right-to-left cell their groups no longer run backwards (+961 1 555 0142 as
	// 0142 555 1 961+). The cell keeps the page's direction, so its column still lines up. Words, symbols alone (an
	// arrow between marks) and links, which order their own text, read in the page's direction.
	const figures = (words) => /\p{Nd}/u.test(words) && !/\p{L}/u.test(words);
	const plainFigures = (spans) => !spans.some((s) => s.link) && figures(spans.map((s) => s.text).join(''));
	// A cell's spans in runs: the words of one link stay one link, however they are marked and with a space between
	// them, and the rest are words.
	const sameLink = (a, b) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
	const worded = (s) => /[\p{L}\p{N}]/u.test(s.text);
	const runs = (spans) => {
		const out = [];
		spans.forEach((s, i) => {
			const last = out.at(-1);
			if (last?.link && (sameLink(last.link, s.link) || (!s.link && !s.text.trim() && sameLink(last.link, spans[i + 1]?.link)))) last.spans.push(s);
			else out.push({ link: s.link, spans: [s] });
		});
		return out;
	};
	// A link that is all its cell says (a full stop or an arrow beside it is not a sentence) has no words around it to
	// share, so on a phone it takes a fingertip's height and width rather than its line of text. A link among words
	// stays as small as they are.
	const lone = (parts) => {
		const shown = parts.filter((r) => r.spans.some(worded));
		return shown.length === 1 && !!shown[0].link;
	};
	// Where a column's header and cells sit across it: the start (the default), the centre or the end.
	const aligned = (column) => (column.align === 'end' ? 'so-table__cell--end' : column.align === 'center' ? 'so-table__cell--center' : undefined);
	// The region is named by the caption, else the label, else the site's word for a table: never an unnamed stop.
	const captionText = $derived(text(caption).trim());
	const labelText = $derived(text(label).trim());
	const words = visitorText();
	const regionLabel = $derived(captionText ? undefined : labelText || words().tableRegion);
	// A table of row headings alone has nothing to scroll past them, so only a wider one pins them.
	const pinned = $derived(!!rowHeaders && columns.length > 1);
</script>

{#snippet marked(s)}{#if s.strong && s.em}<strong><em>{s.text}</em></strong>{:else if s.strong}<strong>{s.text}</strong>{:else if s.em}<em>{s.text}</em>{:else}{s.text}{/if}{/snippet}
{#snippet spans(list)}{@const parts = runs(list)}{@const alone = lone(parts)}{#each parts as r, k (k)}{#if r.link}<SoLink link={r.link} appearance="link" class={alone ? 'so-table__cell-link' : undefined}>{#each r.spans as s, j (j)}{@render marked(s)}{/each}</SoLink>{:else}{#each r.spans as s, j (j)}{@render marked(s)}{/each}{/if}{/each}{/snippet}
{#snippet content(list)}{#if plainFigures(list)}<bdi>{@render spans(list)}</bdi>{:else}{@render spans(list)}{/if}{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	{...attrs}
	class={['so-table__scroll', pinned && 'so-table__scroll--pinned', className]}
	style:--so-table-columns={pinned ? columns.length : undefined}
	role="region"
	tabindex="0"
	aria-labelledby={captionText ? uid + '-caption' : undefined}
	aria-label={regionLabel}
>
	<table class={['so-table__table', tableClass]}>
		{#if captionText}<caption class="so-table__caption" id={uid + '-caption'}>{captionText}</caption>{/if}
		<thead>
			<tr>
				{#each columns as column, c (c)}
					<th class={['so-table__cell', 'so-table__column-head', aligned(column), columnHeadClass]} scope="col">{#if figures(text(column.label))}<bdi>{text(column.label)}</bdi>{:else}{text(column.label)}{/if}</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			{#each rows as row, r (r)}
				<tr>
					{#each columns as column, i (i)}
						{#if rowHeaders && i === 0}
							<th class={['so-table__cell', 'so-table__row-head', aligned(column), rowHeadClass]} scope="row">{@render content(cell(row, column))}</th>
						{:else}
							<td class={['so-table__cell', aligned(column), cellClass]}>{@render content(cell(row, column))}</td>
						{/if}
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>
</div>

<style>
	/* The table scrolls inside this box, which never grows wider than its container. */
	.so-table__scroll {
		max-width: 100%;
		min-width: 0;
		overflow-x: auto;
		overscroll-behavior-inline: contain;
	}
	.so-table__table {
		width: 100%;
		border-collapse: collapse;
	}
	.so-table__caption {
		caption-side: top;
		padding-block-end: var(--so-space-sm, 0.75rem);
		text-align: start;
		font-weight: 600;
	}
	.so-table__cell {
		/* Columns keep a readable width and the table scrolls, rather than wrapping each word onto its own line. */
		min-width: 8em;
		padding-block: var(--so-table-cell-padding-block, 0.8em);
		padding-inline: var(--so-table-cell-padding-inline, 1em);
		border-block-end: 1px solid color-mix(in srgb, currentColor 22%, transparent);
		text-align: start;
		vertical-align: top;
		overflow-wrap: normal;
		/* The widths below include the padding, whatever the theme's own reset says. */
		box-sizing: border-box;
	}
	.so-table__cell:where(:first-child) {
		padding-inline-start: 0;
	}
	.so-table__cell:where(.so-table__cell--center) {
		text-align: center;
	}
	/* Prices, times and other figures: each digit the same width, so a column of them lines up on its last digit. */
	.so-table__cell:where(.so-table__cell--end) {
		text-align: end;
		font-variant-numeric: tabular-nums;
	}
	.so-table__row-head {
		font-weight: 600;
	}
	.so-table__column-head {
		border-block-end: 2px solid currentColor;
		font-size: 0.92em;
		font-weight: 600;
	}
	/* With row headings pinned, the first column (its heading and each row's) stays at the region's start while the
	   values scroll beneath it, on a ground of its own (never see-through), with an edge the values pass under. It
	   takes at most two fifths of the region, a long name wrapping inside it, and every other column at most three
	   fifths, so a value scrolled to the end is never hidden beneath the headings, on a phone or at enlarged text.
	   The rules are screen only: printed, the table lays out as it always has. The region's class stays out of their
	   weight (:where), so a cell weighs what it does unpinned and the styles a site sets on its parts still win. */
	@media screen {
		/* The region measures itself for the widths below, which hides the table's own width from a container that
		   sizes to its content (a horizontal stack): it asks for each column's least width instead. */
		.so-table__scroll--pinned {
			container-type: inline-size;
			/* A link or other stop in a cell that Tab reaches scrolls clear of the headings, never under them. */
			scroll-padding-inline-start: min(8em, 40%);
			contain-intrinsic-inline-size: calc(var(--so-table-columns, 3) * 8em);
		}
		/* Separate borders, so the pinned cells carry their own as they stay put. */
		:where(.so-table__scroll--pinned) .so-table__table {
			border-collapse: separate;
			border-spacing: 0;
		}
		/* The padding gives way in a narrow region, and there a value longer than its column's share breaks rather than
		   sliding under the headings. A wider region has room for any value beside them, so its words stay whole. */
		:where(.so-table__scroll--pinned) .so-table__cell {
			min-width: min(8em, 60cqi);
			padding-inline: min(var(--so-table-cell-padding-inline, 1em), 4cqi);
		}
		@container (max-width: 40em) {
			:where(.so-table__scroll--pinned) .so-table__cell {
				overflow-wrap: anywhere;
			}
		}
		:where(.so-table__scroll--pinned) .so-table__cell:where(:first-child) {
			position: sticky;
			inset-inline-start: 0;
			z-index: 1;
			/* Tables give a column no more than its cells' least width once it scrolls, so these set it outright. */
			width: min(8em, 40cqi);
			min-width: min(8em, 40cqi);
			max-width: 40cqi;
			padding-inline: 0 min(calc(0.75 * var(--so-table-cell-padding-inline, 1em)), 3cqi);
			overflow-wrap: anywhere;
			border-inline-end: 1px solid color-mix(in srgb, currentColor 22%, transparent);
			/* The fill over the page's own canvas, so a see-through colour never lets values show through. */
			background: linear-gradient(var(--so-table-pin-fill, var(--so-color-background, Canvas)), var(--so-table-pin-fill, var(--so-color-background, Canvas))) Canvas;
			color: var(--so-table-pin-text, inherit);
		}
	}
	/* At phone widths a link alone in its cell is a tap target of a fingertip's size, its words centred in it. */
	@media screen and (max-width: 767.98px) {
		.so-table__cell > :global(a.so-table__cell-link) {
			display: inline-block;
			align-content: center;
			min-block-size: 44px;
			min-inline-size: 44px;
		}
	}
	@media screen and (forced-colors: active) {
		:where(.so-table__scroll--pinned) .so-table__cell:where(:first-child) {
			background: Canvas;
			color: CanvasText;
			border-inline-end-color: CanvasText;
		}
	}
	/* Printed, every column is on the sheet whatever the visitor had scrolled to: the region stops scrolling, and the
	   columns share the sheet's width, a long word breaking rather than running off its edge. Each row stays whole, and
	   the column names repeat at the top of each sheet. */
	@media print {
		.so-table__scroll {
			overflow: visible;
		}
		.so-table__cell {
			min-width: 0;
			padding-inline: 0.5em;
			overflow-wrap: anywhere;
		}
		.so-table__table thead {
			display: table-header-group;
		}
		.so-table__table tr {
			break-inside: avoid;
		}
	}
</style>
`;
