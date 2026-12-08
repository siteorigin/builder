import type { ReactNode } from 'react';
import { ArrowLeftRight, BetweenVerticalEnd, Columns3, LayoutGrid, Rows3, SquareMinus } from 'lucide-react';
import type { ElementRef } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { CONTAINER_NAMES, type ContainerKind, type LayoutAction } from '@shared/container-layout';
import type { MenuItem } from '../components/ui';
import { layoutTarget, restructureContainer } from '../lib/container-layout';
import { nodeLabel } from '@shared/insert-at';

/** The icons for each kind of container, as Wrap shows them. */
const ICONS: Record<ContainerKind, ReactNode> = { stack: <Rows3 />, row: <Columns3 />, grid: <LayoutGrid /> };

/**
 * Quick restructuring of the container `ref` names (#4898), the same in the canvas's menu and the Inspector's Layout
 * header: switch it to a Stack, Row or Grid with what it holds kept, and on a grid whose items are its columns, add a
 * column, remove an empty one, or swap two neighbours. Each is one change, one Undo. `act`
 * runs a chosen action (the canvas's menu checks first that the element is still there).
 */
export function layoutItems(
  snap: ProjectSnapshot | null | undefined,
  ref: ElementRef | null,
  act: (run: () => Promise<unknown>) => void = (run) => void run()
): MenuItem[] {
  const target = layoutTarget(snap, ref);
  if (!target) return [];
  const { offers } = target;
  const run = (action: LayoutAction) => () => act(() => restructureContainer(target.ref, action));
  const cols = offers.columns;
  const name = (id: string) => nodeLabel(snap!.state, target.ref.owner, id);
  return [
    ...offers.switchTo.map((k): MenuItem => ({
      label: `Switch to ${CONTAINER_NAMES[k]}`,
      icon: ICONS[k],
      onSelect: run({ kind: 'switch', to: k })
    })),
    ...(cols?.add ? [{ label: 'Add column', icon: <BetweenVerticalEnd />, onSelect: run({ kind: 'addColumn' }) }] : []),
    ...(cols?.remove
      ? [{ label: 'Remove empty column', icon: <SquareMinus />, onSelect: run({ kind: 'removeColumn', childId: cols.remove }) }]
      : []),
    // Two columns swap places; of more, each pair of neighbours is named, so one click moves just those two.
    ...(cols?.swaps.map(([left, right]): MenuItem => ({
      label: cols.swaps.length === 1 ? 'Swap columns' : `Swap ${name(left)} and ${name(right)}`,
      icon: <ArrowLeftRight />,
      onSelect: run({ kind: 'swapColumns', leftId: left })
    })) ?? [])
  ];
}
