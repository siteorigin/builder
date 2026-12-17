import { createLucideIcon } from 'lucide-react';

/**
 * Comment pins' glyph (#6809): a comment with the AI's star breaking its top corner, so it reads as a comment for the AI
 * rather than one for a person. The star is solid, and the bubble's outline stops two units short of it, so both hold
 * their shape at the toolbar's 16px.
 */
export const CommentSparkle = createLucideIcon('comment-sparkle', [
  [
    'path',
    {
      d: 'M11.5 3H4a2 2 0 0 0-2 2v16.286a.71.71 0 0 0 1.212.502l2.202-2.202A2 2 0 0 1 6.828 19H20a2 2 0 0 0 2-2v-3',
      key: 'bubble'
    }
  ],
  [
    'path',
    {
      d: 'M18.5.5c.66 3.24 1.76 4.34 5 5-3.24.66-4.34 1.76-5 5-.66-3.24-1.76-4.34-5-5 3.24-.66 4.34-1.76 5-5z',
      fill: 'currentColor',
      strokeWidth: '1',
      key: 'star'
    }
  ]
]);
