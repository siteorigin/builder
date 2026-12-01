/**
 * Said on the window when the project's publishing target changes (#2492), so what names it elsewhere (the Redirects
 * manager's Published on, #2642) reads it again while it stays open.
 */
export const HOSTING_TARGET_EVENT = "so-hosting-target";

export const announceHostingTarget = (): void =>
  void window.dispatchEvent(new Event(HOSTING_TARGET_EVENT));
