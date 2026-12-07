/**
 * macOS hands a `siteorigin://` link (#4578) to the app with `open-url`, and for a link that starts the app it does
 * so as the app finishes launching: possibly before the app's own code (index.ts, imported by boot.ts once its module
 * graph has loaded) is there to hear it. This module is imported by boot.ts first, so the event is listened for from
 * the start, and keeps what arrives early until index.ts takes the links over. Only macOS sends the event.
 */
import { app } from 'electron';

/** The most links kept before they are taken over: one is asked about at a time, and the rest would be dropped. */
const KEEP = 4;

let take: ((url: string) => void) | null = null;
const early: string[] = [];

app.on('open-url', (event, url) => {
  // The app answers the link itself: macOS does not try another app for it.
  event.preventDefault();
  if (take) take(url);
  else if (early.length < KEEP) early.push(url);
});

/** Hand every link macOS sends to `handler`: those kept so far at once, in order, then each as it arrives. */
export function takeOverLinks(handler: (url: string) => void) {
  take = handler;
  for (const url of early.splice(0)) handler(url);
}
