/**
 * Whether a host turned a visitor away with its own sign-in, before anything of the site's (#2815, #2990): the check after
 * a publish and the warning beside Publish read a visitor's answer the same way.
 */

/** Whether `location`, as a reply to `asked`, is Netlify's or Vercel's own sign-in. */
export function hostSignInAddress(location: string | null, asked: string): boolean {
  if (!location) return false;
  try {
    const url = new URL(location, asked);
    if (url.protocol !== 'https:') return false;
    if (url.hostname === 'app.netlify.com') return /^\/(edge-access|login|authorize)(\/|$)/.test(url.pathname);
    return url.hostname === 'vercel.com' && /^\/(sso-api|sso|login)(\/|$)/.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * Whether `res` asks a visitor to sign in to the host before anything of the site's: HTTP 401, or a redirect to
 * Netlify's or Vercel's own sign-in. A Netlify site private to its team answers so.
 */
export function signInAsked(res: Response, asked: string): boolean {
  if (res.status === 401) return true;
  return res.status >= 300 && res.status < 400 && hostSignInAddress(res.headers.get('location'), asked);
}
