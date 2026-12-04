# Sign-in Worker

The Cloudflare Worker that completes OAuth sign-in for providers whose token exchange needs a client secret: Netlify,
and Shopify stores. A desktop app can't keep a secret, so this Worker holds it and hands the app its token over
TLS. It is separate from the live session relay (`relay/`): its own Worker, domain, secrets and deploy.

It never stores a provider token. Each sign-in attempt lives in its own Durable Object for at most five minutes and is
deleted on first use, and the only thing kept is a count of outcomes per day.

The app side's contract (paths, limits, request and response shapes) is in `src/shared/signin/protocol.ts`.

## The flow

1. **Start.** The app opens a loopback listener and posts `{ provider, port, codeChallenge, codeChallengeMethod: "S256" }`
   to `POST /v1/start`, and for Shopify the store's own host, `shop` (`<handle>.myshopify.com`, any case; anything
   else, such as a port, path, credentials, an IP address or another domain, is `400 invalid_request`). It must be
   the store's original myshopify.com host, the one Shopify names in its callback, even for a store that has since
   taken another myshopify.com name. The Worker
   records an attempt under a random `state` (32 bytes, base64url) in its own `SignInAttempt` object, with the store
   in lower case, expiring five minutes later, and answers `{ state, authorizeUrl, expiresAt }`.
2. **Authorize.** The app opens `authorizeUrl` in the user's browser. The provider sends the browser back to the
   Worker's callback for that provider, `GET /callback/<provider>` (one path per provider, against mix-up attacks).
   The first callback for a live attempt of that provider pins the code it carries and redirects the browser to
   `http://127.0.0.1:<port>/oauth/<provider>/callback?code=…&state=…`, built only from the attempt's port and the
   provider's fixed path. The attempt stays live for the exchange. Before pinning, the Worker checks the attempt is
   still waiting for this provider's callback, then claims the code, Worker-wide, for that first callback (a
   `CodeClaim` object named by the provider and the code's SHA-256, kept 30 minutes), so a code taken from the browser
   or the app's listener can't be pinned to an attempt someone else started, a callback with a wrong state never burns
   a good code, and one provider's callback can't claim another's. A replayed callback, a code already claimed, an
   unknown or expired `state`, or a callback carrying both a code and an error gets a small page saying sign-in didn't
   finish; it changes nothing but the claim. A callback for an attempt of another provider is refused the same way
   and leaves the attempt as it was. A provider's denial reaches the app as `?error=access_denied&state=…` (or
   `server_error`) and ends the attempt.

   A Shopify callback must also be Shopify's: its `hmac` is checked before it reaches the attempt (HMAC-SHA256 with
   the client secret over every other parameter but `signature`, sorted and form-encoded as Shopify's own library
   does, compared in constant time), its `timestamp` must be within 90 seconds, no signed parameter may appear twice,
   and its `shop` must be the attempt's store. A callback that fails any of these, a denial included, gets the same
   small page and changes nothing: no code is claimed or pinned.
3. **Exchange.** The app posts `{ provider, state, code, codeVerifier }` to `POST /v1/exchange`. The Worker checks
   that the callback came, that the code is the one it pinned and that the verifier's S256 digest is the challenge.
   If any check fails it answers `400` and the attempt stays, so knowing a `state` alone can't cancel someone's
   sign-in. If they all pass, it deletes the attempt, exchanges the code with the client secret, and answers
   `{ provider, accessToken, tokenType }`, with `scope` (what the provider granted) and `expiresIn` (the token's
   lifetime in seconds) when the provider says. A refused exchange answers `502 { "error": "exchange_failed" }` and
   needs a new attempt.

Refusals are JSON, `{ "error": "<code>" }`, with the codes in `SignInError` (`protocol.ts`). Plain HTTP is refused
(`403 insecure_transport`) except on `localhost`, names under it and `127.0.0.1`, so codes, verifiers and tokens only
cross TLS. Anything that fails inside the Worker (storage, the limiter) answers `500 { "error": "unavailable" }` with
the same headers as every other answer.

The app's PKCE challenge also goes to Netlify's authorize URL, and its verifier to the token request, so Netlify binds
the code to it as well where it honours PKCE. Shopify takes no PKCE, so nothing of it goes to a store. The Worker's own
check doesn't depend on either.

### Shopify

A Shopify sign-in is for one store. The authorize page and the token endpoint are on the store's own host,
`https://<shop>/admin/oauth/authorize` and `https://<shop>/admin/oauth/access_token`, built only from the store the
attempt recorded, which is checked against the same strict pattern again before every use. The authorize URL asks for
the fixed scopes in `SHOPIFY_SCOPES` (`protocol.ts`): the Storefront API's catalogue and carts, so that the app can
create a Storefront access token with them. The token request sends `expiring=1`, which Shopify requires of public
apps made since April 2026: the token lasts about an hour (`expiresIn`), long enough to create the Storefront token.
Shopify's refresh token is never passed on, since only the client secret could use it. The answer's `tokenType` is
`Shopify`: its Admin API takes the token in the `X-Shopify-Access-Token` header, not as a bearer token.

## Privacy and abuse limits

- **Nothing is logged.** The Worker has no `console` calls, and observability is off in every environment
  (`wrangler.toml`), because a request log would hold callback addresses, and those hold codes and states. Cloudflare
  still streams requests to anyone who attaches `wrangler tail` to the deployed Worker: don't, except to debug, and
  never share its output. `npm run signin:dev` turns off Wrangler's local request traces and debug log files too.
- **Outcome counts only.** Each start, callback and exchange adds one to a fixed label for the day, such as
  `exchange:ok` or `callback:replayed`, in the `OutcomeCounts` object, after the answer has gone out (best effort: a
  count that fails to write is lost). No address, code, state, token or provider answer is kept. Counts older than
  400 days are dropped the next time one is added.
- **Every response** is `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and `X-Content-Type-Options:
  nosniff`, with a Content Security Policy that loads nothing. The callback's page has inline styles and loads no
  script, font, image or stylesheet.
- **App endpoints refuse browsers.** `POST /v1/start` and `/v1/exchange` refuse any request with an `Origin` or
  `Sec-Fetch-Site` header (`403`), anything but `application/json` (`415`), and bodies over 4 KiB (`413`).
- **Rate limits.** Starts and exchanges are each limited to about 10 a minute per client IP address
  (`START_LIMITER`, `EXCHANGE_LIMITER`), and callbacks to about 20 (`CALLBACK_LIMITER`, which bounds the code claims
  one address can make), counted per Cloudflare location: an abuse guardrail, not a quota.
- **Fixed endpoints.** The provider's authorize and token URLs are in code (`src/providers.ts`), never
  configuration, and the token request follows no redirect, so the client secret goes only to the provider. A
  Shopify store's host comes from the attempt and must be a `<handle>.myshopify.com` name. A store's host is kept only
  as long as its attempt, and never counted or logged.

## Secrets and settings

| Name | Kind | What it is |
| --- | --- | --- |
| `NETLIFY_CLIENT_ID` | secret | The Netlify OAuth application's client ID. |
| `NETLIFY_CLIENT_SECRET` | secret | Its secret. Without both, a Netlify start answers `503`. |
| `SHOPIFY_CLIENT_ID` | secret | The Shopify app's client ID. |
| `SHOPIFY_CLIENT_SECRET` | secret | Its secret, which also signs Shopify's callbacks. Without both, a Shopify start answers `503`. |
| `STATS_TOKEN` | secret, optional | At least 32 characters. Reads the outcome counts; unset, `/v1/outcomes` doesn't exist (`404`, as for a wrong token). |
| `SIGNIN_ORIGIN` | var, production | The Worker's public origin, such as `https://signin.example.com`. Callback URIs are built on it, and no other host is served. Unset (locally), the request's own origin is used. |
| `ATTEMPT_TTL_MS` | var, tests | How long an attempt lasts, at most (and by default) five minutes. |

The repository holds no secrets: `signin/.dev.vars.example` documents the local ones.

## Running it locally

```sh
cp signin/.dev.vars.example signin/.dev.vars   # then fill in a local Netlify application's ID and secret
npm run signin:dev                             # listens on http://127.0.0.1:8788
```

Register a separate Netlify OAuth application for local runs, with the redirect URI
`http://127.0.0.1:8788/callback/netlify`, and for Shopify a separate app whose allowed redirection URL is
`http://127.0.0.1:8788/callback/shopify`.

Point the app at it with `SITEORIGIN_SIGNIN_URL=http://127.0.0.1:8788 npm run dev`. The app takes an `https` origin, or
plain `http` only on `localhost` or `127.0.0.1`; an address it can't use turns browser sign-in off rather than falling
back to another Worker (`src/main/hosting/netlify-oauth.ts`). Browser sign-in to Netlify also stays switched off in code
(`NETLIFY_OAUTH.enabled`) until it has been checked live.

## Tests

`tests/unit/signin-worker.test.ts` runs the Worker in Cloudflare's local simulator (workerd, through wrangler) as
part of `npm test`, offline, against a fake Netlify and a fake Shopify store answering the Worker's outbound requests.
The fake store signs its callbacks with its own encoder, written out apart from the Worker's. `signin/tsconfig.json`
type-checks the Worker with the Workers types, as part of `npm run typecheck`.

## Deploying

You need a checkout of this repository with dependencies installed (`npm ci`), a Cloudflare account, and a Netlify
account to own the OAuth application.

SiteOrigin's own Worker answers at `https://oauth.siteorigin.com` (#2627), and `signin/wrangler.toml` is set up for it.
The steps below use `signin.example.com` for the host of a Worker of your own.

1. **Choose its address.** A subdomain is fine, for example `signin.example.com` on a zone already on Cloudflare. In
   `signin/wrangler.toml`, under `[env.production]`, uncomment `routes` with your host (a Custom Domain, so Cloudflare
   makes its DNS record and certificate), set `workers_dev = false`, and uncomment `SIGNIN_ORIGIN` with the same origin.
   Make that change through a pull request, and deploy from an up-to-date `develop`: the script deploys the checkout
   it runs in. (Until then the
   Worker answers on its `workers.dev` address, and that is its origin.)
2. **Register the Netlify OAuth application** at <https://app.netlify.com/user/applications> (OAuth applications, New
   OAuth app), with the redirect URI `https://signin.example.com/callback/netlify`, exactly. Netlify refuses an
   exchange whose redirect URI doesn't match. For Shopify, create a public app in the Shopify Dev Dashboard with the
   allowed redirection URL `https://signin.example.com/callback/shopify`, exactly, and the scopes in `SHOPIFY_SCOPES`.
3. **Deploy the Worker:**

   ```sh
   npx wrangler login
   npm run signin:deploy        # wrangler deploy --config signin/wrangler.toml --env production
   ```

   This creates the Worker `siteorigin-builder-signin`, its three rate limiters and its three SQLite-backed Durable
   Object classes, `SignInAttempt`, `CodeClaim` and `OutcomeCounts` (the `v1` migration). There is nothing else to
   create. If your account already uses the rate limiter `namespace_id`s `7620`, `7621` or `7622`, choose others: limiters
   with the same ID share their counts.
4. **Set its secrets**, each read from the prompt so it never lands in a file or your shell history:

   ```sh
   npx wrangler secret put NETLIFY_CLIENT_ID --config signin/wrangler.toml --env production
   npx wrangler secret put NETLIFY_CLIENT_SECRET --config signin/wrangler.toml --env production
   npx wrangler secret put SHOPIFY_CLIENT_ID --config signin/wrangler.toml --env production
   npx wrangler secret put SHOPIFY_CLIENT_SECRET --config signin/wrangler.toml --env production
   npx wrangler secret put STATS_TOKEN --config signin/wrangler.toml --env production
   ```

   For `STATS_TOKEN`, generate a value first (`openssl rand -base64 32`), keep it in your password manager, and paste
   it at the prompt: Cloudflare never shows a secret again, and reading the counts needs it. Pass `--env production`
   every time: without it the secret goes to a different Worker.
5. **Check it.** `curl -i -X POST https://signin.example.com/v1/start -H 'content-type: application/json' -d
   '{"provider":"netlify","port":50000,"codeChallenge":"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM","codeChallengeMethod":"S256"}'`
   answers `200` with an `authorizeUrl`; opening that URL shows Netlify's authorize page for your application.
   Then sign in once for real from the app. The offline tests use a fake Netlify, so only a real sign-in shows that
   Netlify accepts the Worker's token request, including the PKCE parameters it passes on.

   The app has no Shopify sign-in yet, so check Shopify by hand against a development store, after releasing an app
   version with the redirection URL and scopes. Start with the same challenge and
   `"provider":"shopify","shop":"<handle>.myshopify.com"`, open the `authorizeUrl` and approve. The browser then
   lands on `http://127.0.0.1:50000/oauth/shopify/callback?code=…&state=…`, which nothing answers; copy the code and
   state from its address and exchange them within five minutes:
   `curl -i -X POST https://signin.example.com/v1/exchange -H 'content-type: application/json' -d
   '{"provider":"shopify","state":"…","code":"…","codeVerifier":"dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"}'` (the
   verifier for that challenge, from RFC 7636). A `302` to the loopback address shows Shopify's signature checked
   out, and a `200` with a token that Shopify accepted the token request. The fake store in the offline tests can't
   show either.

To read the counts: `curl -H "Authorization: Bearer $STATS_TOKEN" https://signin.example.com/v1/outcomes`.

Rotating the client secret: create a new one in the Netlify application, run
`npx wrangler secret put NETLIFY_CLIENT_SECRET --config signin/wrangler.toml --env production` again, then revoke the
old one in Netlify. An exchange that fails in between answers `502` and the user signs in again. Whether tokens
already handed out survive revoking the old secret is Netlify's to decide. Shopify's secret signs its callbacks too,
so while it is being rotated a Shopify callback signed with the other secret is refused and the user signs in again.
