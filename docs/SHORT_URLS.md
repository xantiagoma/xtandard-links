# Short URL shapes

A short URL is `{origin}{prefix}/{slug}`. The origin is `https://{domain}` by default, and the
prefix is empty or a path such as `/l`. You set its shape **once**, on the core, and everything
sharing that core reads it:

- the redirect handler (`createRedirectHandler`, every adapter's `linksRedirect`), to match
  requests;
- the panel (`createFetchHandler`, `linksPanel`), for the `shortUrl` on every link it returns, QR
  codes and the CSV export;
- the dashboard (standalone or `<LinksDashboard>`), which shows, copies and shares that
  `shortUrl`;
- the CLI's output.

```ts
import { createLinksCore } from "@xtandard/links";

const core = createLinksCore({
  storage,
  shortUrls: {
    basePath: "/l", // the shared prefix: acme.com/l/{slug}
    defaultDomain: "acme.com", // where links go when they name no domain
    domains: [{ hostname: "go.acme.com", basePath: "" }], // more domains, each may set its own prefix
  },
});
const panel = linksPanel({ core, basePath: "/links" }); // basePath = where the panel is mounted
app.use(linksRedirect({ core })); // no basePath: it reads the core's
```

> [!NOTE]
> Two different `basePath`s: the **panel's** `basePath` is where the admin UI and API are mounted
> (`/links`); **`shortUrls.basePath`** is the prefix of short links (`/l`). The panel's override
> for the second one is called `shortUrlBasePath` (formerly `redirectBasePath`).

A runnable version of every shape below is in
[`examples/short-urls`](https://github.com/xantiagoma/xtandard-links/tree/main/examples/short-urls)
(`bun run examples:short-urls`).

## Pick a shape

| Shape                                  | Short URL                                   | Core: `shortUrls`                                                                                     | Redirect side                     | Standalone env                                      |
| -------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------- |
| (a) Prefix on the main host            | `acme.com/l/spring`                         | `{ basePath: "/l", defaultDomain: "acme.com" }`                                                       | —                                 | `DEFAULT_DOMAIN=acme.com SHORT_URL_BASE_PATH=/l`    |
| (b) Dedicated short domain             | `go.acme.com/spring`                        | `{ defaultDomain: "go.acme.com" }`                                                                    | —                                 | `DEFAULT_DOMAIN=go.acme.com`                        |
| (c) Several domains, one default       | `go.acme.com/x`, `promo.acme.com/x`         | `{ defaultDomain: "go.acme.com", domains: ["promo.acme.com"] }`                                       | —                                 | `DEFAULT_DOMAIN=go.acme.com DOMAINS=promo.acme.com` |
| (d) Prefix and a custom domain         | `acme.com/l/x` and `go.acme.com/y`          | `{ basePath: "/l", defaultDomain: "acme.com", domains: [{ hostname: "go.acme.com", basePath: "" }] }` | —                                 | prefix by env; the domain's own prefix in the panel |
| (e) Behind a proxy                     | the public URL                              | as above (`origin` when the public origin differs)                                                    | `trustForwardedPrefix`, `getHost` | `TRUST_FORWARDED_PREFIX=1`, `SHORT_URL_ORIGIN`      |
| (f) Per-tenant domains and prefixes    | `links.acme.com/go/x`, `globex.com/l/y`     | `{ domains: [{ hostname, tenant, basePath, isDefault: true }, …] }`                                   | —                                 | add the domains in the panel                        |
| (g) Root-level slugs beside app routes | `acme.com/spring` beside `acme.com/pricing` | `{ defaultDomain: "acme.com" }` + `reservedSlugs`                                                     | `handle() ?? app(req)`            | —                                                   |
| (h) Local development                  | `http://localhost:3000/l/spring`            | `{ defaultDomain: "localhost", origin: "http://localhost:3000" }`                                     | —                                 | automatic for `DEFAULT_DOMAIN=localhost`            |

Each `shortUrls` option:

| Option          | Default  | What it does                                                                                                                                                                                |
| --------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `basePath`      | `""`     | The shared prefix of short links. A domain's own `basePath` overrides it for that domain (`""` = the root).                                                                                 |
| `defaultDomain` | —        | Registered on first use; used when a link names no domain; under a prefix, the domain links are looked up on when the request host isn't registered. Same as the top-level `defaultDomain`. |
| `domains`       | `[]`     | More domains registered on first use: a hostname, or `{ hostname, tenant?, basePath?, isDefault?, … }`. Existing records are left alone, so edits made in the panel stick.                  |
| `protocol`      | `https:` | Scheme of built URLs; `http:` is automatic for `localhost`, `*.localhost` and IP addresses.                                                                                                 |
| `origin`        | —        | The public origin when it isn't `{protocol}//{domain}`: a string for the default domain, or `(domain) => origin \| undefined`.                                                              |

## (a) A path prefix on the main host

No short domain: links live under a path of the site itself, beside the app.

```ts
const core = createLinksCore({ storage, shortUrls: { basePath: "/l", defaultDomain: "acme.com" } });
app.route("/links", linksPanel({ core, basePath: "/links" }));
app.use(linksRedirect({ core })); // https://acme.com/l/spring → the "spring" link
```

`/l`, `/link` and `/go` work the same way. The redirect handler only looks at paths under the
prefix and lets everything else through to your app. Under the prefix, any host is served:
`www.acme.com/l/spring` and a preview deployment's host are looked up on `defaultDomain` when
they aren't registered domains themselves.

## (b) A dedicated short domain

```ts
const core = createLinksCore({ storage, shortUrls: { defaultDomain: "go.acme.com" } });
// https://go.acme.com/spring
```

Point the domain's DNS at the app. Requests on hosts that aren't registered domains (your main
site) are not links: `handle()` answers `null` and your app answers them.

## (c) Several domains, one default

```ts
const core = createLinksCore({
  storage,
  shortUrls: { defaultDomain: "go.acme.com", domains: ["promo.acme.com"] },
});
await core.createLink({ tenant: "acme", url: "https://acme.com/a", slug: "sale" }); // go.acme.com/sale
await core.createLink({
  tenant: "acme",
  url: "https://acme.com/b",
  slug: "sale",
  domain: "promo.acme.com",
});
```

A link lives on one domain; slugs are unique per domain, so the same slug can point to different
places on each. The dashboard's link editor lets you pick the domain, defaulting to the tenant's
default domain, then the shared one. Add domains later in the panel's **Domains** page or with
`core.createDomain`.

## (d) A prefix and a custom domain together

The main host serves links under `/l` while a short domain serves them at its root: give the
domain its own `basePath`.

```ts
const core = createLinksCore({
  storage,
  shortUrls: {
    basePath: "/l",
    defaultDomain: "acme.com",
    domains: [{ hostname: "go.acme.com", basePath: "" }],
  },
});
// https://acme.com/l/spring and https://go.acme.com/summer
```

The domain prefix is a field on the domain record (`Domain.basePath`). Set it in the panel's
**Path prefix** field, the API (`PUT /api/domains/:hostname { "basePath": "/go" }`) or
`core.updateDomain`. Leave it unset to use the shared prefix, or set `""` (`/` in the panel) for
the root. The redirect handler and the panel both read it, so they always agree.

## (e) Behind a proxy, or under a sub-path

- **Forwarded host and scheme.** The redirect handler reads the host from `X-Forwarded-Host`, then
  the URL. It treats the visitor as on HTTPS when the URL or `X-Forwarded-Proto` says so, which is
  how the password-unlock cookie gets `Secure` behind a TLS-terminating proxy.
- **Mounted under a sub-path.** Framework mounts (`app.route("/l", …)`, `app.use("/l", …)`) hand
  the handler the full path, so the prefix matches as configured.
- **A proxy that strips the prefix** (Traefik `StripPrefix`, nginx `proxy_pass http://links/;`) and
  forwards `/spring` for `acme.com/l/spring`: have it send `X-Forwarded-Prefix: /l` and set
  `linksRedirect({ core, trustForwardedPrefix: true })` (`TRUST_FORWARDED_PREFIX=1`). The prefix is
  put back before matching. It is off by default; turn it on only behind a proxy that sets or
  overwrites the header.
- **The internal host differs.** Short URLs are built from each link's domain, never from the
  request host, so a panel reached as `http://10.0.0.7:8080` still returns
  `https://acme.com/l/spring`.
  - Links stored under an internal hostname but published elsewhere: set the public origin with
    `shortUrls.origin`, a string for the default domain or a function per domain
    (`SHORT_URL_ORIGIN`).
  - A proxy that rewrites `Host` without `X-Forwarded-Host`: pin the host with
    `linksRedirect({ core, getHost: () => "acme.com" })`.

## (f) Per-tenant domains and prefixes

Tenants get their own domains (`Domain.tenant`), and each domain can carry its own prefix:

```ts
const core = createLinksCore({
  storage,
  shortUrls: {
    defaultDomain: "sho.rt", // shared by every tenant
    domains: [
      { hostname: "links.acme.com", tenant: "acme", basePath: "/go", isDefault: true },
      { hostname: "globex.com", tenant: "globex", basePath: "/l", isDefault: true },
    ],
  },
});
// acme's links:   https://links.acme.com/go/{slug}
// globex's links: https://globex.com/l/{slug}
```

A tenant's new links use its own default domain, then the shared one. A tenant cannot put links on
another tenant's domain. Prefixes are per domain, not per tenant on a shared host: give each tenant
its own domain (or subdomain) for its own prefix.

## (g) Root-level slugs beside your app's routes

Links at the root of the app's own host (`acme.com/spring`) work because the redirect handler only
answers what is a link. Put it in front of your routes:

```ts
const core = createLinksCore({
  storage,
  shortUrls: { defaultDomain: "acme.com" },
  // Top-level routes of your app: never served as links, and no link may take them.
  reservedSlugs: [...DEFAULT_RESERVED_SLUGS, "pricing", "login", "app", "blog"],
});
const redirects = createRedirectHandler({ core });
Bun.serve({ fetch: async (req) => (await redirects.handle(req)) ?? app.fetch(req) });
```

- An unknown slug is not a link, so `handle()` answers `null` and your app answers, with its own 404. Use `redirects.fetch()` instead if you want the built-in 404 page.
- A reserved first segment is never looked up, so `/pricing` and `/app/settings` always reach the
  app.
- Creating a link with a reserved slug fails validation (`400`), so nobody can shadow a route
  later. The defaults are `.well-known`, `api`, `_links`, `favicon.ico` and `robots.txt`.

A prefix (shape (a)) avoids the question entirely.

## (h) Local development and production

Short URLs use `http://` for `localhost`, `*.localhost` and IP addresses, and `https://` otherwise
(force one with `shortUrls.protocol`). Domains are hostnames without a port, so give the dev
server's origin:

```ts
const dev = process.env.NODE_ENV !== "production";
const core = createLinksCore({
  storage,
  shortUrls: dev
    ? { basePath: "/l", defaultDomain: "localhost", origin: "http://localhost:3000" }
    : { basePath: "/l", defaultDomain: "acme.com" },
});
// dev:  http://localhost:3000/l/spring (copy it and open it)
// prod: https://acme.com/l/spring
```

The standalone server does this for you: with `DEFAULT_DOMAIN=localhost` (its default), short URLs
carry `http://localhost:$PORT`.

## How a request is matched

1. The host comes from `X-Forwarded-Host`, else the URL (or your `getHost`).
2. If it is a registered domain, its prefix applies: the domain's own `basePath`, else the shared
   one. Otherwise, only when the default domain has a prefix, the request is looked up on the
   default domain under that prefix. Anything else is not a link (`null`).
3. The path must be under the prefix. The rest is the slug; reserved first segments and unknown
   slugs fall through.
4. `/.well-known/apple-app-site-association` and `assetlinks.json` are served at the root of a
   registered domain whatever its prefix, as the platforms require. Other `.well-known` files are
   left to your app.

## Overrides, and when they disagree

The core's `shortUrls` is the default everywhere. The per-adapter options are overrides for setups
where the two sides really differ:

| Where                                     | Option                      | Overrides                                                                    |
| ----------------------------------------- | --------------------------- | ---------------------------------------------------------------------------- |
| `createRedirectHandler` / `linksRedirect` | `basePath`, `defaultDomain` | the shared prefix and default domain for matching                            |
| `createFetchHandler` / `linksPanel`       | `shortUrlBasePath`          | the shared prefix in the panel's URLs (deprecated name: `redirectBasePath`)  |
| `<LinksDashboard>`                        | `shortUrlBase`              | the prefix the dashboard shows, copies and puts in QR codes (`qr.svg?base=`) |

A domain's own `basePath` wins over the shared prefix on both sides. Outside
`NODE_ENV=production`, if a panel shows a shared prefix that no redirect handler on the same core
serves, a one-time `console.warn` names both, because its dashboard would hand out URLs that 404.
Several prefixes on one core, each with its own panel and redirect handler, are fine.

## Standalone (CLI and Docker)

| Variable                 | Default                                  | Notes                                                                   |
| ------------------------ | ---------------------------------------- | ----------------------------------------------------------------------- |
| `DEFAULT_DOMAIN`         | `localhost`                              | the shared default domain                                               |
| `DOMAINS`                | —                                        | more shared domains, comma-separated, registered on first use           |
| `SHORT_URL_BASE_PATH`    | —                                        | the shared prefix (`/l`); old name `REDIRECT_BASE_PATH`, still honoured |
| `SHORT_URL_PROTOCOL`     | `https` (`http` for local)               | scheme of short URLs                                                    |
| `SHORT_URL_ORIGIN`       | `http://localhost:$PORT` for `localhost` | public origin of short URLs on `DEFAULT_DOMAIN`                         |
| `TRUST_FORWARDED_PREFIX` | —                                        | `1` / `true`: honour `X-Forwarded-Prefix` from a prefix-stripping proxy |
| `BASE_PATH`              | `/links`                                 | where the **panel** is mounted, not the short-link prefix               |

Per-domain prefixes and tenant domains are set in the panel's **Domains** page (or the API) once
the server is running.

## Migrating from 0.4

- `linksPanel({ redirectBasePath })` still works and is now called `shortUrlBasePath`.
- Better: drop both `redirectBasePath` and `linksRedirect({ basePath })` and set
  `createLinksCore({ shortUrls: { basePath } })` once.
- `REDIRECT_BASE_PATH` still works; `SHORT_URL_BASE_PATH` is the new name.
- `/api/config` reports `shortUrlBasePath`, and still reports `redirectBasePath` with the same
  value.
