import { Scan } from 'lucide-react';
import { useStore } from '../store';
import { Tooltip } from '../components/Tooltip';
import { useWindowWidth } from '../components/ui';
import { pageRoomHelps, pageRoomOffered, pageRoomShown, roomListName } from '../lib/page-room';
import { runCanvasCommand } from '../lib/canvas-commands';
import { useTransitionAnnouncement } from '../lib/announce';
import { LEFT_TABS } from './LeftTabs';

/**
 * Hide sidebar and fit page in the status bar (#6781), beside the selection's path: offered where the open panels leave the
 * page under a legible scale at Fit (lib/page-room pageRoomHelps; at 100% the page is cut off there instead), and while
 * it is on, the way back to the list it put away. The path beside it keeps the selection's branch in view while the list
 * is away. It also says, once, when Insert has put the Inspector aside for the page.
 */
export function PageRoomStatus() {
  const width = useWindowWidth();
  const shown = useStore(pageRoomShown);
  const offered = useStore(pageRoomOffered);
  const helps = useStore((s) => pageRoomHelps(s, width));
  const list = useStore((s) => roomListName(s.pageRoom?.leftTab ?? s.leftTab));
  // The list that shows once the view ends: the one it gave back, or another the author asked for (Insert).
  const leftTab = useStore((s) => s.leftTab);
  const beside = useStore((s) => s.dockOpen && s.rightTab === 'inspect');
  // The scale the page is drawn at now: Fit's, or a zoom the author chose meanwhile.
  const scale = useStore((s) => (s.zoom === 'fit' ? s.fitScale : Math.round(s.zoom * 100)));
  const listIcon = useStore((s) => LEFT_TABS.find((t) => t.id === s.pageRoom?.leftTab)?.icon);
  const insertTook = useStore((s) => s.insertTookDock);
  const roomSaid = useTransitionAnnouncement(shown ? list : null, (_prev, next) =>
    next
      ? `${next} is put away so the page has more room${beside ? ' beside the Inspector' : ''}.`
      : leftTab
        ? `${roomListName(leftTab)} shows beside the page again.`
        : ''
  );
  // Cleared quietly once the Inspector is back or the author's own, so the region never holds a stale account.
  const insertSaid = useTransitionAnnouncement(insertTook, (_prev, next) =>
    next ? 'The Inspector is put away while you choose a section, so the page has more room. It comes back when Insert closes.' : ''
  );

  /** Leaving the view from the keyboard can take this button away (a roomy window offers nothing): focus goes to the
   *  rail's button for the list that came back, never to the page's body. */
  const press = () => {
    runCanvasCommand('page-room');
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected) return;
      const tab = useStore.getState().leftTab;
      document.querySelector<HTMLElement>(tab ? `.rail [data-rail="${tab}"]` : '.rail [data-rail]')?.focus();
    });
  };

  // The live regions stay mounted whether or not the button shows, so what they say is heard: one each, so the view's
  // last words never stand in for Insert's.
  return (
    <>
      {(shown || (offered && helps)) && (
        <Tooltip
          side="top"
          shortcut="pageRoom"
          state={
            shown
              ? `Shows ${list} again.${scale !== null ? ` The page is at ${scale}% meanwhile.` : ''}`
              : `${scale !== null ? `The page is at ${scale}%. ` : ''}Hides ${list} and fits the page${beside ? ' beside the Inspector' : ''}.`
          }
        >
          <button className={`page-room${shown ? ' on' : ''}`} onClick={press}>
            {shown && listIcon ? (
              <span className="page-room-icon" aria-hidden="true">
                {listIcon}
              </span>
            ) : (
              <Scan aria-hidden="true" />
            )}
            {shown ? `Show ${list}` : 'Hide sidebar and fit page'}
          </button>
        </Tooltip>
      )}
      <span className="sr-only" role="status">
        {roomSaid}
      </span>
      <span className="sr-only" role="status">
        {insertSaid}
      </span>
    </>
  );
}
