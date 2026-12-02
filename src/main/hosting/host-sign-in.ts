/**
 * Whether a host turned a visitor away with its own sign-in, before anything of the site's (#2815, #2990): the check after
 * a publish and the warning beside Publish read a visitor's answer the same way.
 */

/** `location`, as a reply to `asked`, when it is an HTTPS address; else null. */
function httpsUrl(location: string | null, asked: string): URL | null {
  if (!location) return null;
  try {
    const url = new URL(location, asked);
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Whether `location`, as a reply to `asked`, is Netlify's own sign-in. */
export function netlifySignInAddress(location: string | null, asked: string): boolean {
  const url = httpsUrl(location, asked);
  return url?.hostname === 'app.netlify.com' && /^\/(edge-access|login|authorize)(\/|$)/.test(url.pathname);
}

/** Whether `location`, as a reply to `asked`, is Netlify's or Vercel's own sign-in. */
export function hostSignInAddress(location: string | null, asked: string): boolean {
  if (netlifySignInAddress(location, asked)) return true;
  const url = httpsUrl(location, asked);
  return url?.hostname === 'vercel.com' && /^\/(sso-api|sso|login)(\/|$)/.test(url.pathname);
}

/**
 * Whether `res` asks a visitor to sign in to the host before anything of the site's: HTTP 401, or a redirect to
 * Netlify's or Vercel's own sign-in. A Netlify site private to its team answers so.
 */
export function signInAsked(res: Response, asked: string): boolean {
  if (res.status === 401) return true;
  return res.status >= 300 && res.status < 400 && hostSignInAddress(res.headers.get('location'), asked);
}
