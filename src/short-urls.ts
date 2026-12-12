/**
 * The short-URL shape (`https://{domain}{prefix}/{slug}`) as one config that the
 * redirect handler and the admin panel both read from the core, so it is set once.
 * Edge-safe: no dependencies.
 *
 * @module
 */

import type { Domain, Link } from "./schema.ts";

/** A domain registered on first use: a hostname, or a domain record without timestamps. */
export type DomainSeed = string | Omit<Domain, "createdAt" | "updatedAt">;

/**
 * Where short links live, for `createLinksCore({ shortUrls })`. The redirect
 * handler matches requests with it and the panel builds the short URLs it shows,
 * copies and encodes in QR codes from it; both read it from the shared core.
 */
export interface ShortUrlsOptions {
  /**
   * Path prefix short links are served under (`"/l"` → `acme.com/l/{slug}`).
   * Default `""`: links at the root of their domain. A domain's own `basePath`
   * overrides it for that domain.
   */
  basePath?: string;
  /**
   * The shared default domain: registered on first use, used when a link names
   * no domain, and (with a prefix) the domain links are looked up on when a
   * request comes in on a host that is not a registered domain. Same as the
   * core's top-level `defaultDomain`.
   */
  defaultDomain?: string;
  /**
   * More domains registered on first use (existing records are left alone):
   * `"promo.acme.com"`, or `{ hostname, tenant?, basePath?, … }` for a tenant's
   * own domain or a domain with its own prefix.
   */
  domains?: readonly DomainSeed[];
  /**
   * Scheme of built short URLs. Default `"https:"`, except `"http:"` for
   * `localhost`, `*.localhost` and IP-literal hosts (local development).
   */
  protocol?: "http:" | "https:";
  /**
   * The public origin of short URLs when it is not `{protocol}//{domain}`: a dev
   * server's port (`"http://localhost:3000"`), or the public origin of a proxy in
   * front of an internal host. A string applies to links on the default domain; a
   * function gets each link's domain and returns its origin, or `undefined` for
   * the usual one. The prefix still follows: `{origin}{basePath}/{slug}`.
   */
  origin?: string | ((domain: string) => string | undefined);
}

/** The resolved {@link ShortUrlsOptions}, as `core.shortUrls` exposes them. */
export interface ShortUrlsConfig {
  /** Normalized shared prefix: `""` or `"/l"`. */
  readonly basePath: string;
  /** Lowercase default domain, when one is set. */
  readonly defaultDomain?: string;
  /** Forced scheme, when one is set. */
  readonly protocol?: "http:" | "https:";
  /** The origin override for a domain's short URLs, when one is set ({@link ShortUrlsOptions.origin}). */
  readonly origin?: (domain: string) => string | undefined;
}

// Segments of URL-safe characters, no `.` / `..` segments; "" or "/" = root.
const BASE_PATH_REGEX = /^\/*(?:(?!\.{1,2}(?:\/|$))[A-Za-z0-9\-_.~]+\/*)*$/;

/** Whether `path` is a usable prefix (`"/l"`, `"go/"`, `""`): URL-safe segments, no dot segments. */
export function isValidBasePath(path: string): boolean {
  return BASE_PATH_REGEX.test(path.trim());
}

/** A path prefix as stored and compared: `""` (root) or `"/a/b"` (leading slash, no trailing). */
export function normalizeBasePath(path: string | null | undefined): string {
  const trimmed = (path ?? "").trim().replace(/^\/+|\/+$/g, "");
  return trimmed ? `/${trimmed}` : "";
}

/**
 * The prefix links on `domain` are served under: the domain's own `basePath`
 * when it sets one (`""` included: an explicit root), else the shared one.
 */
export function basePathFor(
  config: Pick<ShortUrlsConfig, "basePath">,
  domain?: Pick<Domain, "basePath"> | null,
): string {
  return domain?.basePath !== undefined && domain.basePath !== null
    ? normalizeBasePath(domain.basePath)
    : config.basePath;
}

const isLocalHost = (host: string) =>
  host === "localhost" ||
  host.endsWith(".localhost") ||
  /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
  host.startsWith("[");

/** Build `{protocol}//{domain}{basePath}/{slug}` (slug segments URL-encoded). */
export function buildShortUrl(
  link: Pick<Link, "domain" | "slug">,
  options: { basePath?: string; protocol?: "http:" | "https:"; origin?: string } = {},
): string {
  const host = link.domain.replace(/:\d+$/, "");
  const protocol = options.protocol ?? (isLocalHost(host) ? "http:" : "https:");
  const path = link.slug
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  const origin = options.origin?.replace(/\/+$/, "") ?? `${protocol}//${link.domain}`;
  return `${origin}${normalizeBasePath(options.basePath)}/${path}`;
}

/** An origin as configured: `http(s)://host[:port]`, nothing after it. */
function checkOrigin(origin: string, where: string): string {
  let url: URL | undefined;
  try {
    url = new URL(origin);
  } catch {
    url = undefined;
  }
  if (
    !url ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${where} ("${origin}") must be an origin such as "https://go.acme.com".`);
  }
  return url.origin;
}

/** Resolve {@link ShortUrlsOptions} (plus the core's top-level `defaultDomain`). */
export function resolveShortUrls(
  options: ShortUrlsOptions | undefined,
  topLevelDefaultDomain: string | undefined,
): ShortUrlsConfig {
  const nested = options?.defaultDomain?.toLowerCase();
  const top = topLevelDefaultDomain?.toLowerCase();
  if (nested && top && nested !== top) {
    throw new Error(
      `createLinksCore: defaultDomain ("${top}") and shortUrls.defaultDomain ("${nested}") disagree; set one.`,
    );
  }
  const defaultDomain = nested ?? top;
  if (options?.basePath !== undefined && !isValidBasePath(options.basePath)) {
    throw new Error(
      `createLinksCore: shortUrls.basePath ("${options.basePath}") must be a path prefix such as "/l".`,
    );
  }
  const originOption = options?.origin;
  let origin: ((domain: string) => string | undefined) | undefined;
  if (typeof originOption === "string") {
    if (!defaultDomain) {
      throw new Error(
        "createLinksCore: shortUrls.origin as a string applies to the default domain; set defaultDomain (or pass a function).",
      );
    }
    const fixed = checkOrigin(originOption, "createLinksCore: shortUrls.origin");
    origin = (domain) => (domain.toLowerCase() === defaultDomain ? fixed : undefined);
  } else if (typeof originOption === "function") {
    origin = (domain) => {
      const value = originOption(domain);
      return value === undefined ? undefined : checkOrigin(value, "shortUrls.origin()");
    };
  }
  return Object.freeze({
    basePath: normalizeBasePath(options?.basePath),
    ...(defaultDomain ? { defaultDomain } : {}),
    ...(options?.protocol ? { protocol: options.protocol } : {}),
    ...(origin ? { origin } : {}),
  });
}

// ------------------------------------------------------------ consistency check

interface Mounts {
  redirect: Set<string>;
  panel: Set<string>;
  warned: Set<string>;
  scheduled: boolean;
}

const mounts = new WeakMap<object, Mounts>();

const isProduction = () =>
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.NODE_ENV === "production";

/**
 * Record the shared prefix a redirect handler serves, or a panel shows, for a
 * core. Once the current synchronous setup has finished, a panel whose prefix
 * no redirect handler on the same core serves logs a one-time warning (outside
 * `NODE_ENV=production`): its dashboard would show and copy URLs that 404.
 *
 * @internal
 */
export function noteShortUrlBasePath(
  core: object,
  role: "redirect" | "panel",
  basePath: string,
  warn: (message: string) => void = console.warn,
): void {
  let m = mounts.get(core);
  if (!m) {
    m = { redirect: new Set(), panel: new Set(), warned: new Set(), scheduled: false };
    mounts.set(core, m);
  }
  m[role].add(basePath);
  if (m.scheduled) return;
  m.scheduled = true;
  const state = m;
  queueMicrotask(() => {
    state.scheduled = false;
    if (state.redirect.size === 0 || isProduction()) return;
    for (const p of state.panel) {
      if (state.redirect.has(p) || state.warned.has(p)) continue;
      state.warned.add(p);
      const served = [...state.redirect].map((r) => `"${r || "/"}"`).join(", ");
      warn(
        `[@xtandard/links] short URLs: the panel shows links under "${p || "/"}" but the redirect handler on the same core serves ${served}. Set the prefix once with createLinksCore({ shortUrls: { basePath } }) and drop the per-adapter basePath / shortUrlBasePath overrides.`,
      );
    }
  });
}
