/**
 * A host's build tools (#3820): the packages a site with a server needs to be built for Vercel, Netlify or Cloudflare
 * (the starter's vite.config.js imports that host's SvelteKit adapter only for its build), added to a project that
 * lacks them before its first build for that host. Each comes at the version the app's own starter pins, as a
 * development dependency, exactly as a new project would have it. Static websites and the Node.js server need none.
 */
import { HOSTING_PROVIDER_LABELS, type HostingProviderId } from '@shared/hosting';
import { NETWORK_CODES } from './availability';
import { declaredVersion } from './packages';

/** The packages each host's build of a site with a server needs: Cloudflare's adapter has Wrangler as its peer. */
const HOST_TOOLS: Partial<Record<HostingProviderId, readonly string[]>> = {
  vercel: ['@sveltejs/adapter-vercel'],
  netlify: ['@sveltejs/adapter-netlify'],
  cloudflare: ['@sveltejs/adapter-cloudflare', 'wrangler']
};

/** The packages `provider`'s build of a site with a server needs, or none when it builds with what every project has. */
export const hostToolsOf = (provider: HostingProviderId): readonly string[] => HOST_TOOLS[provider] ?? [];

/** Which of `provider`'s build tools `packageJson` declares in none of its sections, in their order. */
export function missingHostTools(packageJson: string | null, provider: HostingProviderId): string[] {
  return hostToolsOf(provider).filter((name) => declaredVersion(packageJson, name) === null);
}

/**
 * What npm is asked to install for `names`: each at the exact version `starterPackageJson` (the app's starter) declares.
 * Throws when the starter declares one at no exact version, which only a broken app package could do.
 */
export function hostToolSpecs(names: readonly string[], starterPackageJson: string): string[] {
  return names.map((name) => {
    const version = declaredVersion(starterPackageJson, name);
    if (!version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(version)) throw new Error(`The app’s starter has no version of ${name} to add.`);
    return `${name}@${version}`;
  });
}

/**
 * Why npm's package files for adding `names` can't be written: one of them is not declared after all (the project's own
 * npm settings can tell npm to change nothing), or a package the project had changed or went. Null when they are sound.
 */
export function hostToolsResolvedProblem(before: string, after: string, names: readonly string[]): string | null {
  if (names.some((name) => declaredVersion(after, name) === null)) return 'npm didn’t add them to the project’s package files. Check the project’s npm settings (.npmrc).';
  let had: Record<string, unknown>;
  try {
    had = JSON.parse(before) as Record<string, unknown>;
  } catch {
    return 'The project’s package.json can’t be read.';
  }
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
    for (const name of Object.keys((had[section] as Record<string, unknown> | undefined) ?? {}))
      if (declaredVersion(after, name) !== declaredVersion(before, name)) return `npm would also change “${name}”, so nothing was changed. Check the project’s npm settings (.npmrc).`;
  return null;
}

/** What the author is told when `provider`'s build tools could not be added or set up (`e`, from npm). */
export function hostToolsFailure(provider: HostingProviderId, e: unknown): string {
  const host = HOSTING_PROVIDER_LABELS[provider];
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && NETWORK_CODES.includes(code)) return `The build tools for ${host} couldn’t be downloaded (${code}). Check the internet connection, then publish again.`;
  const detail = ((e as Error | null)?.message ?? String(e)).replace(/^Installing dependencies failed \(exit [^)]*\)\.\s*/, '').trim();
  return `The build tools for ${host} couldn’t be added to the project${detail ? `: ${/[.!?]$/.test(detail) ? detail : `${detail}.`}` : '.'} Publish again to retry.`;
}
