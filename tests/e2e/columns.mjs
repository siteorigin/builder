// Column layouts (#514). Insert offers 2 and 3 columns near its top: one click adds a Grid holding that many empty
// columns, each framed on the canvas, as one change with the first column selected, so the next element fills it. A
// plain click on another column selects it and Insert fills that, one change per insert, each its own Undo; one more
// Undo takes the layout away with the Section made for it. A Section placement arranges its own columns from the
// Inspector without Parts: Column layout turns its Container into a narrow-and-wide grid with separate row and column
// gaps, on that Section alone. The uneven starters (#665) work the same way: a Bento grid of a two-wide featured tile
// and a two-tall tile, and on twelve even tracks (#4898) a 5 / 7 split and a 4 / 8 sidebar pinned below the site
// header, each laid out on desktop and stacked on phones. The split restructures from the Inspector's Layout header:
// columns swapped, added, removed and switched to a Row, each one change with its own Undo. A grid's row heights and packing are set there too, and an item in a grid
// shows its Column span and Row span without opening a group (#666).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('columns');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Column Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
await win.evaluate(() => {
  window.__columnShownRevisions = [];
  window.addEventListener('message', (event) => {
    if (event.data?.type === 'revisionApplied' && Number.isSafeInteger(event.data.payload?.revision))
      window.__columnShownRevisions.push(event.data.payload.revision);
  });
});

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const page = async () => {
  const s = await snapshot();
  return s.pages[s.site.homePageId];
};
const owner = async () => ({ kind: 'page', id: (await snapshot()).site.homePageId });
/** Changes History holds, applied (it trims old ones by size, which none of these reach). */
const applied = () => win.evaluate(async () => (await window.builder.project.snapshot()).history.entries.filter((e) => e.applied).length);
const shown = () =>
  eventually(async () => {
    const revision = await win.evaluate(async () => (await window.builder.project.snapshot()).revision);
    assert.ok(
      await win.evaluate((at) => window.__columnShownRevisions.includes(at), revision),
      `the canvas has shown revision ${revision}`
    );
  }, 30000);
/** The chip on the canvas names what is selected ("Columns actions"); none shows with nothing selected. */
const chip = () => win.locator('.ov-chip:not(.editing)');
const selected = async () => ((await chip().count()) ? await chip().first().getAttribute('aria-label') : null);
const panel = win.locator('.side-panel-view:not([hidden])');
const openInsert = async () => {
  if ((await panel.locator('.insert-group[data-group="basics"]').count()) === 0) await win.locator('.rail [aria-label="Insert"]').click();
  await panel.locator('.insert-group[data-group="basics"]').waitFor();
};
const tile = (label) =>
  panel.locator('.insert-tile.basic', {
    has: win.locator('strong', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
  });
const at = (id) => frame.locator(`[data-so-node="${id}"]`).first();
/** The element's box in the page, and whether the canvas frames it as an empty container. */
const boxOf = (id) =>
  at(id).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height, framed: el.getAttribute('data-so-empty-layout') };
  });
/** A plain click on the middle of an element in the page, scaled from the zoomed-out canvas to the window. */
const clickMiddle = async (locator) => {
  const p = await locator.evaluate((el) => {
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: innerWidth };
  });
  const box = await win.locator('.frame-box iframe').boundingBox();
  const scale = box.width / p.width;
  await win.mouse.click(box.x + p.x * scale, box.y + p.y * scale);
};
const undo = () =>
  win
    .locator('.toolbar')
    .getByRole('button', { name: /^Undo\b/ })
    .click();
/** Shows the page at a size, once the canvas is that wide: under 768px for Phone, 1024px and up for Desktop. */
const showAt = async (size) => {
  await win.locator('.toolbar').getByRole('radio', { name: size, exact: true }).click();
  await eventually(async () => {
    const width = await frame.locator('body').evaluate(() => innerWidth);
    const wide = { Phone: width < 768, Tablet: width >= 768 && width < 1024, Desktop: width >= 1024 };
    assert.ok(wide[size], `the canvas shows ${size}: ${width}px`);
  }, 15000);
};

try {
  step('Insert offers the column layouts below the theme’s sections, beside the Row and the Grid');
  await openInsert();
  const groups = await panel.locator('.insert-group').evaluateAll((els) => els.map((g) => g.dataset.group ?? g.dataset.kind));
  assert.ok(
    groups.indexOf('columns') >= 0 && groups.indexOf('columns') > groups.lastIndexOf('section'),
    `the column layouts come after the sections: ${groups}`
  );
  const columnTiles = await panel.locator('.insert-group[data-group="columns"] .insert-tile strong').allInnerTexts();
  assert.deepEqual(columnTiles, [
    '2 columns',
    '3 columns',
    '4 columns',
    '5 / 7 split',
    '7 / 5 split',
    '4 / 8 sidebar',
    'Twelve-column grid',
    'Bento grid',
    'Row',
    'Grid'
  ]);
  await panel.locator('.insert-group[data-group="columns"]').screenshot({ path: join(OUT, 'column-layouts.png') });

  step('2 columns: one change adds a Grid with two empty, framed columns side by side, the first selected to fill');
  const before = await applied();
  const rootsBefore = (await page()).rootIds.length;
  await tile('2 columns').click();
  const { gridId, columns, sectionId } = await eventually(async () => {
    const p = await page();
    const grid = Object.values(p.nodes).find((n) => n.kind === 'element' && n.name === 'Columns');
    assert.ok(grid, 'the Grid is on the page');
    assert.equal(grid.children.length, 2, 'with two columns');
    const section = Object.values(p.nodes).find((n) => n.kind === 'instance' && n.slots?.content?.includes(grid.id));
    assert.ok(section, 'in a new Section');
    return { gridId: grid.id, columns: grid.children, sectionId: section.id };
  }, 30000);
  // History is installed just after the change itself, so the count is read once it has caught up.
  await eventually(async () => assert.equal(await applied(), before + 1, 'one change'), 15000);
  await eventually(async () => assert.equal(await selected(), 'Column 1 actions', 'the first column is selected, ready to fill'), 15000);
  const [left, right] = columns;
  await eventually(async () => {
    const [l, r] = [await boxOf(left), await boxOf(right)];
    assert.deepEqual([l.framed, r.framed], ['Column 1', 'Column 2'], 'each empty column is framed with the name its chip shows');
    assert.ok(l.height >= 72 && r.height >= 72, `each is tall enough to pick: ${JSON.stringify([l, r])}`);
    assert.ok(Math.abs(l.y - r.y) < 2 && l.x + l.width <= r.x, `side by side: ${JSON.stringify([l, r])}`);
    // Two tracks on desktop, not the three a plain Grid starts with.
    assert.equal(await at(gridId).evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2);
  }, 30000);
  await win.screenshot({ path: join(OUT, 'two-columns.png') });

  step('Style’s Order shows Column 2 first on phones alone, and leaves it in its place on desktop (#4134)');
  await clickMiddle(at(right));
  await eventually(async () => assert.equal(await selected(), 'Column 2 actions'), 10000);
  await openInspector(win);
  const style = win.locator('#dock-panel-inspect');
  const section = style.locator('[data-section="prim-style"]');
  if ((await style.getByRole('radiogroup', { name: 'Edit styles for' }).count()) === 0) await section.getByRole('button').first().click();
  await showAt('Phone');
  await style.getByRole('radiogroup', { name: 'Edit styles for' }).getByRole('radio', { name: 'Phone' }).click();
  const order = style.locator('.style-row[data-prop="order"] input');
  await order.fill('-1');
  await order.press('Enter');
  await eventually(async () => {
    const [l, r] = [await boxOf(left), await boxOf(right)];
    assert.ok(r.y + r.height <= l.y + 2, `Column 2 is above Column 1 on a phone: ${JSON.stringify([l, r])}`);
  }, 30000);
  await win.screenshot({ path: join(OUT, 'column-2-first-on-phone.png') });
  for (const size of ['Tablet', 'Desktop']) {
    await showAt(size);
    await eventually(async () => {
      const [l, r] = [await boxOf(left), await boxOf(right)];
      assert.ok(Math.abs(l.y - r.y) < 2 && l.x + l.width <= r.x, `in its own place on ${size}: ${JSON.stringify([l, r])}`);
    }, 30000);
  }
  assert.deepEqual((await page()).nodes[gridId].children, columns, 'Order moves nothing in the document');
  // History catches up just after the change, so Undo waits for it.
  await eventually(async () => assert.equal(await applied(), before + 2, 'Order was one change'), 15000);
  await undo();
  await eventually(async () => {
    assert.equal(await applied(), before + 1);
    assert.equal((await page()).nodes[right].styles?.phone?.order, undefined);
  }, 15000);
  await shown();

  step(
    'Insert fills the selected first column; a plain click on the second selects it, and Insert fills that: one change, and one Undo, each'
  );
  const fill = async (column, label, tag, click) => {
    if (click) await clickMiddle(at(column));
    const name = (await page()).nodes[column].name;
    await eventually(async () => assert.equal(await selected(), `${name} actions`, `${name} is selected`), 10000);
    const n = await applied();
    await tile(label).click();
    const child = await eventually(async () => {
      const p = await page();
      assert.equal(p.nodes[column].children.length, 1, `${label} lands in ${name}`);
      const c = p.nodes[p.nodes[column].children[0]];
      assert.deepEqual([c.kind, c.tag], ['text', tag]);
      return c.id;
    }, 30000);
    await eventually(async () => assert.equal(await applied(), n + 1, 'one change'), 15000);
    await eventually(
      async () =>
        assert.equal(
          await at(column).evaluate((el, id) => !!el.querySelector(`[data-so-node="${id}"]`), child),
          true,
          `${label} shows inside ${name}`
        ),
      30000
    );
    return child;
  };
  await openInsert();
  await fill(left, 'Heading', 'h2', true);
  await fill(right, 'Paragraph', 'p', true);
  assert.deepEqual((await page()).nodes[gridId].children, columns, 'the Grid still holds just its two columns');
  await eventually(
    async () =>
      assert.deepEqual([(await boxOf(left)).framed, (await boxOf(right)).framed], [null, null], 'filled columns lose their frames'),
    30000
  );
  await win.screenshot({ path: join(OUT, 'two-columns-filled.png') });

  await undo();
  await eventually(async () => {
    const p = await page();
    assert.deepEqual(
      [p.nodes[left].children.length, p.nodes[right].children.length],
      [1, 0],
      'the first Undo empties the right column alone'
    );
  }, 15000);
  await eventually(async () => assert.equal((await boxOf(right)).framed, 'Column 2', 'and it is framed again'), 30000);
  await undo();
  await eventually(async () => assert.equal((await page()).nodes[left].children.length, 0, 'the second empties the left'), 15000);
  await undo();
  await eventually(async () => {
    const p = await page();
    assert.equal(p.nodes[gridId], undefined, 'the third takes the layout away');
    assert.equal(p.nodes[sectionId], undefined, 'with the Section made for it');
    assert.equal(p.rootIds.length, rootsBefore);
  }, 15000);
  await eventually(async () => assert.equal(await applied(), before, 'History is back where it started'), 15000);

  /** Each cell's box, by name. */
  const boxes = async (cells) => {
    const p = await page();
    return Object.fromEntries(await Promise.all(cells.map(async (id) => [p.nodes[id].name, await boxOf(id)])));
  };
  const near = (a, b, what, slack = 3) => assert.ok(Math.abs(a - b) <= slack, `${what}: ${a} against ${b}`);
  /** Twelve even tracks, the cells side by side in a row, each as wide as the tracks it spans and the gutters between. */
  const onTracks = (b, tracks, names, spans) => {
    assert.equal(tracks.length, 12, `twelve columns: ${tracks}`);
    for (const t of tracks) near(t, tracks[0], 'even tracks', 1);
    const gap = b[names[1]].x - (b[names[0]].x + b[names[0]].width);
    near(gap, 24, 'a 24px gutter', 1);
    let x = b[names[0]].x;
    names.forEach((name, i) => {
      near(b[name].y, b[names[0]].y, `${name} in the same row`);
      near(b[name].x, x, `${name} starts on a track line`, 1);
      near(b[name].width, spans[i] * tracks[0] + (spans[i] - 1) * gap, `${name} spans ${spans[i]} tracks`, 2);
      x += b[name].width + gap;
    });
  };
  const STARTERS = [
    {
      tile: 'Bento grid',
      cells: ['Featured tile', 'Tall tile', 'Tile 3', 'Tile 4'],
      // Three columns: the featured tile two wide, the tall tile two high beside it, two tiles under the featured one.
      desktop: (b, tracks) => {
        assert.equal(tracks.length, 3, `three columns: ${tracks}`);
        const { 'Featured tile': f, 'Tall tile': t, 'Tile 3': c, 'Tile 4': d } = b;
        near(f.y, t.y, 'the featured and tall tiles share the top row');
        near(f.width, c.width + d.width + (d.x - c.x - c.width), 'the featured tile spans the two columns under it');
        near(f.x, c.x, 'the featured tile starts where Tile 3 does');
        assert.ok(t.x >= f.x + f.width, 'the tall tile is beside the featured one');
        near(c.y, d.y, 'Tiles 3 and 4 share the second row');
        assert.ok(c.y >= f.y + f.height, 'under the featured tile');
        near(t.y + t.height, c.y + c.height, 'the tall tile runs down both rows');
      }
    },
    {
      tile: '5 / 7 split',
      cells: ['Column 1', 'Column 2'],
      desktop: (b, tracks) => onTracks(b, tracks, ['Column 1', 'Column 2'], [5, 7])
    },
    {
      tile: '4 / 8 sidebar',
      cells: ['Sidebar', 'Main'],
      desktop: (b, tracks) => onTracks(b, tracks, ['Sidebar', 'Main'], [4, 8])
    }
  ];
  for (const starter of STARTERS) {
    step(`${starter.tile}: one change adds its empty, framed cells laid out on desktop, the first selected to fill`);
    await win.keyboard.press('Escape');
    await openInsert();
    const n = await applied();
    const roots = (await page()).rootIds.length;
    await tile(starter.tile).click();
    const {
      gridId: grid,
      cells,
      sectionId: section
    } = await eventually(async () => {
      const p = await page();
      const g = Object.values(p.nodes).find((x) => x.kind === 'element' && x.name === starter.tile);
      assert.ok(g, `the ${starter.tile} is on the page`);
      assert.deepEqual(
        g.children.map((id) => p.nodes[id].name),
        starter.cells
      );
      const s = Object.values(p.nodes).find((x) => x.kind === 'instance' && x.slots?.content?.includes(g.id));
      assert.ok(s, 'in a new Section');
      return { gridId: g.id, cells: g.children, sectionId: s.id };
    }, 30000);
    await eventually(async () => assert.equal(await applied(), n + 1, 'one change'), 15000);
    await eventually(
      async () => assert.equal(await selected(), `${starter.cells[0]} actions`, 'the first cell is selected, ready to fill'),
      15000
    );
    await eventually(async () => {
      const b = await boxes(cells);
      for (const [name, box] of Object.entries(b)) {
        assert.equal(box.framed, name, `${name} is framed with its own name`);
        assert.ok(box.height >= 72, `${name} is tall enough to pick: ${JSON.stringify(box)}`);
      }
      starter.desktop(b, await at(grid).evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').map(parseFloat)));
    }, 30000);
    await win.screenshot({ path: join(OUT, `${starter.tile.replace(/\W+/g, '-').toLowerCase()}.png`) });

    step(`${starter.tile}: Insert fills the selected cell, and a plain click picks the next to fill`);
    await openInsert();
    await fill(cells[0], 'Heading', 'h2', false);
    await fill(cells[1], 'Paragraph', 'p', true);
    await eventually(async () => {
      const b = await boxes(cells);
      assert.deepEqual(
        Object.values(b).map((x) => x.framed),
        starter.cells.map((cell, i) => (i < 2 ? null : cell)),
        'filled cells lose their frames, the empty ones keep theirs'
      );
    }, 30000);

    step(`${starter.tile}: one column on phones, the cells one above the other in order`);
    await showAt('Phone');
    await eventually(async () => {
      assert.deepEqual(
        await at(grid).evaluate((el) => [getComputedStyle(el).display, getComputedStyle(el).gridTemplateColumns.split(' ').length]),
        ['grid', 1],
        'one column'
      );
      const list = Object.values(await boxes(cells));
      for (let i = 1; i < list.length; i++) {
        near(list[i].x, list[0].x, 'stacked at the same edge', 2);
        assert.ok(list[i].y >= list[i - 1].y + list[i - 1].height, `each below the last: ${JSON.stringify(list)}`);
      }
      if (starter.tile === '4 / 8 sidebar')
        assert.equal(
          await at(cells[0]).evaluate((el) => getComputedStyle(el).position),
          'static',
          'the sidebar scrolls with the page on phones'
        );
    }, 30000);
    await win.screenshot({ path: join(OUT, `${starter.tile.replace(/\W+/g, '-').toLowerCase()}-phone.png`) });
    await showAt('Desktop');

    let changes = 2;
    if (starter.tile === '4 / 8 sidebar') {
      step('4 / 8 sidebar: the sidebar stays pinned below the site header while a long main column scrolls past');
      const tall = await win.evaluate(
        async ({ host, main }) =>
          (
            await window.builder.project.apply(
              { operations: [{ type: 'node.setStyle', owner: host, nodeId: main, scope: 'base', property: 'minHeight', value: '2400px' }] },
              { label: 'Long main column' }
            )
          ).ok,
        { host: await owner(), main: cells[1] }
      );
      assert.ok(tall);
      changes++;
      /** The sidebar and main column with the page scrolled `travel` pixels past the grid's top, instantly. */
      const scrolled = (travel) =>
        at(cells[0]).evaluate((el, travel) => {
          const grid = el.parentElement;
          const main = el.nextElementSibling;
          scrollTo({ top: grid.getBoundingClientRect().top + scrollY + travel, behavior: 'instant' });
          const css = getComputedStyle(el);
          const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
          const header = parseFloat(css.getPropertyValue('--so-header-offset'));
          return {
            position: css.position,
            // Below the header's published offset (4.5rem when none is), and 1.5rem more.
            expected: (Number.isNaN(header) ? 4.5 * rem : header) + 1.5 * rem,
            sidebar: el.getBoundingClientRect().top,
            main: main.getBoundingClientRect().top,
            mainHeight: main.getBoundingClientRect().height
          };
        }, travel);
      await eventually(async () => {
        for (const travel of [900, 1500]) {
          const p = await scrolled(travel);
          assert.equal(p.position, 'sticky', JSON.stringify(p));
          assert.ok(p.mainHeight >= 2400, `the main column is long: ${JSON.stringify(p)}`);
          assert.ok(p.main < 0, `the main column has scrolled up past the top: ${JSON.stringify(p)}`);
          near(p.sidebar, p.expected, `${travel}px down, the sidebar is held below the header`, 2);
        }
      }, 30000);
      await win.screenshot({ path: join(OUT, 'sidebar-pinned.png') });
    }

    step(`${starter.tile}: each change has its own Undo, and one more takes the layout away with its Section`);
    // The project change can resolve before its History entry is installed. Undo only after every change above has
    // reached History, or a quick run may undo an earlier entry and leave the layout behind.
    await eventually(async () => assert.equal(await applied(), n + changes + 1, 'the layout and each fill are in History'), 15000);
    await shown();
    for (let i = 0; i < changes; i++) {
      const before = await applied();
      await undo();
      await eventually(async () => assert.equal(await applied(), before - 1, `Undo ${i + 1} steps back one change`), 15000);
      await shown();
    }
    await eventually(async () => {
      const p = await page();
      assert.deepEqual(
        cells.map((id) => p.nodes[id].children.length),
        starter.cells.map(() => 0),
        'the cells are empty again'
      );
    }, 15000);
    await undo();
    await eventually(async () => {
      const p = await page();
      assert.equal(p.nodes[grid], undefined, `one Undo takes the ${starter.tile} away`);
      assert.equal(p.nodes[section], undefined, 'with the Section made for it');
      assert.equal(p.rootIds.length, roots);
    }, 15000);
    await eventually(async () => assert.equal(await applied(), n, 'History is back where it started'), 15000);
  }

  step('5 / 7 split: the Inspector’s Layout header swaps, adds and removes its columns and switches it to a Row, one change each (#4898)');
  await win.keyboard.press('Escape');
  await openInsert();
  const start = await applied();
  await tile('5 / 7 split').click();
  const split = await eventually(async () => {
    const p = await page();
    const g = Object.values(p.nodes).find((x) => x.kind === 'element' && x.name === '5 / 7 split');
    assert.ok(g, 'the split is on the page');
    return g.id;
  }, 30000);
  await eventually(async () => assert.equal(await applied(), start + 1, 'one change'), 15000);
  const layersRail = win.locator('.rail [aria-label="Layers"]');
  if ((await layersRail.getAttribute('aria-pressed')) !== 'true') await layersRail.click();
  const splitRow = win.locator(`.layers-tree [role="treeitem"][data-node="${split}"]`);
  await splitRow.click();
  await eventually(async () => assert.equal(await splitRow.getAttribute('aria-selected'), 'true', 'the split is selected'), 10000);
  await openInspector(win);
  const layoutHead = win.locator('#dock-panel-inspect .style-group[data-group="layout"] .style-group-action');
  /** Picks a Layout action and waits for its one change to land. */
  const choose = async (label) => {
    const n = await applied();
    await layoutHead.click();
    await win.getByRole('menuitem', { name: label, exact: true }).click();
    await eventually(async () => assert.equal(await applied(), n + 1, `${label}: one change`), 15000);
    await shown();
  };
  /** Each column's desktop span, in order, and the split's layout. */
  const shape = async () => {
    const p = await page();
    return [p.nodes[split].styles?.base?.layout, p.nodes[split].children.map((id) => p.nodes[id].styles?.desktop?.columnSpan)];
  };
  /** The columns laid on the split's twelve tracks on the canvas, by their spans. */
  const laid = async (spans) => {
    const p = await page();
    const ids = p.nodes[split].children;
    const b = Object.fromEntries(await Promise.all(ids.map(async (id, i) => [`#${i}`, await boxOf(id)])));
    onTracks(
      b,
      await at(split).evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').map(parseFloat)),
      ids.map((_, i) => `#${i}`),
      spans
    );
  };
  /** The split's columns, in document order. */
  const columnOrder = async () => (await page()).nodes[split].children;
  await eventually(async () => assert.deepEqual(await shape(), ['grid', ['5', '7']]), 15000);
  const [first, second] = await columnOrder();
  await choose('Swap columns');
  // The columns themselves change places, each keeping its span.
  await eventually(
    async () =>
      assert.deepEqual(
        [await shape(), await columnOrder()],
        [
          ['grid', ['7', '5']],
          [second, first]
        ]
      ),
    15000
  );
  await eventually(() => laid([7, 5]), 30000);
  await choose('Add column');
  await eventually(async () => assert.deepEqual(await shape(), ['grid', ['4', '3', '5']]), 15000);
  const added = (await columnOrder())[1];
  assert.deepEqual(await columnOrder(), [second, added, first], 'the new column shares the wide one’s tracks, beside it');
  await eventually(() => laid([4, 3, 5]), 30000);
  await win.screenshot({ path: join(OUT, 'split-restructured.png') });
  await choose('Remove empty column');
  // The last empty column goes, its tracks given to the one before it.
  await eventually(
    async () =>
      assert.deepEqual(
        [await shape(), await columnOrder()],
        [
          ['grid', ['4', '8']],
          [second, added]
        ]
      ),
    15000
  );
  await choose('Switch to Row');
  await eventually(async () => {
    assert.deepEqual((await shape())[0], 'row');
    assert.equal(await at(split).evaluate((el) => getComputedStyle(el).display), 'flex', 'a Row on the canvas');
  }, 30000);
  // Each restructuring is one Undo, back to the 5 / 7 split as inserted.
  for (const back of [
    [
      ['grid', ['4', '8']],
      [second, added]
    ],
    [
      ['grid', ['4', '3', '5']],
      [second, added, first]
    ],
    [
      ['grid', ['7', '5']],
      [second, first]
    ],
    [
      ['grid', ['5', '7']],
      [first, second]
    ]
  ]) {
    const n = await applied();
    await undo();
    await eventually(async () => assert.equal(await applied(), n - 1, 'one step back'), 15000);
    await eventually(async () => assert.deepEqual([await shape(), await columnOrder()], back), 15000);
    await shown();
  }
  await eventually(() => laid([5, 7]), 30000);
  await undo();
  await eventually(async () => assert.equal((await page()).nodes[split], undefined, 'one more Undo takes the split away'), 15000);
  await eventually(async () => assert.equal(await applied(), start, 'History is back where it started'), 15000);

  step('a Section placement arranges its columns from the Inspector, without Parts');
  const host = await owner();
  const made = await win.evaluate(async (host) => {
    const r = await window.builder.project.apply(
      {
        operations: [
          { type: 'node.insert', owner: host, parentId: null, componentId: 'layout.section' },
          { type: 'node.insert', owner: host, parentId: null, componentId: 'layout.section' }
        ]
      },
      { label: 'Add two sections' }
    );
    if (!r.ok) throw new Error(r.error?.message);
    const [one, two] = r.results.map((x) => x.nodeId);
    const fill = await window.builder.project.apply(
      {
        operations: [one, one, two].map((id, i) => ({
          type: 'node.insert',
          owner: host,
          parentId: id,
          slot: 'content',
          primitive: 'paragraph',
          text: ['Narrow side', 'Wide side', 'Other section'][i]
        }))
      },
      { label: 'Fill them' }
    );
    if (!fill.ok) throw new Error(fill.error?.message);
    return { one, two, first: fill.results[0].nodeId, other: fill.results[2].nodeId };
  }, host);
  await eventually(async () => assert.equal(await at(made.first).count(), 1, 'the sections show'), 30000);
  const layers = win.locator('.rail [aria-label="Layers"]');
  if ((await layers.getAttribute('aria-pressed')) !== 'true') await layers.click();
  const layer = (id) => win.locator(`.layers-tree [role="treeitem"][data-node="${id}"]`);
  await layer(made.one).click();
  await eventually(async () => assert.equal(await layer(made.one).getAttribute('aria-selected'), 'true', 'the Section is selected'), 10000);
  await openInspector(win);
  const inspector = win.locator('#dock-panel-inspect');
  const columnLayout = inspector.locator('.section', { has: win.locator('.section-head', { hasText: /Column layout/ }) });
  await columnLayout.waitFor();
  const row = (prop) => columnLayout.locator(`.style-row[data-prop="${prop}"]`);
  // Only what arranges columns: the Container's width and text alignment stay with its own styles.
  assert.equal(await columnLayout.locator('.style-row[data-prop="maxWidth"], .style-row[data-prop="textAlign"]').count(), 0);
  await row('layout').locator('select').selectOption('grid');
  await row('gridTemplate').waitFor();
  await row('gridTemplate').locator('select').first().selectOption('1fr 2fr');
  // A grid's list is long, so the rarer rows, the separate gaps among them, open from the line under its rows.
  const more = columnLayout.locator('.style-group[data-group="layout"] :is(.style-group-toggle, .style-group-more)');
  assert.equal(await row('gridTemplateRows').count(), 0);
  await more.click();
  await row('rowGap').locator('select').first().selectOption('token:space.xl');
  await row('columnGap').locator('select').first().selectOption('token:space.sm');
  const inner = frame.locator(`.so-o-${made.one}-container`);
  await eventually(async () => {
    const css = await inner.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        display: s.display,
        tracks: s.gridTemplateColumns.split(' ').map(parseFloat),
        rowGap: parseFloat(s.rowGap),
        columnGap: parseFloat(s.columnGap)
      };
    });
    assert.equal(css.display, 'grid', JSON.stringify(css));
    assert.equal(css.tracks.length, 2, JSON.stringify(css));
    assert.ok(Math.abs(css.tracks[1] / css.tracks[0] - 2) < 0.1, `the second column is twice the first: ${JSON.stringify(css)}`);
    assert.ok(css.rowGap > css.columnGap && css.columnGap > 0, `separate gaps: ${JSON.stringify(css)}`);
  }, 30000);
  await eventually(async () => {
    const p = await page();
    assert.deepEqual(p.nodes[made.one].overrides?.container?.base, {
      layout: 'grid',
      gridTemplate: '1fr 2fr',
      rowGap: { token: 'space.xl' },
      columnGap: { token: 'space.sm' }
    });
    assert.equal(p.nodes[made.two].overrides, undefined, 'the other Section keeps its own layout');
  }, 15000);
  await eventually(async () => assert.match(await columnLayout.locator('.section-head').innerText(), /(^|\D)4 changes/), 15000);
  await columnLayout.screenshot({ path: join(OUT, 'section-column-layout.png') });

  step('a grid’s row heights and packing are set beside its columns (#666)');
  await row('gridAutoRows').locator('select').first().selectOption('minmax(12rem, auto)');
  await row('gridAutoFlow').locator('select').selectOption('dense');
  await eventually(async () => {
    const css = await inner.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.gridAutoFlow, s.gridAutoRows];
    });
    assert.deepEqual(css, ['dense', 'minmax(192px, auto)']);
  }, 30000);

  step('Row sizes and Extra column widths join them, each with its track editor (#4868)');
  for (const [prop, label, size] of [
    ['gridTemplateRows', 'Row sizes', '200px'],
    ['gridAutoColumns', 'Extra column widths', '120px']
  ]) {
    const tracks = row(prop).locator('.style-tracks');
    await tracks.getByRole('button', { name: 'CSS', exact: true }).click();
    await tracks.getByLabel(`${label} CSS value`).fill(size);
    await tracks.getByLabel(`${label} CSS value`).press('Enter');
    await eventually(async () => assert.equal((await page()).nodes[made.one].overrides?.container?.base?.[prop], size), 15000);
    await tracks.getByRole('button', { name: 'CSS', exact: true }).click();
  }
  await eventually(async () => {
    const [rows, extra] = await inner.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.gridTemplateRows, s.gridAutoColumns];
    });
    assert.equal(rows.split(' ')[0], '200px', rows);
    assert.equal(extra, '120px');
  }, 30000);
  await columnLayout.screenshot({ path: join(OUT, 'section-grid-tracks.png') });

  step('a grid item shows Column start, Column span and Row span in Layout with every group closed; an item outside a grid does not');
  // The shipped Section is code; grid-child inspection follows the editable tree of a managed Section.
  const gridMade = await win.evaluate(async (host) => {
    const def = await window.builder.project.apply(
      {
        operations: [
          {
            type: 'component.upsert',
            name: 'Grid Section',
            properties: {},
            slots: { content: { label: 'Content' } },
            parts: { container: { nodeId: 'container', label: 'Container' } },
            nodes: [
              { kind: 'element', id: 'root', tag: 'section', children: ['container'] },
              { kind: 'element', id: 'container', tag: 'div', styles: { base: { layout: 'grid', columns: 2 } }, children: ['content'] },
              { kind: 'slot', id: 'content', slot: 'content' }
            ]
          }
        ]
      },
      { label: 'Make grid section' }
    );
    if (!def.ok) throw new Error(def.error?.message);
    const placed = await window.builder.project.apply(
      {
        operations: [
          { type: 'node.insert', owner: host, parentId: null, definitionId: def.results[0].definitionId },
          { type: 'node.insert', owner: host, parentId: null, definitionId: def.results[0].definitionId }
        ]
      },
      { label: 'Place grid sections' }
    );
    if (!placed.ok) throw new Error(placed.error?.message);
    const [one, two] = placed.results.map((r) => r.nodeId);
    const plain = await window.builder.project.apply(
      {
        operations: [
          { type: 'node.setStyle', owner: host, nodeId: two, partId: 'container', scope: 'base', property: 'layout', value: 'stack' }
        ]
      },
      { label: 'Keep second section stacked' }
    );
    if (!plain.ok) throw new Error(plain.error?.message);
    const filled = await window.builder.project.apply(
      {
        operations: [
          { type: 'node.insert', owner: host, parentId: one, slot: 'content', primitive: 'paragraph', text: 'Grid item' },
          { type: 'node.insert', owner: host, parentId: two, slot: 'content', primitive: 'paragraph', text: 'Other item' }
        ]
      },
      { label: 'Fill grid sections' }
    );
    if (!filled.ok) throw new Error(filled.error?.message);
    return { one, two, first: filled.results[0].nodeId, other: filled.results[1].nodeId };
  }, host);
  const spanRows = inspector.locator(
    '.style-group[data-group="layout"] .style-row:is([data-prop="columnStart"], [data-prop="columnSpan"], [data-prop="rowSpan"])'
  );
  /** Selects a paragraph inside the Section already selected, or inside another one. */
  const pick = async (section, id) => {
    const branch = layer(section);
    if ((await branch.getAttribute('aria-expanded')) === 'false') await branch.locator('.tree-toggle').click();
    await layer(id).click();
    await eventually(async () => assert.equal(await layer(id).getAttribute('aria-selected'), 'true', 'the paragraph is selected'));
    await inspector.locator('.style-group').first().waitFor();
    assert.equal(
      await inspector.locator(':is(.style-group-toggle, .style-group-more)[aria-expanded="true"]').count(),
      0,
      'no group is open'
    );
  };
  await pick(gridMade.one, gridMade.first);
  await eventually(async () => assert.equal(await spanRows.count(), 3, 'the start and both spans show for a grid item'), 10000);
  await inspector.locator('.style-group[data-group="layout"]').screenshot({ path: join(OUT, 'grid-item-spans.png') });
  // A start line and a span compose, and the item stays where it was in the document.
  const lines = () => at(gridMade.first).evaluate((el) => [getComputedStyle(el).gridColumnStart, getComputedStyle(el).gridColumnEnd]);
  const siblings = () => at(gridMade.first).evaluate((el) => [...el.parentElement.children].indexOf(el));
  const place = await siblings();
  await inspector.locator('.style-row[data-prop="columnStart"] select').selectOption('2');
  await inspector.locator('.style-row[data-prop="columnSpan"] select').selectOption('1');
  await eventually(async () => assert.deepEqual(await lines(), ['2', 'span 1']), 30000);
  assert.equal(await siblings(), place, 'a start line moves nothing in the document');
  await inspector.locator('.style-row[data-prop="columnSpan"] select').selectOption('full');
  await eventually(async () => assert.deepEqual(await lines(), ['1', '-1']), 30000);
  await inspector.locator('.style-row[data-prop="rowSpan"] select').selectOption('2');
  await eventually(async () => assert.equal(await at(gridMade.first).evaluate((el) => getComputedStyle(el).gridRowEnd), 'span 2'), 30000);
  await pick(gridMade.two, gridMade.other);
  await eventually(async () => assert.equal(await spanRows.count(), 0, 'outside a grid they stay behind the group’s heading'), 10000);

  assert.deepEqual(errors, [], 'no page errors');
} finally {
  await app.close();
}
// Only once the app has closed: it writes to its folder until then. A failed run keeps it for inspection.
cleanup();
console.log('\ncolumns: all checks passed');
