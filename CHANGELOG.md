# Changelog

## v0.5.1

[compare changes](https://github.com/xantiagoma/xtandard-links/compare/v0.5.0...v0.5.1)

A security patch on `@xtandard/kit` 0.1.7: the panel now protects against cross-site request
forgery by default.

### Security

- **CSRF protection, on by default.** The panel answers a cross-site form-style `POST` (an HTML
  form, a bodyless or `text/plain` body) with `403 { code: "CSRF" }`. Before, a cross-site
  `text/plain` body carrying JSON could reach the API with the visitor's cookies. A request passes
  when any of these holds:
  - `Sec-Fetch-Site` is `same-origin`, or `Origin` is the panel's own host;
  - `Origin` is in `csrf.allowedOrigins` or allowed by `cors`;
  - it carries a bearer token. `Basic` credentials do not count, because browsers resend them on
    their own.

  JSON requests, `PUT`/`PATCH`/`DELETE` and server-to-server calls are unaffected. See
  [Auth](docs/AUTH.md#csrf-protection).

### Added

- `LinksPanelOptions.csrf` (`LinksCsrfOptions | false`): `allowedOrigins` (a list or a predicate)
  or `false` to turn it off.
- `delegatedAuth`'s `authenticate(request, ctx, context)` receives the framework context:
  Elysia's (with `derive`d fields), Hono's `c` or Express's `req`. A host app can reuse the
  principal it already resolved ([Auth](docs/AUTH.md#xtandardlinksauthdelegated)).
- `createDrizzleStorage({ run })` routes every operation through your runner, for example a
  transaction that sets the tenant for Postgres row-level security
  ([Storage](docs/STORAGE.md#drizzle)).

### Changed

- The bundled UI and `<LinksDashboard>` send `X-Xtandard-Csrf` on bodyless and form `POST`s. If
  your host framework answers CORS preflights itself, allow that header there.
- `@xtandard/kit` ^0.1.7.

## v0.5.0

[compare changes](https://github.com/xantiagoma/xtandard-links/compare/v0.4.2...v0.5.0)

A minor release: the short-URL shape is set once on the core, and the redirect handler, the panel,
the dashboard, QR codes, the CSV export and the CLI all read it. Domains can carry their own
prefix. Every deployment shape is documented in [Short URL shapes](docs/SHORT_URLS.md), with a
runnable example and tests. Nothing breaks: the 0.4 options still work (see **Migration**).

### Added

- **`createLinksCore({ shortUrls })`**, with `basePath`, `defaultDomain`, `domains`, `protocol`
  and `origin`:
  - `createRedirectHandler` / `linksRedirect` and `createFetchHandler` / `linksPanel` read it from
    the shared core by default, so the prefix is set once.
  - The per-adapter options remain as overrides: redirect `basePath` / `defaultDomain`, the
    panel's `shortUrlBasePath` and `<LinksDashboard shortUrlBase>`.
  - `core.shortUrls` exposes the resolved config. `core.shortUrl(link, domain?)` and
    `core.resolveShortUrl(link)` build a link's public URL.
- **`shortUrls.domains`** registers more domains on first use: a hostname, or a record with
  `tenant`, `basePath`, `isDefault` and so on. Existing records are left alone, so edits made in
  the panel stick.
- **`Domain.basePath`, a prefix per domain.** `""` means the root; unset means the shared prefix.
  - This lets the main host serve `acme.com/l/x` while `go.acme.com/x` has no prefix, and gives
    each tenant's domain its own prefix.
  - The redirect handler and every `shortUrl` honour it.
  - The domain form has a **Path prefix** field, and domain cards show the prefix.
- **`shortUrls.origin`**: the public origin when it isn't `https://{domain}`, such as a dev
  server's `http://localhost:3000` or a proxy's public origin.
  - The standalone server sets it to `http://localhost:$PORT` for `DEFAULT_DOMAIN=localhost`.
    Printed and shown URLs used to lack the port.
  - Labels in the dashboard show the origin's host.
- **The panel option `shortUrlBasePath`**, the new name of `redirectBasePath`.
  - `/api/config` reports `shortUrlBasePath`.
  - The panel's `basePath` is where the panel is mounted; the new name keeps the two apart.
- **A dev-only warning** when a panel shows a shared prefix that no redirect handler on the same
  core serves. Its dashboard would hand out URLs that 404. The warning is logged once and skipped
  when `NODE_ENV=production`.
- **Redirect `trustForwardedPrefix`** (opt-in): behind a proxy that strips the prefix (Traefik
  `StripPrefix`, nginx `proxy_pass …/`), `X-Forwarded-Prefix` is put back in front of the path
  before matching.
- **QR `?base=`**: the dashboard's `shortUrlBase` override now reaches its QR codes too.
- **Standalone env vars**: `SHORT_URL_BASE_PATH` (old name `REDIRECT_BASE_PATH`), `DOMAINS`,
  `SHORT_URL_PROTOCOL`, `SHORT_URL_ORIGIN` and `TRUST_FORWARDED_PREFIX`.

### Fixed

- **The password-unlock cookie is `Secure` behind a TLS-terminating proxy.** The redirect handler
  now reads `X-Forwarded-Proto`. The redirect after unlocking keeps a stripped prefix.
- **Deep-link association files** (`apple-app-site-association`, `assetlinks.json`) are served at
  the root of a registered domain even when its links are under a prefix, as iOS and Android
  require. Other `.well-known` files are still left to your app.
- **The default-domain fallback under a prefix works with a shared core.** Before, a redirect
  handler given only `core` did not fall back to the core's `defaultDomain` on hosts that aren't
  registered.

### Migration

Nothing is required: `linksPanel({ redirectBasePath })`, `linksRedirect({ basePath })`,
`REDIRECT_BASE_PATH` and `/config`'s `redirectBasePath` all still work. To move to one config:

```ts
// 0.4
const panel = linksPanel({ storage, basePath: "/links", redirectBasePath: "/l" });
app.use(linksRedirect({ core: panel.core, basePath: "/l", defaultDomain: "acme.com" }));

// 0.5
const core = createLinksCore({ storage, shortUrls: { basePath: "/l", defaultDomain: "acme.com" } });
const panel = linksPanel({ core, basePath: "/links" });
app.use(linksRedirect({ core }));
```

- `LinksCore` gained `shortUrls`, `shortUrl()` and `resolveShortUrl()`. Hand-written objects that
  implement `LinksCore` (rare: test doubles) need them.
- The dashboard shell's `redirectBase` became `prefixOf(link)` / `hostOf(link)`. This is internal
  to the bundled UI.

### Documentation

- New [Short URL shapes](docs/SHORT_URLS.md) page, also on the docs site under Operations:
  - a decision table comparing every option side by side;
  - each shape (a)–(h): a prefix on the main host, a short domain, several domains, a prefix with
    a custom domain, proxies and sub-paths, per-tenant domains, root-level slugs with
    `reservedSlugs`, and local development;
  - how a request is matched, overrides, and the standalone env vars.
- [`examples/short-urls`](examples/short-urls) runs every shape (`bun run examples:short-urls`).
- Updated [Deployment](docs/DEPLOYMENT.md#path-prefixed-links), [Links & domains](docs/LINKS.md),
  the [HTTP API](docs/HTTP_API.md) (`shortUrlBasePath`, `Domain.basePath`, `qr.svg?base=`),
  [UI](docs/UI.md) and [CLI](docs/CLI.md).

## v0.4.2

[compare changes](https://github.com/xantiagoma/xtandard-links/compare/v0.4.1...v0.4.2)

A patch release: the dashboard honours `redirectBasePath` in short URLs, `GET /api/tenants`
answers 403 consistently, a hint and clearer docs for clicks dropped as bots, and a fix to the
default analytics range.

### Fixed

- **The dashboard honours `redirectBasePath`.** With `createRedirectHandler({ basePath: "/l" })`
  and `linksPanel({ redirectBasePath: "/l" })`, QR codes had the prefix but the dashboard showed and
  copied `domain/slug`, which 404s. Now:
  - `/config` reports `redirectBasePath`, and every link the API returns carries `shortUrl`
    (`https://{domain}/l/{slug}`).
  - The UI uses them everywhere it shows, copies or shares a short URL (list, detail, editor,
    QR, analytics, events, import), standalone and embedded.
  - `<LinksDashboard shortUrlBase="/l">` overrides the prefix when the panel server doesn't know it.
  - The CSV export's `short_url` column and the CLI's output (`REDIRECT_BASE_PATH`) include it too.
- **`GET /api/tenants` answers 403** to a caller denied `tenant:read` on `"*"` whenever no tenant is
  visible to it, also when no tenants are stored (it answered `200 []` then). That is what every
  other xtandard panel does, and the status no longer depends on the store. With some tenants
  visible, it still answers 200 with the filtered list.
- **`bots: "drop"` no longer drops non-browser clicks silently.** A request with no user agent, or
  one that isn't a browser's (a bare `fetch` / `new Request`, `curl`, an HTTP library, most e2e and
  load-test clients), counts as a bot, so with `bots: "drop"` its click is not recorded. The
  redirect handler now logs a one-time `console.warn` the first time it drops such a click, naming
  the user agent. Named crawlers and unfurlers never trigger it, and nothing changes with the
  default `"flag"`.
- **The default analytics range counts a click recorded in the same millisecond as the query.**
  The exclusive `to` now defaults to now + 1 ms, matching the UI's range presets.

### Documentation

- Bots ([Analytics](docs/ANALYTICS.md#bots-and-link-previews)), the click tap, writing a sink,
  [Testing](docs/TESTING.md), [Hooks](docs/HOOKS.md) and the README: a missing or non-browser user
  agent is a bot; send a browser `User-Agent` in tests (`clickRequest()` does by default).
- [Deployment](docs/DEPLOYMENT.md#path-prefixed-links): tell the panel the redirect prefix too
  (`redirectBasePath` / `REDIRECT_BASE_PATH`, or `shortUrlBase` on the embed). Also
  [UI](docs/UI.md) and the [HTTP API](docs/HTTP_API.md) (`shortUrl`, `redirectBasePath`, and the
  tenants list's 403 in [Authorization](docs/AUTHORIZATION.md)).

## v0.4.1

[compare changes](https://github.com/xantiagoma/xtandard-links/compare/v0.4.0...v0.4.1)

A patch release: the audit bridge takes `@xtandard/audit`'s buffered recorder as is, and the
`/elysia2` entry shares its declarations with the root entry (`@xtandard/kit` 0.1.5).

### Fixed

- **`auditBridge` accepts a buffered `createRecorder(core)`** (and any sync or async recorder):
  `AuditRecorder.record` now returns `unknown`, and the bridge awaits the result only when it is a
  promise. A recorder that throws synchronously (audit's recorder does, on invalid input) still
  goes to `onError`. Before, the recorder's `record(): void` was a type error and apps needed an
  adapter.
- **`AuditRecordInput.metadata` is a JSON object** (`AuditJsonObject`, the same shape as
  `@xtandard/audit`'s `JsonObject`) instead of `unknown`. `AuditRecorder` and `AuditJsonObject`
  match audit 0.3.1's shared `AuditRecorderLike` and `JsonObject` (checked both ways in CI); the
  bridge still has no dependency on audit.
- **`@xtandard/links/elysia2` re-exports the root entry's declarations** instead of carrying its
  own copy of every shared module (`@xtandard/kit` 0.1.5's `fix-elysia2-types`). A new consumer
  type test passes a core and a redirect handler created from the root entry into `linksElysia`,
  `linksRedirect` and `linksPanel`, against the built `dist/`.

### Changed

- `@xtandard/kit` `^0.1.5`.

## v0.4.0

[compare changes](https://github.com/xantiagoma/xtandard-links/compare/v0.3.0...v0.4.0)

A minor release: the audit bridge exports its action catalog, so a typed `@xtandard/audit` core
accepts the bridge's actions without copying their names by hand, and actor-less changes are now
recorded as `system:links`. It also includes a small type change to `AuditRecorder`; see
**Migration**.

### Features

- **`LINKS_AUDIT_ACTIONS`** (`@xtandard/links/bridges/audit`): every action the audit bridge records
  (`link.*`, `domain.*`, `tenant.*`, `lead.created`, `sale.created`), each with a description, the
  `links` group and its target type. It is structurally compatible with `@xtandard/audit`'s
  `ActionSpec`, so it spreads into a catalog: `defineActions({ ...mine, ...LINKS_AUDIT_ACTIONS })`.
  A strict audit core (one with a catalog) rejects unknown actions, so this replaces copying the
  names by hand. The `LinksAuditAction` type is the union of those names.
  It satisfies `@xtandard/audit` 0.3.0's shared `AuditActionSpecs` type (checked in CI), while the
  bridge still has no dependency on audit.
- **`linksAuditActions(prefix)`**: the same catalog keyed `${prefix}${action}`, for
  `auditBridge({ audit, prefix })`.
- **A typed audit core is accepted as is**: `auditBridge({ audit })` now takes an
  `AuditCore<typeof actions>` without a cast (before, it was a type error).
- **`LINKS_SYSTEM_ACTOR` and `systemActor`**: `@xtandard/audit` rejects events without an actor, so
  a change made without one (a script, a job, the CLI) is recorded as
  `{ id: "system:links", type: "system", name: "@xtandard/links" }`, matching the other ecosystem
  bridges. Pass `systemActor` to use your own, or `false` to leave it out so the audit log's
  ambient context actor applies.

### Migration

- **`AuditRecorder.record`'s input is now `AuditRecordInput`**: `tenant` is typed optional (the
  bridge always sets it) and `metadata` is `unknown`, which lets typed audit cores through. A
  hand-written recorder that relies on `tenant: string` or reads `metadata` fields directly needs a
  `?? ""` / a narrowing cast. Nothing changes at runtime.
- **The system actor's id changes from `system` to `system:links`** (it also gains
  `name: "@xtandard/links"`). If you filter the audit log for `actor.id === "system"`, match
  `system:links` too, or pass `systemActor: { id: "system", type: "system" }` to keep the old one.

### Documentation

- `docs/HOOKS.md`: merging the bridge's catalog into `defineActions`, with and without a prefix.

## v0.3.0

[compare changes](https://github.com/xantiagoma/xtandard-links/compare/v0.2.0...v0.3.0)

A minor release because of one behaviour change: on direct Bun / Node deploys the redirect handler
now gets the client IP from the socket when no forwarding header is set (still dropped by default).
See **Migration**. Plus privacy fixes to `privacy.ip: "truncate"`, Drizzle MySQL on MariaDB, and the
request-metadata helpers shared with `@xtandard/events` through `@xtandard/kit`.

### Behaviour change: the socket IP on direct Bun / Node deploys

- **The redirect handler falls back to the socket address when no forwarding header is set.** Every
  `linksRedirect` passes the connection's peer address to the handler as `ctx.ip` (Bun's
  `server.requestIP`, Elysia's `server`, Hono's `c.env` on Bun / `@hono/node-server` / Deno,
  Express's `req.ip`), and so does `xtandard-links serve` / the Docker image (the kit's
  `startServer` `info.ip`). The default `getIp` reads the forwarding headers first, as before, then
  that address (IPv4-mapped addresses normalized). `RedirectContext` gains `ip`, `getIp` gets the
  socket address as a second argument, and `clientIp(request, socketIp?)` takes it too.
- **It goes through `privacy.ip` like any client IP** before anything is stored: `drop` (the
  default) stores nothing, `truncate` / `hash` / `full` store what they always did. Workers and
  Next.js middleware have no socket and are unchanged.

### Migration

- **Direct Bun / Node deploys (no proxy setting `X-Forwarded-For` / `X-Real-IP` / …)** now have a
  client IP where they had none. With the default privacy settings no IP is stored, but clicks gain
  a daily `visitor` hash, A/B variants become sticky per visitor instead of random per click,
  [deferred deep links](docs/DEEP_LINKS.md) can match by fingerprint, and a custom `GeoResolver`
  (an IP database lookup) receives the address. With `privacy.ip` set to
  `truncate`, `hash` or `full`, clicks now carry that value. Nothing to do unless you want the old
  behaviour: pass `getIp: (request) => clientIp(request)` (headers only).
- **Directly exposed servers** (no proxy in front): forwarding headers are client-controlled. Use
  the socket address alone with `getIp: (_request, socketIp) => socketIp`.
- Custom `getIp` functions keep working; they receive the socket address as an optional second
  argument.

### Fixed

- **`privacy.ip: "truncate"` fails closed** (`@xtandard/kit` `^0.1.4`). A value that is not an IP
  address (from a malformed forwarding header) was stored unchanged; now nothing is stored.
  Whitespace, `[…]` brackets and an IPv6 zone (`fe80::1%eth0`) are stripped first, so those still
  truncate. The exported `truncateIp` now returns `string | undefined`.
- **The Drizzle MySQL storage works on MariaDB** (`@xtandard/kit` `^0.1.4`): writes and swaps used
  `CAST(… AS JSON)`, which MariaDB lacks. It is detected on the first such error, or pass
  `mysqlServer: "mariadb"`. MySQL statements and the stored format are unchanged.
- **`privacy.ip: "truncate"` on compressed IPv6.** The truncation dropped the `::` gap, so
  `2001:db8::1` was stored as `2001:db8:1::`, which kept the last group and named a different
  network. It now expands the address first and stores the first three groups (`2001:db8:0::`).
  An IPv4-mapped address (`::ffff:192.0.2.128`) truncates as IPv4 (`::ffff:192.0.2.0`) instead of
  being kept almost whole. Addresses that were never compressed truncate as before, and stored
  values stay readable. `truncateIp` is exported with the same fix.

### Changed

- **The bot, user-agent, client-IP, IP-privacy and geo helpers come from
  `@xtandard/kit/server/request-meta`** (`@xtandard/kit` `^0.1.4`), shared with
  `@xtandard/events`. Every exported name and signature is unchanged, and so is the behaviour,
  apart from the fix above.
  - `isBot`, `isPreviewBot`, `parseUserAgent`, `dailySalt`, `truncateIp` and `optedOut` are
    re-exports.
  - `clientIp(request)` is the kit's `clientIp` with `trustProxy: true`. An empty forwarding header
    now falls through to the next one.
  - `protectIp` and `visitorHash` produce byte-identical hashes (pinned by a test).
  - The geo resolvers read headers and `request.cf` through the kit; the continent table and
    `normalizeGeo` stay in links.

### Documentation

- The xtandard ecosystem (README, docs home, ecosystem page) adds `@xtandard/permissions` and
  `@xtandard/events`.

## v0.2.0

[compare changes](https://github.com/xantiagoma/xtandard-links/compare/v0.1.2...v0.2.0)

### Changed

- **`@xtandard/kit` is now a dependency.** The storage drivers, drizzle table factories, auth and
  authorization providers, the hooks runner, ids/durations/validation core, viewer-token
  mechanics, the panel and API plumbing, the framework adapters, the CLI plumbing, the admin
  shell's primitives/theme/API client, the React embed plumbing, the build configs, the docs-site
  tooling and the CI/release workflows come from `@xtandard/kit`. Every subpath and exported name
  of `@xtandard/links` is unchanged (API-surface diff: 6 added, 0 removed); users never install or
  configure the kit. The redirect handler, resolver, rules, click ingestion, analytics sinks
  (KV rollups, memory, ClickHouse, Tinybird, Analytics Engine), the approximate click counter,
  conversions, deep links, import/export and the views stay in links.
- **Every SQL, document, Redis, memory and file adapter has `compareAndSwap`**, including Drizzle on
  MySQL (it had none) and the file driver (serialized within one process). Only unstorage and
  Cloudflare KV lack it. Comparisons are structural (object key order and own properties).
- **Values are written as canonical JSON** (sorted object keys) by every adapter. Data written by
  earlier releases reads, lists and swaps as before (a swap against a row stored in another key
  order falls back to a structural compare on the raw stored value); no migration.
- **unstorage writes string values JSON-encoded** (`"hello"` is stored as `"\"hello\""`), so a
  stored `"123"` reads back as a string. Strings stored by earlier releases read back as before.
- **`pgLinksTable` takes `keyCollation`** (default `null`: the plain `text` key of every earlier
  release, so drizzle-kit sees no diff; `"C"` for bytewise, index-usable prefixes on new tables).
  **`mysqlLinksTable` takes `keyCollation`** (`utf8mb4_bin` by default; `utf8mb4_0900_bin` on MySQL
  8.0+ or `utf8mb4_nopad_bin` on MariaDB for new tables). See "MySQL PAD SPACE" under Fixed.
- **`createSqliteStorage` creates its table on first use** (it was created in the constructor).
- **`createDrizzleStorage` detects the dialect from `db`** (a real Drizzle database always carries
  it); a `db` without one now throws at construction and takes `dialect: "pg" | "mysql" | "sqlite"`.
  `DrizzleLinksStorage` now always includes `compareAndSwap`.
- **`createPostgresStorage(options?)`**: the options are optional (every field already was).
- **Storage error messages** name the links import path:
  `@xtandard/links/storage/mongodb requires either a \`client\` or a \`url\``, and a missing peer
  says `@xtandard/links/storage/redis requires the optional peer "redis"…`.
- **`createFetchHandler`** and every adapter helper (`linksPanel` for Bun, Hono, Express, Elysia;
  `linksRouteHandlers` for Next) gain `close()` (idempotent; the links panel runs no background
  work). `/healthcheck` keeps its `{ status, version }` body.
- **A non-GET request outside the API** gets `405` with `Allow: GET, HEAD`; a wrong method on an
  API route gets `405` with the route's `Allow` methods.
- **Viewer tokens:** `createViewerToken` / `verifyViewerToken` accept a list of secrets (rotation:
  the first signs, any verifies). The `lvt_` wire format, the 1-day default, the claims and the
  error messages are unchanged. `ViewerTokenError` is the kit's per-instance error class (same
  `name`, `instanceof` still works).
- **Validation:** `ValidationError`, `ValidationIssue`, `ValidationResult` and `assertValid` are the
  kit's (same shape; `ValidationError` also has an `issues` alias of `errors`). An unknown field in
  a strict input now reads `"unknown field"` instead of valibot's `Invalid key: Expected never but
  received "x"`. A malformed duration's message reads `(expected e.g. "30s", "5m", "14d")`, and
  durations also accept weeks (`"2w"`).
- **CLI:**
  - `AUTH_ROLE` sets the basic-auth user's role (`admin` by default, as before).
  - `STORAGE_SQLITE_TABLE` names the `sqlite`/`libsql` table (default `xtandard_links_kv`, as
    before).
  - Boolean flags (`--dry-run`, `--keep-domains`, `--json`, `--default`, `--force`, `--help`,
    `--version`) never take the next argument as their value, and a value starting with `-` is no
    longer taken as a flag's value (`-o -` still prints to stdout).
  - `bun src/cli.ts <command>` runs the CLI directly (a self-run guard); importing the module never
    runs it.
- **Admin UI:** the primitives, toasts, theme toggle and API client are the kit's;
  `LinksApiError` extends the kit's `ApiError` and its `body.status` always carries the HTTP
  status. The stylesheet imports the kit's (which imports Tailwind) and keeps the links brand
  tokens.
- **React embed:** `@xtandard/links/react` also exports the `FetchLike` type; `LinkAnalytics` still
  routes in memory by default.
- **New exports (additions only):** `FileLinksStorage`, `FileLegacyMode` and `migrateFileStorage`
  (`./storage/file`); `KeyCollisionError` (`./storage/drizzle`).
- **Docs site, CI and release** run on the kit's tooling and reusable workflows (`@v0.1`). CI uses
  `redis:8`, so the RedisJSON conformance cases run (the live suite reads `REDIS_JSON_URL`, was
  `REDIS_STACK_URL`). The Docker image is smoke-tested (`/healthcheck`, `/links/`, the OpenAPI
  document) before it is pushed, and `docker.yml` has a `refresh-kit` dispatch input. The release is
  prepared by the kit (gate, build, publint, pack, notes) and published from links' `release.yml`.

### Fixed

Inherited from `@xtandard/kit` (inventory §3; each has a permanent regression test in the kit).

#### Storage

- **MySQL PAD SPACE (inventory §5):** on a `utf8mb4_bin` key column, `"a "` and `"a"` are the same
  primary key. The Drizzle MySQL driver now compares keys byte-exactly on reads, deletes and swaps,
  and turns a write that would collide into a `KeyCollisionError` instead of overwriting the other
  key. links' own keys never end in a space (every variable key segment is URI-encoded, so a space
  is stored as `%20`), so no path parameter needed re-validation; this protects keys written
  directly through the storage.
- **MySQL: `getKeys` no longer skips keys with supplementary characters (emoji).** An indexed
  `LIKE 'p%'` on `utf8mb4_bin` missed them on MySQL 8.4; prefixes are now a range scan plus an exact
  `startsWith`.
- **unstorage: a stored string that looks like JSON stays a string** (`"123"` used to read back as
  `123`).
- **Postgres / Drizzle: a stored string that looks like JSON stays a string** (the value was parsed
  a second time).
- **file: empty key segments are distinct keys** (`a//b` ≠ `a/b`), and **writes are atomic**
  (temporary file + rename), so a crash never leaves a truncated JSON file.
- **unstorage: a trailing `$` and empty segments round-trip** (unstorage hid them as meta keys or
  collapsed them); keys written by earlier releases still read.
- **Postgres / libSQL / SQLite / MongoDB: a failed connect or table DDL is retried** on the next call
  instead of being cached forever.
- **Postgres keys get `COLLATE "C"` on new tables, SQLite and libSQL prefix queries use `GLOB`, and
  Mongo prefix listings add an exact `startsWith`,** so prefixes stay exact under any collation.
- **MongoDB compare-and-swap works on values whose object keys start with `$`.**
- **Structural equality checks own properties** (`{ a: undefined }` no longer equals
  `{ b: undefined }`).
- **Redis/RedisJSON compare-and-swap tells `{}` from `[]`.**
- **`withWatch` survives an object spread** of the wrapped storage.

#### Server, CLI and adapters

- **Node 20.0–20.15 served the "UI not built" page** instead of the admin SPA
  (`process.getBuiltinModule` is missing there); the UI directory now resolves on every Node 20
  that `engines` allows (kit 0.1.1).
- **CLI values may be negative numbers or a bare `-`** (`--limit -1`), instead of being read as
  a new flag (kit 0.1.1 `parseArgs`).
- **An unknown `STORAGE_DRIVER` is an error** (the CLI and the standalone server silently fell back
  to `file`), and **an empty environment variable counts as unset**, so its default applies
  (`STORAGE_DRIVER=` used to be read as the driver name `""`).
- **The CLI's Node server streams responses** with backpressure (it buffered them), appends
  multi-value request headers one by one (it joined them into one), and keeps every `Set-Cookie`.
- **Express: the panel streams responses** with backpressure, cancels the body when the client
  disconnects, answers `HEAD` without a body, and re-serialised bodies drop a stale
  `content-length`.
- **Elysia: the pass-through drops a stale `content-length`** and rebuilds the body only when Elysia
  consumed it (`FormData` stays multipart, urlencoded objects are re-encoded).
- **A `Bearer` scheme is matched case-insensitively** for viewer tokens.
- **`src/cli.ts` runs itself only when executed directly** (au 6761a34; links lacked the guard).

#### Admin UI and embed

- **A `?token=` / `#token=` is stripped from the address bar** once the SPA has read it (it stayed
  in the URL, where it could be bookmarked, shared or sent as a `Referer`), and the fragment form is
  accepted (it never reaches servers or access logs).
- **A viewer token means the widget chrome from the first render**: no admin request (the tenants
  list) goes out before `/config` answers.
- **`LinkAnalytics` refetches only when its token actually changes**, and clears the token when it
  unmounts.

#### Tooling

- **RedisJSON conformance now runs in CI** (redis:8), and the live ClickHouse sink tests run
  against a password-protected, health-checked `clickhouse-server:24.8`.
- **The docs site** emits `og:image:alt`, serves every favicon size (`16x16 32x32 48x48`), and its
  API reference validates `apiOwners`.

### Migration

None required. Data, keys, tables, the HTTP API (status codes, error codes, `/healthcheck`,
`/config`), the viewer-token format and every export are compatible.

- If a deployment's `STORAGE_DRIVER` was misspelled, it used to run on `./.links/storage` (file);
  it now fails at startup with `Unknown STORAGE_DRIVER "…"`. Fix the value (and move any data the
  file store collected).
- `createDrizzleStorage` over an object that is not a real Drizzle database (a custom wrapper
  without its dialect) throws at construction; pass `dialect`.
- To opt into the NO PAD MySQL collation on an existing table, see the kit's storage guide for the
  `ALTER TABLE`; the default stays `utf8mb4_bin`.

## v0.1.2

[compare changes](https://github.com/xantiagoma/xtandard-links/compare/v0.1.1...v0.1.2)

Security fix for the standalone server, the CLI and the Docker image: a mistyped `AUTH_MODE` no longer serves an open panel. Library APIs, storage and the HTTP API are unchanged.

### 🩹 Fixes

- **auth:** reject unknown `AUTH_MODE` instead of serving an open panel ([#19](https://github.com/xantiagoma/xtandard-links/pull/19)). Any value other than `none` or `basic` (a typo, wrong case) used to fall through to `none`, leaving the admin panel and API unauthenticated. The server now exits with `Unknown AUTH_MODE "x" (expected none or basic)` before it listens. An empty or unset `AUTH_MODE` still means `none`, and now prints the same unauthenticated-panel warning as an explicit `none`.

### Migration

None if `AUTH_MODE` is `none`, `basic` or unset. If a deployment fails to start after upgrading, its `AUTH_MODE` was invalid and the panel was open: set it to `basic` (with credentials) or `none` explicitly.

## v0.1.1

Branding in the shipped admin UI, widget and React embeds, plus brand, docs and tooling fixes. No
API, behavior or storage changes.

### Changed

- **ui:** the admin SPA, the viewer widget and the React embeds (`<LinksDashboard>`,
  `<LinkAnalytics>`) render the bare xtandard-links symbol per theme: `symbol.svg` on dark surfaces
  and the new `symbol-light.svg` (the light lockups' deeper lime) on light ones, inlined as data
  URLs. No square tile, and no assets to serve.
- **brand:** SVG-only logos wherever users see them (README, docs site, UI); the PNG logo variants
  are gone (`docs/assets/logo*.png`, `symbol.png`, `lockup-*.png`). Rasters remain only for the
  favicon set, the Apple touch icon and `social.png`. The docs home hero now uses the stacked
  lockups (light/dark), matching the other xtandard projects.

### Fixed

- **brand:** horizontal lockups are vertically centred with the shared xtandard rule (symbol centre
  = baseline - capHeight/2), so the symbol sits on the wordmark's optical centre in the navbar and
  the README header.
- **hooks:** the pre-commit hook no longer fails on commits that only touch formatter-ignored files
  (site `.mdx` pages, `CHANGELOG.md`).

### Documentation

- Docs site: Project status and Changelog pages; strict internal-link validation on every page.
- Ecosystem section (README, docs home and ecosystem page): adds `@xtandard/audit`,
  `@xtandard/entitlements` (with its npm link) and `@xtandard/xyte`.

### Migration

None. Drop-in from v0.1.0: no API, configuration, storage layout or analytics changes. If you
linked to the removed PNG logos in `docs/assets/` on GitHub, switch to the `.svg` files of the same
name.

## v0.1.0

First release — self-hosted, embeddable branded short links as a library.

### Added

- **Core** (`createLinksCore`): tenants, domains (shared or tenant-owned, default domain, case
  sensitivity, `rootUrl`/`notFoundUrl`), links (generated or custom slugs incl. nested, tags,
  external ids, expiry + `expiredUrl`, `maxClicks`, PBKDF2 passwords, UTM templates, link-preview
  overrides, iOS/Android destinations, redirect status, query pass-through, archive/disable),
  bulk import with dry run and conflict policies, an operator audit log, `before`/`after` hooks.
- **Redirect plane** (`createRedirectHandler`): memory-first resolver (LRU + TTL +
  stale-while-revalidate + negative cache + last-known-good + watch invalidation), targeting
  rules with deterministic weighted A/B variants, password gate, Open Graph pages for unfurlers,
  `.well-known` association files, Play install referrer, deferred deep-link claim endpoint,
  fall-through composition, `waitUntil` support for edge runtimes. Never throws into the host.
- **Click ingestion**: async batched ingestor with retries and overflow reporting; bot and
  link-preview detection, user-agent parsing, geo from Cloudflare/Vercel/CloudFront/Fastly headers
  or a custom resolver, privacy modes (IPs dropped by default, daily-salted visitor hash, DNT/GPC).
- **Analytics sinks** behind one port and one conformance suite: KV rollups in the links storage
  (default), memory, ClickHouse, Tinybird and Workers Analytics Engine.
- **Conversions**: click ids on destinations, `@xtandard/links/client` capture helper,
  `trackLead` / `trackSale` (idempotent by invoice) with the click's dimensions.
- **Storage drivers**: memory, file, Redis (+ RedisJSON), Postgres, Drizzle (pg/mysql/sqlite table
  helpers), MongoDB, SQLite, libSQL, unstorage, Cloudflare KV — all passing the storage
  conformance suite (case-exact keys, literal prefixes).
- **Admin panel** (`createFetchHandler`): JSON API with OpenAPI 3.1, QR codes (SVG), CSV
  import/export (native, Bitly, Dub, Shlink, Kutt), auth (`none`, `basic`, `delegated`),
  authorization (`none`, `roles`, `delegated`), analytics **viewer tokens** for a per-tenant widget.
- **UI**: bundled admin SPA (links, link detail, analytics, domains, import, conversions, audit,
  rules editor), the viewer widget chrome, and React embeds `<LinksDashboard>` / `<LinkAnalytics>`.
- **Adapters**: Elysia (1 and 2, Eden-typed plugin), Hono, Express, Bun, Next.js — each with
  `linksPanel` and `linksRedirect`.
- **Bridges**: publish link/conversion (and optionally click) events to `@xtandard/webhooks`;
  record changes in `@xtandard/audit`.
- CLI (`xtandard-links serve | links | domains | import | export | stats | qr | prune`),
  standalone Docker image, examples, docs site, brand kit.
