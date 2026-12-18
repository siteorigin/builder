/**
 * The editor: its screen, the canvas, the panels and what they bring (the code editor, the engine, the generator).
 * Loaded on demand (lib/editor-module.ts), so a launch to Welcome never evaluates it.
 */
export { Editor, handleShortcut, stepOutOfArtboard } from './Editor';
export { frameTextFocus, inlineEdit, stepVisitor } from './panels/Canvas';
export { RenameOffer } from './components/RenameOffer';
export { DetailOffers } from './components/DetailOffers';
export { forgetCopy } from './lib/clipboard';
export { runPreviewControl } from './lib/preview-control';
export { runCanvasCommand } from './lib/canvas-commands';
export { slashOnPage } from './lib/live-cursor';
// Whether a theme can make a starting point, which New project asks once the engine has loaded.
export { starterProblem } from '@catalogue/starters';

// What the engine reads a component's script with.
import './lib/script-parser';
import { applyOperations } from '@pipeline/apply';
import { provideEditing } from './store';
import { perfMark } from './lib/perf';

// The engine's editing, for what the store reads back of a save once a project is open: never part of Welcome's launch.
provideEditing(applyOperations);

// Every module the editor's code imports has been evaluated: what an open waits for of it (scripts/perf: open).
perfMark('editor.evaluated');
