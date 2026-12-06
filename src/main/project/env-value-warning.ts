/**
 * Whether a value in the project's .env looks like one meant for development rather than the live site (#3203): a
 * payment provider's test key, a sandbox account's, or an address on this computer. Asked in the main process just
 * before a .env value is sent to the site's host, so the author confirms sending it. Only the kind of value comes
 * back, never any part of it.
 */
import type { HostingEnvValueWarning } from '@shared/hosting';
import { isLocalHostname, localAddressIn } from '@shared/local-address';

/**
 * A test-mode key, the value starting with one (after `Bearer `, as an Authorization header holds it): Stripe's and
 * those that copied it (Clerk, Paystack), Razorpay's, Flutterwave's. Only at the start, so an address that merely
 * mentions one (`https://example.org/docs/sk_test_…`) isn't taken for it.
 */
const TEST_KEY = /^(?:Authorization:[ \t]*)?(?:Bearer[ \t]+)?(?:(?:sk|pk|rk|whsec|rzp)_test_|FLW(?:SEC|PUB)K_TEST-)[A-Za-z0-9]/i;
/** A sandbox account's value that says so first (`sandbox`, `sandbox-sq0…`, `mode=sandbox`). */
const SANDBOX_VALUE = /^(?:mode=)?sandbox(?:$|[-_.][A-Za-z0-9])/i;
/** `sandbox` as one part of a hostname (`api-m.sandbox.paypal.com`, `sandbox.plaid.com`), not inside a word. */
const SANDBOX_HOST = /(?:^|[._-])sandbox(?=$|[._-])/i;

/**
 * A connection string's host given by keyword (`host=localhost port=5432`, `Server=127.0.0.1;Database=shop`, `Data
 * Source=localhost`): a loopback one.
 */
const KEYWORD_LOCAL_HOST =
  /(?:^|[\s;])(?:host|hostaddr|server|data source)[ \t]*=[ \t]*['"]?(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\])['"]?(?=$|[\s;,:])/i;

/**
 * The hostname a value names as a whole: an address with its scheme (a JDBC one too), one starting `//`, or a bare host
 * with or without a port and path (`localhost/api`, `127.0.0.1`, `[::1]`, `::1`). A bare host is `localhost` or has a
 * dot: a run of digits or hex alone is never taken for one, though a URL would read `0000…177…01` as an IPv4 number.
 */
function hostnameOf(value: string): string | null {
  const v = value.replace(/^jdbc:/i, '');
  const at = /^[a-z][a-z0-9+.-]*:\/\//i.test(v)
    ? v
    : v.startsWith('//')
      ? `http:${v}`
      : /^[0-9a-f]*:[0-9a-f:]*$/i.test(v)
        ? `http://[${v}]`
        : /^(?:\[[0-9a-f:.]+\]|(?:[a-z0-9_-]+\.)*localhost\.?|\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9_-]+(?:\.[a-z0-9_-]+)+\.?)(?::\d{1,5})?(?:[/?#]\S*)?$/i.test(
              v
            )
          ? `http://${v}`
          : null;
  if (!at) return null;
  try {
    return new URL(at).hostname || null;
  } catch {
    return null;
  }
}

/** The kind of development value `value` looks like, or null when it looks like any other. */
export function envValueWarning(value: string): HostingEnvValueWarning | null {
  const v = value.trim();
  if (TEST_KEY.test(v)) return 'test-key';
  const host = hostnameOf(v);
  if (SANDBOX_VALUE.test(v) || (host !== null && SANDBOX_HOST.test(host))) return 'sandbox';
  if (localAddressIn(v) !== null || (host !== null && isLocalHostname(host)) || KEYWORD_LOCAL_HOST.test(v)) return 'local';
  return null;
}
