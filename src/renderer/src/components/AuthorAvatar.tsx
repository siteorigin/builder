import './AuthorAvatar.css';
import { useState } from 'react';
import { Quote, TriangleAlert, UserRound, UserRoundPlus } from 'lucide-react';
import type { AuthorProfile, ProjectState } from '@shared/types';
import { useStore } from '../store';
import { initialsOf } from '../lib/initials';
import { AssetImage } from './AssetImage';

/** How large a person's mark is drawn: in a byline or the co-author list, a directory row, or their profile. */
export type AvatarSize = 'sm' | 'md' | 'lg';

/**
 * One of the site's authors as the editor marks them (#6847): their portrait, cut round, or their initials on a
 * neutral face while they have none (or it can't be drawn), the same in the Authors directory, their profile, a post's
 * byline and the co-author list, so the same person is recognised wherever they are named. No hue: a colour means
 * something in the editor, and the live session's guest colours are its guests'. Decorative, since their name is
 * always written beside it.
 */
export function AuthorAvatar({
  state,
  author,
  name,
  size
}: {
  state: Pick<ProjectState, 'assets'>;
  /** The profile whose portrait is shown; none (a name typed for a new author) shows the initials of `name`. */
  author?: Pick<AuthorProfile, 'avatar'> | null;
  name: string;
  size: AvatarSize;
}) {
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  const id = author?.avatar;
  const named = id && Object.hasOwn(state.assets?.assets ?? {}, id) ? state.assets.assets[id] : null;
  const asset = named?.kind === 'image' && typeof named.file === 'string' && named.file ? named : null;
  // A portrait whose file can't be drawn gives way to the initials, never a broken image.
  const [failed, setFailed] = useState<string | null>(null);
  const picture = asset && devUrl && failed !== asset.file ? asset : null;
  const initials = initialsOf(name);
  return (
    <span className={`author-avatar ${size}${picture ? ' pictured' : ''}`} aria-hidden="true">
      {picture ? (
        <AssetImage asset={picture} devUrl={devUrl!} cover alt="" onError={() => setFailed(picture.file)} />
      ) : initials ? (
        <span className="author-avatar-initials">{initials}</span>
      ) : (
        // No name yet (a new author's form, empty): the outline of a person rather than an empty circle.
        <UserRound className="author-avatar-blank" />
      )}
    </span>
  );
}

/**
 * The mark in a person's place for a credit that is not one of the directory's authors: a name written out for one
 * post (a dashed ring around quotation marks, the name as it was written; never a face, initials or a glyph that reads as
 * a letter, since no profile stands behind it), an author the directory no longer has, or (in the co-author list) a new
 * author to add.
 */
export function CreditMark({ kind, size = 'sm' }: { kind: 'written' | 'missing' | 'new'; size?: AvatarSize }) {
  const Glyph = kind === 'written' ? Quote : kind === 'missing' ? TriangleAlert : UserRoundPlus;
  return (
    <span className={`author-avatar ${size} credit-mark ${kind}`} aria-hidden="true">
      <Glyph />
    </span>
  );
}
