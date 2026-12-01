# Sign-in Worker

The Cloudflare Worker that completes OAuth sign-in for hosting providers whose token exchange needs a client secret,
starting with Netlify. A desktop app can't keep a secret, so this Worker holds it and hands the app its token over
TLS. It is separate from the live session relay (`relay/`): its own Worker, domain, secrets and deploy.

It never stores a provider token. Each sign-in attempt lives in its own Durable Object for at most five minutes and is
deleted on first use, and the only thing kept is a count of outcomes per day.

The app side's contract (paths, limits, request and response shapes) is in `src/shared/signin/protocol.ts`.

## The flow

1. **Start.** The app opens a loopback listener and posts `{ provider, port, codeChallenge, codeChallengeMethod: "S256" }`
   to `POST /v1/start`. The Worker records an attempt under a random `state` (32 bytes, base64url) in its own
   `SignInAttempt` object, expiring five minutes later, and answers `{ state, authorizeUrl, expiresAt }`.
2. **Authorize.** The app opens `authorizeUrl` in the user's browser. The provider sends the browser back to the
   Worker's callback for that provider, `GET /callback/<provider>` (one path per provider, against mix-up attacks).
   The first callback for a live attempt of that provider pins the code it carries and redirects the browser to
   `http://127.0.0.1:<port>/oauth/<provider>/callback?code=…&state=…`, built only from the attempt's port and the
   provider's fixed path. A replayed callback, an unknown or expired `state`, or one for another provider gets a
   small page saying sign-in didn't finish, and changes nothing. A provider's denial reaches the app as
   `?error=access_denied&state=…` (or `server_error`) and ends the attempt.
3. **Exchange.** The app posts `{ provider, state, code, codeVerifier }` to `POST /v1/exchange`. The Worker checks
   that the callback came, that the code is the one it pinned and that the verifier's S256 digest is the challenge.
   If any check fails it answers `400` and the attempt stays, so knowing a `state` alone can't cancel someone's
   sign-in. If they all pass, it deletes the attempt, exchanges the code with the client secret, and answers
   `{ provider, accessToken, tokenType }`. A refused exchange answers `502 { "error": "exchange_failed" }` and needs a
   new attempt.

Refusals are JSON, `{ "error": "<code>" }`, with the codes in `SignInError` (`protocol.ts`).

The app's PKCE challenge also goes to the provider's authorize URL, and its verifier to the token request, so a
provider that honours PKCE binds the code to it as well. The Worker's own check doesn't depend on that.

## Privacy and abuse limits

- **Nothing is logged.** The Worker has no `console` calls, and observability is off in every environment
  (`wrangler.toml`), because a request log would hold callback addresses, and those hold codes and states.
- **Outcome counts only.** Each request that reaches a route adds one to a fixed label for the day, such as
  `exchange:ok` or `callback:replayed`, in the `OutcomeCounts` object. No address, code, state, token or provider
  answer is kept. Counts older than 400 days are dropped.
- **Every response** is `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and `X-Content-Type-Options:
  nosniff`, with a Content Security Policy that loads nothing. The callback's page has inline styles and loads no
  script, font, image or stylesheet.
- **App endpoints refuse browsers.** `POST /v1/start` and `/v1/exchange` refuse any request with an `Origin` or
  `Sec-Fetch-Site` header (`403`), anything but `application/json` (`415`), and bodies over 4 KiB (`413`).
- **Rate limits.** Starts and exchanges are each limited to 10 a minute per client IP address (`START_LIMITER`,
  `EXCHANGE_LIMITER`), counted per Cloudflare location: an abuse guardrail, not a quota.
- **Fixed endpoints.** The provider's authorize and token URLs are in code (`src/providers.ts`), never
  configuration, and the token request follows no redirect, so the client secret goes only to the provider.

## Secrets and settings

| Name | Kind | What it is |
| --- | --- | --- |
| `NETLIFY_CLIENT_ID` | secret | The Netlify OAuth application's client ID. |
| `NETLIFY_CLIENT_SECRET` | secret | Its secret. Without both, a Netlify start answers `503`. |
| `STATS_TOKEN` | secret, optional | At least 32 characters. Reads the outcome counts; unset, `/v1/outcomes` doesn't exist. |
| `SIGNIN_ORIGIN` | var, production | The Worker's public origin, such as `https://signin.example.com`. Callback URIs are built on it, and no other host is served. Unset (locally), the request's own origin is used. |
| `ATTEMPT_TTL_MS` | var, tests | How long an attempt lasts, at most (and by default) five minutes. |

The repository holds no secrets: `signin/.dev.vars.example` documents the local ones.

## Running it locally

```sh
cp signin/.dev.vars.example signin/.dev.vars   # then fill in a local Netlify application's ID and secret
npm run signin:dev                             # listens on http://127.0.0.1:8788
```

Register a separate Netlify OAuth application for local runs, with the redirect URI
`http://127.0.0.1:8788/callback/netlify`.

## Tests

`tests/unit/signin-worker.test.ts` runs the Worker in Cloudflare's local simulator (workerd, through wrangler) as
part of `npm test`, offline, against a fake Netlify answering the Worker's outbound requests. `signin/tsconfig.json`
type-checks the Worker with the Workers types, as part of `npm run typecheck`.

## Deploying

You need a checkout of this repository with dependencies installed (`npm ci`), a Cloudflare account, and a Netlify
account to own the OAuth application.

1. **Choose its address.** A subdomain is fine, for example `signin.example.com` on a zone already on Cloudflare. In
   `signin/wrangler.toml`, under `[env.production]`, uncomment `routes` with your host (a Custom Domain, so Cloudflare
   makes its DNS record and certificate), set `workers_dev = false`, and uncomment `SIGNIN_ORIGIN` with the same origin.
   Make that change through a pull request: whatever is on `develop` is what the next deploy ships. (Until then the
   Worker answers on its `workers.dev` address, and that is its origin.)
2. **Register the Netlify OAuth application** at <https://app.netlify.com/user/applications> (OAuth applications, New
   OAuth app), with the redirect URI `https://signin.example.com/callback/netlify`, exactly. Netlify refuses an
   exchange whose redirect URI doesn't match.
3. **Deploy the Worker:**

   ```sh
   npx wrangler login
   npm run signin:deploy        # wrangler deploy --config signin/wrangler.toml --env production
   ```

   This creates the Worker `siteorigin-builder-signin`, its two rate limiters and its two SQLite-backed Durable Object
   classes, `SignInAttempt` and `OutcomeCounts` (the `v1` migration). There is nothing else to create.
4. **Set its secrets**, each read from the prompt so it never lands in a file or your shell history:

   ```sh
   npx wrangler secret put NETLIFY_CLIENT_ID --config signin/wrangler.toml --env production
   npx wrangler secret put NETLIFY_CLIENT_SECRET --config signin/wrangler.toml --env production
   openssl rand -base64 32 | npx wrangler secret put STATS_TOKEN --config signin/wrangler.toml --env production
   ```

   Pass `--env production` every time: without it the secret goes to a different Worker.
5. **Check it.** `curl -i -X POST https://signin.example.com/v1/start -H 'content-type: application/json' -d
   '{"provider":"netlify","port":50000,"codeChallenge":"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM","codeChallengeMethod":"S256"}'`
   answers `200` with an `authorizeUrl`; opening that URL shows Netlify's authorize page for your application.
   An offline test can't show that Netlify honours PKCE: sign in once for real from the app.

To read the counts: `curl -H "Authorization: Bearer $STATS_TOKEN" https://signin.example.com/v1/outcomes`.

Rotating the client secret: create a new one in the Netlify application, `wrangler secret put NETLIFY_CLIENT_SECRET`
again, then revoke the old one. Attempts in flight at that moment fail their exchange and the user signs in again;
tokens already handed out are unaffected.
