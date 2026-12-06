/** What the canvas knows of text being typed in the preview, for the shortcuts and the bridge to read. */
import type { BridgeDesc } from '../../lib/model';

/** True while an inline text edit is open in the preview; shortcuts must not act on the selection then. */
export const inlineEdit = { active: false };
/** A text field inside the preview has focus, as the page reports it. It only keeps Undo, Delete and paste in that field; it never starts a project change. */
export const frameTextFocus = { active: false };

/** What an inline edit's element is named by, as its commit must name it again: a code placement's marked text by its marker too. */
export const editDescKey = (d: BridgeDesc) => JSON.stringify(d.bind === undefined ? [d.ctx, d.node, d.items] : [d.ctx, d.node, d.items, d.bind]);
