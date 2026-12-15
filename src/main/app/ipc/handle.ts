/**
 * The editor's requests, each answered through one boundary (ipc-handle.ts).
 */
import { ipcMain } from 'electron';
import { trace, traced } from '../../trace';
import { createHandle } from '../../ipc-handle';
import { asRequest } from '../../project/asked-branch';
import { win } from '../state';
import { isEditorUrl } from '../launch';
import { controller } from '../services';
import { packs } from '../themes';

/**
 * Answer the editor's requests on a channel of the IPC contract (ipc-handle.ts). A request made while the theme packs
 * are still being verified waits for them and is authorized again; `anytime` is for the few that never reach a pack (the
 * failure screens' Quit, build details and links, Studio Help, and what Welcome shows: the recent projects, and the open project, of
 * which there is none until a request that waited has opened one), which answer at once, and also when verification
 * failed.
 */
export const handle = createHandle({
  ipcMain,
  authorize: (event) => {
    if (!win || event.sender !== win.webContents) throw new Error('Unauthorized sender');
    // Only the editor's main frame may use privileged IPC (never the preview iframe).
    if (event.senderFrame !== win.webContents.mainFrame || !isEditorUrl(event.senderFrame.url)) throw new Error('Unauthorized frame');
  },
  after: (authorize, run) => packs.after(authorize, run),
  trace,
  traced,
  // The requests made so often that tracing each would crowd out the steps around them.
  quiet: new Set(['live:presence', 'remote:presence', 'live:cursor', 'remote:cursor', 'menu:popup', 'help:search', 'help:cancelSearch']),
  // The conversation open as a request is made: what it saves is that conversation's, however long it takes (#5168).
  admit: () => {
    const session = controller.session;
    if (!session) return (run) => run();
    const branch = session.branchNow();
    // Until another conversation's design is put on the site (#5170): a save after that lands on that design.
    const checkouts = session.checkouts;
    return (run) => asRequest(session, branch, run, checkouts);
  }
});
