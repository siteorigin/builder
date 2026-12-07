/**
 * Update the live site when publishing posts (#3069), in Site settings' Project group beside the design lock: turned on
 * before a project is handed to a client, or by a blogger who wants a post live in one click. It says that updating the
 * live site publishes every saved change, not just the post, and that it needs a connected host.
 */
import { useState } from 'react';
import { useStore } from '../store';
import { SwitchRow } from '../components/ui';
import { canSetPublishPostsLive, publishPostsLive, PUBLISH_POSTS_LIVE_HINT, setPublishPostsLive } from '../lib/publish-posts-live';

export function PublishPostsLiveSetting({ id }: { id?: string }) {
  const on = useStore((s) => publishPostsLive(s.snapshot));
  const shown = useStore((s) => canSetPublishPostsLive(s.snapshot));
  // A project open read-only, or held by the AI, can't be saved: the switch waits rather than failing.
  const held = useStore((s) => !!s.snapshot?.readOnly || !!s.snapshot?.aiBusy);
  const [busy, setBusy] = useState(false);
  if (!shown) return null;
  const change = async (next: boolean) => {
    setBusy(true);
    try {
      await setPublishPostsLive(next);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SwitchRow
      checked={on}
      onChange={(next) => void change(next)}
      label="Publish the site with each post"
      hint={PUBLISH_POSTS_LIVE_HINT}
      id={id}
      disabled={busy || held}
    />
  );
}
