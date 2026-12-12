/**
 * The redirect plane (ADR 0002, 0004): a web-standard handler that turns
 * `GET https://go.acme.com/{slug}` into a redirect, records the click without
 * waiting on the analytics sink, and serves deep-link association files,
 * password and link-preview pages.
 *
 * `handle(request, ctx?)` returns `null` when the request is not for a short
 * link (unknown host, reserved path, outside `basePath`, or an unknown slug on a
 * domain without `notFoundUrl`) so hosts can fall through to their own router;
 * `fetch` always answers (the 404 page instead of `null`).
 * Neither ever throws.
 *
 * Edge-safe: no optional dependencies; pass `ctx.waitUntil` on Workers /
 * Vercel so background writes outlive the response, and `ctx.ip` (the socket
 * address) where the runtime has one — the adapters do.
 *
 * Import from `@xtandard/links/redirect` (also re-exported by the root).
 *
 * @module redirect
 */

import type { AnalyticsSink } from "./analytics/contract.ts";
import { isBot, isPreviewBot } from "./clicks/bots.ts";
import { clientIp, edgeHeadersGeo, type GeoResolver } from "./clicks/geo.ts";
import {
  createClickIngestor,
  type ClickIngestor,
  type ClickIngestorOptions,
  type WaitUntil,
} from "./clicks/ingestor.ts";
import {
  dailySalt,
  optedOut,
  protectIp,
  visitorHash,
  type PrivacyOptions,
} from "./clicks/privacy.ts";
import {
  parseUserAgent as defaultParseUserAgent,
  type UserAgentParser,
} from "./clicks/useragent.ts";
import { createLinksCore, type LinksCore, type LinksCoreOptions } from "./core.ts";
import {
  deferredFingerprint,
  isPlayStoreUrl,
  wellKnownResponse,
  withInstallReferrer,
} from "./deeplinks.ts";
import { buildDestination, mergeUtm, referrerHost, utmFromQuery } from "./destination.ts";
import { newId } from "./id.ts";
import { sha256Hex, verifyPassword } from "./password.ts";
import { createResolver, type Resolver, type ResolverOptions } from "./resolver.ts";
import { evaluateRules, parseAcceptLanguage, type VisitorContext } from "./rules.ts";
import type { ClickEvent, Domain, GeoInfo, Link } from "./schema.ts";
import { basePathFor, normalizeBasePath, noteShortUrlBasePath } from "./short-urls.ts";

/** Per-request runtime context (edge runtimes). */
export interface RedirectContext {
  /** Keep background work (click flush, attribution writes) alive after responding. */
  waitUntil?: WaitUntil;
  /**
   * The connection's peer (socket) address, as the adapter reports it (`info.ip`
   * of a kit `ConnectionInfo`). The default `getIp` uses it when no forwarding
   * header is set; like any client IP it goes through `privacy.ip` before storage.
   */
  ip?: string;
}

/** Pages the handler renders itself. */
export type RedirectPage =
  | { kind: "not-found"; host: string; slug: string }
  | { kind: "expired"; link: Link }
  | { kind: "password"; link: Link; error?: boolean }
  | { kind: "preview"; link: Link; destination: string };

/** Options for {@link createRedirectHandler}. */
export interface RedirectHandlerOptions {
  /** A prebuilt core (share it with the admin panel). */
  core?: LinksCore;
  /** Storage, when no `core` is given. */
  storage?: LinksCoreOptions["storage"];
  /** Analytics sink, when no `core` is given (default: KV rollups). */
  analytics?: AnalyticsSink;
  /**
   * The domain links are looked up on when the request host is not a registered
   * domain (only under a prefix). Default: the core's `shortUrls.defaultDomain`.
   */
  defaultDomain?: string;
  /**
   * Path prefix to serve links under (`acme.com/l/{slug}`). Default: the core's
   * `shortUrls.basePath`, so set it once on `createLinksCore({ shortUrls })`; pass
   * it here only to override (`""` = root). A domain's own `basePath` wins for
   * that domain. Links are looked up on the request host when it is a registered
   * domain, else (only under a prefix) on the default domain.
   */
  basePath?: string;
  /**
   * Honour `X-Forwarded-Prefix` from a proxy that strips a path prefix before
   * forwarding (Traefik `StripPrefix`, nginx `proxy_pass …/`): the prefix is put
   * back in front of the request path before matching. Default `false`; enable
   * it only behind a proxy that sets or overwrites the header.
   */
  trustForwardedPrefix?: boolean;
  /** Resolver options, or a prebuilt resolver. */
  resolver?: ResolverOptions | Resolver;
  /** Ingestor options, a prebuilt ingestor, or `false` to record nothing. */
  ingestor?: Omit<ClickIngestorOptions, "sink"> | ClickIngestor | false;
  /** Geo resolver. Default: edge headers (Cloudflare, Vercel, CloudFront, Fastly). */
  geo?: GeoResolver;
  /** User-agent parser. Default: the built-in parser. */
  parseUserAgent?: UserAgentParser;
  /**
   * Client IP. Default: `CF-Connecting-IP` / `True-Client-IP` / `X-Real-IP` /
   * `Fly-Client-IP` / first `X-Forwarded-For`, else the socket address the
   * adapter passed (`ctx.ip`). Stored only as `privacy.ip` allows.
   */
  getIp?: (request: Request, socketIp?: string) => string | undefined;
  /** Request host. Default: `X-Forwarded-Host`, then the URL host. */
  getHost?: (request: Request) => string;
  privacy?: PrivacyOptions;
  /**
   * `"flag"` (default) records bot clicks with `bot: true`; `"drop"` records
   * nothing. A request with a missing or non-browser user agent (plain
   * `fetch`, `curl`, an HTTP library, a test client) counts as a bot, so with
   * `"drop"` its clicks are not recorded; the first such drop logs a one-time
   * `console.warn` hint.
   */
  bots?: "flag" | "drop";
  /** Conversion tracking: `enabled` turns it on for every link; `param` names the click-id parameter. */
  conversions?: { enabled?: boolean; param?: string };
  /** `Cache-Control` on redirects. Default `"private, no-store"` (every click counted). */
  cacheControl?: string;
  /** Fire-and-forget tap for every recorded click. */
  onClick?: (event: ClickEvent, link: Link) => void;
  /** Errors from enrichment, storage or taps. Default `console.warn`. */
  onError?: (error: unknown) => void;
  /** Render built-in pages yourself. Return `null` to use the default page. */
  renderPage?: (page: RedirectPage, request: Request) => Response | null | Promise<Response | null>;
}

/** The redirect handler. */
export interface RedirectHandler {
  /** Answer a short-link request, or `null` when it is not one. Never throws. */
  handle(request: Request, ctx?: RedirectContext): Promise<Response | null>;
  /** Like `handle`, but answers 404 instead of `null`. */
  fetch(request: Request, ctx?: RedirectContext): Promise<Response>;
  core: LinksCore;
  resolver: Resolver;
  /** `null` when recording is disabled. */
  ingestor: ClickIngestor | null;
  /** Flush pending clicks and counters, stop timers. */
  close(): Promise<void>;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string, status: number, extraHead = ""): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>${extraHead}<style>:root{color-scheme:light dark;--bg:#fafafa;--fg:#18181b;--muted:#71717a;--card:#fff;--line:#e4e4e7;--accent:#4d7c0f;--on-accent:#fff}@media (prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--card:#18181b;--line:#27272a;--accent:#a3e635;--on-accent:#0f1215}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;padding:16px}.card{width:100%;max-width:380px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px}h1{font-size:18px;margin:0 0 6px}p{color:var(--muted);margin:0 0 16px}input{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit;margin-bottom:10px}button{width:100%;padding:10px;border:0;border-radius:8px;background:var(--accent);color:var(--on-accent);font:inherit;font-weight:600;cursor:pointer}.err{color:#dc2626}</style></head><body><main class="card">${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
    },
  });
}

function defaultPage(p: RedirectPage): Response {
  switch (p.kind) {
    case "not-found":
      return page(
        "Link not found",
        `<h1>Link not found</h1><p>This short link does not exist.</p>`,
        404,
      );
    case "expired":
      return page(
        "Link expired",
        `<h1>Link expired</h1><p>This link is no longer available.</p>`,
        410,
      );
    case "password":
      return page(
        "Password required",
        `<h1>Password required</h1><p>This link is password protected.</p>${p.error ? `<p class="err">Incorrect password.</p>` : ""}<form method="post"><input type="password" name="password" placeholder="Password" autofocus required aria-label="Password"><button type="submit">Continue</button></form>`,
        p.error ? 401 : 200,
      );
    case "preview": {
      const pv = p.link.preview ?? {};
      const title = pv.title ?? p.link.title ?? p.destination;
      const meta = [
        `<meta property="og:title" content="${escapeHtml(title)}">`,
        pv.description
          ? `<meta property="og:description" content="${escapeHtml(pv.description)}">`
          : "",
        pv.image ? `<meta property="og:image" content="${escapeHtml(pv.image)}">` : "",
        `<meta property="og:url" content="${escapeHtml(p.destination)}">`,
        `<meta name="twitter:card" content="${pv.image ? "summary_large_image" : "summary"}">`,
        `<meta name="twitter:title" content="${escapeHtml(title)}">`,
        pv.description
          ? `<meta name="twitter:description" content="${escapeHtml(pv.description)}">`
          : "",
        pv.image ? `<meta name="twitter:image" content="${escapeHtml(pv.image)}">` : "",
        `<meta http-equiv="refresh" content="0;url=${escapeHtml(p.destination)}">`,
      ].join("");
      return page(
        title,
        `<h1>${escapeHtml(title)}</h1><p><a href="${escapeHtml(p.destination)}">Continue</a></p>`,
        200,
        meta,
      );
    }
  }
}

const PASSWORD_COOKIE = "xl_pw_";

/** Whether the visitor's connection is HTTPS (the URL's scheme, or a proxy's `X-Forwarded-Proto`). */
const isHttps = (request: Request, url: URL) =>
  url.protocol === "https:" ||
  request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https";

/** Path (on a short domain, under `basePath`) of the deferred deep-link claim endpoint. */
export const DEFERRED_CLAIM_PATH = "/_links/deferred/claim";

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

/** The unlock-cookie value for a password-protected link (derived from its stored hash). */
async function unlockToken(link: Link): Promise<string> {
  return (await sha256Hex(`${link.id}|${link.password?.hash ?? ""}`)).slice(0, 32);
}

function isExpiredByDate(link: Link, now: number): boolean {
  return link.expiresAt !== undefined && Date.parse(link.expiresAt) <= now;
}

/**
 * Create the redirect handler.
 *
 * @example
 * ```ts
 * import { createRedirectHandler } from "@xtandard/links";
 *
 * const redirects = createRedirectHandler({ core });
 * Bun.serve({ fetch: (req) => redirects.fetch(req) });
 * ```
 */
export function createRedirectHandler(options: RedirectHandlerOptions): RedirectHandler {
  const core =
    options.core ??
    createLinksCore({
      storage:
        options.storage ??
        (() => {
          throw new Error("createRedirectHandler needs `core` or `storage`.");
        })(),
      ...(options.analytics ? { analytics: options.analytics } : {}),
      ...(options.defaultDomain ? { defaultDomain: options.defaultDomain } : {}),
      ...(options.basePath !== undefined ? { shortUrls: { basePath: options.basePath } } : {}),
    });
  const onError =
    options.onError ?? ((e: unknown) => console.warn("[@xtandard/links] redirect:", e));
  const resolver =
    options.resolver && "resolve" in options.resolver
      ? options.resolver
      : createResolver(core, { onError, ...(options.resolver as ResolverOptions | undefined) });
  const ingestor: ClickIngestor | null =
    options.ingestor === false
      ? null
      : options.ingestor && "capture" in options.ingestor
        ? options.ingestor
        : createClickIngestor({ sink: core.analytics, ...options.ingestor });
  const geo = options.geo ?? edgeHeadersGeo();
  const parseUa = options.parseUserAgent ?? defaultParseUserAgent;
  const getIp = options.getIp ?? clientIp;
  const getHost =
    options.getHost ??
    ((request: Request) =>
      (request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? new URL(request.url).host)
        .replace(/:\d+$/, "")
        .toLowerCase());
  const privacy = options.privacy ?? {};
  const botPolicy = options.bots ?? "flag";
  // One-time hint: a click dropped as a bot only because the user agent is missing or not a
  // browser's is the surprising case (a test client, a plain fetch), not a named crawler.
  let hintedNonBrowserDrop = false;
  const hintNonBrowserDrop = (userAgent: string) => {
    // Named crawlers and unfurlers are bots even in non-strict mode: those drops are expected.
    if (hintedNonBrowserDrop || isBot(userAgent, { strict: false })) return;
    hintedNonBrowserDrop = true;
    console.warn(
      `[@xtandard/links] redirect: dropped a click from ${userAgent ? `a non-browser user agent ("${userAgent.slice(0, 60)}")` : "a request with no user agent"}: with bots: "drop", a missing or non-browser user agent counts as a bot and its clicks are not recorded. Send a browser User-Agent (in tests: clickRequest() or USER_AGENTS from @xtandard/links/testing). Logged once.`,
    );
  };
  const clickIdParam = options.conversions?.param ?? "xl_id";
  const conversionsEverywhere = options.conversions?.enabled ?? false;
  const cacheControl = options.cacheControl ?? "private, no-store";
  // The shared prefix: this handler's override, else the core's `shortUrls.basePath`.
  const basePath =
    options.basePath !== undefined ? normalizeBasePath(options.basePath) : core.shortUrls.basePath;
  const defaultDomain = options.defaultDomain?.toLowerCase() ?? core.shortUrls.defaultDomain;
  const trustForwardedPrefix = options.trustForwardedPrefix ?? false;
  noteShortUrlBasePath(core, "redirect", basePath);
  /** The prefix links on `domain` are served under (its own, else the shared one). */
  const prefixOf = (domain: Domain | null) => basePathFor({ basePath }, domain);

  const render = async (p: RedirectPage, request: Request): Promise<Response> => {
    if (options.renderPage) {
      try {
        const custom = await options.renderPage(p, request);
        if (custom) return custom;
      } catch (error) {
        onError(error);
      }
    }
    return defaultPage(p);
  };

  const redirect = (location: string, status = 302, link?: Link): Response =>
    new Response(null, {
      status,
      headers: {
        location,
        "cache-control": cacheControl,
        ...(link?.indexable ? {} : { "x-robots-tag": "noindex" }),
        "referrer-policy": "no-referrer-when-downgrade",
      },
    });

  const background = (ctx: RedirectContext | undefined, work: Promise<unknown>) => {
    const guarded = work.catch(onError);
    ctx?.waitUntil?.(guarded);
  };

  async function safeGeo(request: Request, ip: string | undefined): Promise<GeoInfo> {
    try {
      return (await geo(request, ip)) ?? {};
    } catch (error) {
      onError(error);
      return {};
    }
  }

  /**
   * `POST /_links/deferred/claim` — the app's first-open call (ADR 0008). Body
   * `{ clickId?, platform?: "ios" | "android" }`: exact match by click id (install
   * referrer / pasteboard), otherwise a probabilistic match on the request's
   * fingerprint (IP + platform; `platform` overrides the user-agent guess).
   */
  async function claimDeferred(request: Request, socketIp?: string): Promise<Response> {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    let clickId: string | undefined;
    let platform: string | undefined;
    try {
      const text = await request.text();
      const body = text ? (JSON.parse(text) as { clickId?: unknown; platform?: unknown }) : {};
      if (typeof body.clickId === "string" && body.clickId) clickId = body.clickId;
      if (body.platform === "ios" || body.platform === "android") platform = body.platform;
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    // Native HTTP clients (okhttp, CFNetwork) often send user agents without an OS name;
    // the app may state its platform explicitly.
    const ua = parseUa(request.headers.get("user-agent") ?? "");
    if (platform) ua.os = platform;
    const fingerprint = clickId
      ? undefined
      : await deferredFingerprint({
          ip: getIp(request, socketIp),
          os: ua.os,
          salt: dailySalt(privacy.salt, core.now()),
        });
    const claimed = await core.claimDeferred({
      ...(clickId ? { clickId } : {}),
      ...(fingerprint ? { fingerprint } : {}),
    });
    if (!claimed) return json({ matched: false }, 404);
    const { handoff, matchType } = claimed;
    return json({
      matched: true,
      matchType,
      clickId: handoff.clickId,
      linkId: handoff.linkId,
      path: handoff.path,
      url: handoff.url,
    });
  }

  async function handle(request: Request, rawCtx?: RedirectContext): Promise<Response | null> {
    // Call waitUntil as a method: a Workers ExecutionContext throws "Illegal invocation"
    // when its waitUntil is detached from the object.
    const ctx: RedirectContext | undefined = rawCtx?.waitUntil
      ? { ...rawCtx, waitUntil: (p) => rawCtx.waitUntil?.(p) }
      : rawCtx;
    let resolvedLink: Link | null = null;
    try {
      const method = request.method.toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "POST") return null;
      const url = new URL(request.url);
      // The public path: a stripping proxy's `X-Forwarded-Prefix` goes back in front (opt-in).
      const forwarded = trustForwardedPrefix
        ? normalizeBasePath(request.headers.get("x-forwarded-prefix")?.split(",")[0])
        : "";
      const publicPath = forwarded + url.pathname;
      const host = getHost(request);
      const domain: Domain | null = await resolver.domain(host);

      // Deep-link association files live at the root of a registered domain, whatever its prefix.
      if (domain && url.pathname.startsWith("/.well-known/") && method !== "POST") {
        const file = wellKnownResponse(domain, url.pathname);
        if (file) return file;
      }

      // Which domain and prefix: the request host's when it is registered; otherwise the
      // default domain's, but only under a prefix (`acme.com/l/x` served on any host).
      let lookupDomain = domain;
      let prefix: string;
      if (domain) {
        prefix = prefixOf(domain);
      } else {
        if (!defaultDomain) return null; // not one of our hosts
        lookupDomain = await resolver.domain(defaultDomain);
        prefix = prefixOf(lookupDomain);
        if (!prefix) return null; // not one of our hosts
      }
      const lookupHost = lookupDomain?.hostname ?? defaultDomain ?? host;
      let pathname = publicPath;
      if (prefix) {
        if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return null;
        pathname = pathname.slice(prefix.length) || "/";
      }

      if (pathname.startsWith("/.well-known/")) {
        if (method === "POST" || !domain) return null;
        return wellKnownResponse(domain, pathname);
      }

      if (pathname === DEFERRED_CLAIM_PATH) {
        return method === "POST" ? claimDeferred(request, ctx?.ip) : null;
      }

      let slug: string;
      try {
        slug = decodeURIComponent(pathname).replace(/^\/+|\/+$/g, "");
      } catch {
        return render({ kind: "not-found", host: lookupHost, slug: pathname }, request);
      }
      if (slug === "") {
        if (method === "POST") return null;
        return lookupDomain?.rootUrl ? redirect(lookupDomain.rootUrl) : null;
      }
      const first = (slug.split("/")[0] ?? "").toLowerCase();
      if (core.reservedSlugs.some((r) => r.toLowerCase() === first)) return null;

      const { link } = await resolver.resolve(lookupHost, slug);
      if (!link || link.disabled) {
        if (method === "POST") return null;
        if (lookupDomain?.notFoundUrl) return redirect(lookupDomain.notFoundUrl);
        // Not a link: fall through so a host sharing this domain keeps its own routes.
        // `fetch()` renders the 404 page instead.
        return null;
      }
      resolvedLink = link;
      const now = core.now();

      // Expiry: by date (exact) or by click budget (approximate counter).
      let expired = isExpiredByDate(link, now);
      if (!expired && link.maxClicks !== undefined) {
        expired = (await core.getClickCount(link.tenant, link.id)) >= link.maxClicks;
      }
      if (expired) {
        if (method === "POST") return null;
        return link.expiredUrl
          ? redirect(link.expiredUrl, 302, link)
          : render({ kind: "expired", link }, request);
      }

      // Password gate.
      if (link.password) {
        const token = await unlockToken(link);
        const cookieName = `${PASSWORD_COOKIE}${link.id}`;
        if (method === "POST") {
          const form = await request.formData().catch(() => null);
          const candidate = form?.get("password");
          if (typeof candidate === "string" && (await verifyPassword(candidate, link.password))) {
            return new Response(null, {
              status: 303,
              headers: {
                location: publicPath + url.search,
                "set-cookie": `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600${isHttps(request, url) ? "; Secure" : ""}`,
                "cache-control": "private, no-store",
              },
            });
          }
          return render({ kind: "password", link, error: true }, request);
        }
        if (readCookie(request, cookieName) !== token) {
          return render({ kind: "password", link }, request);
        }
      } else if (method === "POST") {
        return null;
      }

      // Visitor context.
      const userAgent = request.headers.get("user-agent") ?? "";
      const ua = parseUa(userAgent);
      const ip = getIp(request, ctx?.ip);
      const geoInfo = await safeGeo(request, ip);
      const query = url.searchParams;
      const referrer = request.headers.get("referer") ?? query.get("ref") ?? undefined;
      const visitorCtx: VisitorContext = {
        device: ua.device,
        os: ua.os,
        browser: ua.browser,
        ...(geoInfo.country ? { country: geoInfo.country } : {}),
        ...(geoInfo.continent ? { continent: geoInfo.continent } : {}),
        languages: parseAcceptLanguage(request.headers.get("accept-language")),
        referrerHost: referrerHost(referrer),
        qr: query.get("qr") === "1",
        query,
        now,
      };
      const visitor = await visitorHash({ ip, userAgent, tenant: link.tenant }, privacy, now);
      const clickId = newId("clk", now);

      // Destination: platform stores first, then rules, then the default.
      let target = link.url;
      let ruleId: string | undefined;
      let variant: string | undefined;
      if (ua.os === "ios" && link.ios) target = link.ios;
      else if (ua.os === "android" && link.android) target = link.android;
      else {
        let match = null;
        try {
          match = evaluateRules(link.rules, visitorCtx, `${visitor ?? clickId}:${link.id}`);
        } catch (error) {
          onError(error);
        }
        if (match) {
          target = match.url;
          ruleId = match.ruleId;
          variant = match.variant;
        }
      }
      const trackConversions = link.trackConversions ?? conversionsEverywhere;
      let destination = buildDestination({
        url: target,
        ...(link.utm ? { utm: link.utm } : {}),
        ...(link.passQuery === false ? {} : { passQuery: query }),
        ...(trackConversions ? { clickId, clickIdParam } : {}),
      });
      // The web destination (rules applied, no store override) is what a deferred deep link
      // hands to the app; `destination` is where this visitor is sent right now.
      const webDestination =
        target === link.ios || target === link.android
          ? buildDestination({
              url: link.url,
              ...(link.utm ? { utm: link.utm } : {}),
              ...(trackConversions ? { clickId, clickIdParam } : {}),
            })
          : destination;
      if (isPlayStoreUrl(destination)) {
        destination = withInstallReferrer(destination, clickId, clickIdParam);
      }

      const preview = isPreviewBot(userAgent);
      const sink = ingestor;
      const record = method === "GET" && !(privacy.respectDoNotTrack && optedOut(request));
      if (sink && record && ua.bot && botPolicy === "drop") hintNonBrowserDrop(userAgent);
      if (sink && record && !(ua.bot && botPolicy === "drop")) {
        background(
          ctx,
          (async () => {
            const protectedIp = await protectIp(ip, privacy, now);
            const utm = mergeUtm(utmFromQuery(query), link.utm);
            const event: ClickEvent = {
              type: "click",
              id: clickId,
              at: new Date(now).toISOString(),
              tenant: link.tenant,
              linkId: link.id,
              domain: link.domain,
              slug: link.slug,
              destination,
              device: ua.device,
              os: ua.os,
              browser: ua.browser,
              referrerHost: visitorCtx.referrerHost,
              bot: ua.bot,
              qr: visitorCtx.qr,
              ...(ruleId ? { ruleId } : {}),
              ...(variant ? { variant } : {}),
              ...(geoInfo.country ? { country: geoInfo.country } : {}),
              ...(geoInfo.continent ? { continent: geoInfo.continent } : {}),
              ...(geoInfo.region ? { region: geoInfo.region } : {}),
              ...(geoInfo.city ? { city: geoInfo.city } : {}),
              ...(visitorCtx.languages[0] ? { language: visitorCtx.languages[0] } : {}),
              ...(referrer ? { referrer } : {}),
              ...(protectedIp ? { ip: protectedIp } : {}),
              ...(visitor ? { visitor } : {}),
              ...(privacy.userAgent ? { userAgent } : {}),
              ...(utm ? { utm } : {}),
            };
            sink.capture(event, ctx?.waitUntil ? { waitUntil: ctx.waitUntil } : undefined);
            if (!ua.bot) core.countClick(link.tenant, link.id);
            if (options.onClick) {
              try {
                options.onClick(event, link);
              } catch (error) {
                onError(error);
              }
            }
            const writes: Promise<unknown>[] = [];
            if (!ua.bot && trackConversions) {
              writes.push(
                core.recordClickRef({
                  clickId,
                  tenant: link.tenant,
                  linkId: link.id,
                  domain: link.domain,
                  slug: link.slug,
                  at: event.at,
                  device: event.device,
                  os: event.os,
                  browser: event.browser,
                  referrerHost: event.referrerHost,
                  qr: event.qr,
                  ...(event.country ? { country: event.country } : {}),
                  ...(event.continent ? { continent: event.continent } : {}),
                  ...(event.city ? { city: event.city } : {}),
                  ...(event.variant ? { variant: event.variant } : {}),
                  ...(event.utm ? { utm: event.utm } : {}),
                }),
              );
            }
            if (!ua.bot && link.deepLink?.deferred && (ua.os === "ios" || ua.os === "android")) {
              const fingerprint = await deferredFingerprint({
                ip,
                os: ua.os,
                salt: dailySalt(privacy.salt, now),
              });
              writes.push(
                core.saveDeferred(
                  {
                    clickId,
                    tenant: link.tenant,
                    linkId: link.id,
                    path: link.deepLink.path ?? "/",
                    url: webDestination,
                    os: ua.os,
                    at: event.at,
                    expiresAt: new Date(now + core.deferredTtlMs).toISOString(),
                  },
                  fingerprint,
                ),
              );
            }
            await Promise.all(writes);
            // On edge runtimes timers do not outlive the request: flush counters with it.
            if (ctx?.waitUntil) await core.flushCounters();
          })(),
        );
      }

      if (preview && link.preview) {
        return render({ kind: "preview", link, destination }, request);
      }
      return redirect(destination, link.redirectStatus ?? 302, link);
    } catch (error) {
      onError(error);
      // Degrade: a resolved link still redirects to its default destination.
      if (resolvedLink && !resolvedLink.password)
        return redirect(resolvedLink.url, 302, resolvedLink);
      return null;
    }
  }

  return {
    handle,
    async fetch(request, ctx) {
      const response = await handle(request, ctx);
      if (response) return response;
      let host = "";
      try {
        host = getHost(request);
      } catch {
        // ignore
      }
      return render(
        { kind: "not-found", host, slug: new URL(request.url).pathname.slice(1) },
        request,
      );
    },
    core,
    resolver,
    ingestor,
    async close() {
      resolver.close();
      await ingestor?.flush();
      await core.flushCounters();
    },
  };
}
