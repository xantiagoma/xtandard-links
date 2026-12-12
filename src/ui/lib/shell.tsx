/**
 * Shell context: the resolved `/config`, the active tenant and what the
 * current principal may do. Views read it instead of prop-drilling.
 *
 * @module
 */

import * as React from "react";
import type { LinksConfig } from "../types.ts";
import { buildShortUrl } from "./format.ts";

/** Mutating actions (blocked in readonly mode). */
const MUTATING = new Set([
  "link:create",
  "link:update",
  "link:delete",
  "link:import",
  "domain:create",
  "domain:update",
  "domain:delete",
  "tenant:update",
  "tenant:delete",
]);

export interface Shell {
  config: LinksConfig;
  /** Active tenant ("" until tenants load). */
  tenant: string;
  /** Analytics viewer-token chrome (ADR 0009). */
  viewer: boolean;
  /** Whether the principal may perform `action` (viewer grants + readonly). */
  can: (action: string) => boolean;
  /** In-app navigation (keeps the tenant, honours the unsaved-changes guard). */
  go: (path: string) => void;
  /**
   * A link's public short URL, for display, copy and share: the embed's
   * `shortUrlBase` when set, else the server's `link.shortUrl`, else built from
   * `link.basePath` (a draft's domain prefix) or the config's shared prefix.
   * Works for drafts and events too.
   */
  shortUrl: (link: ShortUrlSource) => string;
  /** The path prefix of a link's short URL (`"/l"`, or `""`), for `host{prefix}/slug` labels. */
  prefixOf: (link: ShortUrlSource) => string;
  /**
   * The host of a link's short URL, for labels: the link's domain, or the host of
   * the server's `shortUrl` when an origin override changes it (`localhost:3000`).
   */
  hostOf: (link: ShortUrlSource) => string;
  /** The embed's `shortUrlBase` (normalized) when set, so server-built QR codes match it. */
  shortUrlBase?: string;
}

/** What the short-URL helpers need: a link, a draft or an event. */
export interface ShortUrlSource {
  domain: string;
  slug: string;
  /** The server-built short URL (API links). */
  shortUrl?: string;
  /** The link's domain prefix, when known (drafts: from the selected domain record). */
  basePath?: string;
}

const normalizePrefix = (path: string | undefined) => {
  const trimmed = (path ?? "").replace(/^\/+|\/+$/g, "");
  return trimmed ? `/${trimmed}` : "";
};

/** The config's shared short-link prefix (`shortUrlBasePath`, or the older `redirectBasePath`). */
export function configPrefix(
  config: Pick<LinksConfig, "shortUrlBasePath" | "redirectBasePath">,
): string {
  return normalizePrefix(config.shortUrlBasePath ?? config.redirectBasePath);
}

/** The prefix inside a server-built short URL (`https://go.acme.com/l/x` → `"/l"`), if it parses. */
function prefixInUrl(link: ShortUrlSource & { shortUrl: string }): string | undefined {
  try {
    const path = new URL(link.shortUrl).pathname;
    const tail = `/${link.slug
      .split("/")
      .map((s) => encodeURIComponent(s))
      .join("/")}`;
    return path.endsWith(tail) ? path.slice(0, -tail.length) : undefined;
  } catch {
    return undefined;
  }
}

/** The shell's {@link Shell.hostOf} for an optional embed override. */
export function hostResolver(shortUrlBase?: string): Shell["hostOf"] {
  return (link) => {
    if (shortUrlBase !== undefined || !link.shortUrl) return link.domain;
    try {
      return new URL(link.shortUrl).host || link.domain;
    } catch {
      return link.domain;
    }
  };
}

/** The shell's {@link Shell.prefixOf} for a config and an optional embed override. */
export function prefixResolver(
  config: Pick<LinksConfig, "shortUrlBasePath" | "redirectBasePath">,
  shortUrlBase?: string,
): Shell["prefixOf"] {
  return (link) => {
    if (shortUrlBase !== undefined) return normalizePrefix(shortUrlBase);
    const fromUrl = link.shortUrl ? prefixInUrl({ ...link, shortUrl: link.shortUrl }) : undefined;
    return (
      fromUrl ??
      (link.basePath !== undefined ? normalizePrefix(link.basePath) : configPrefix(config))
    );
  };
}

/** The shell's {@link Shell.shortUrl} for a config and an optional embed override. */
export function shortUrlResolver(
  config: Pick<LinksConfig, "shortUrlBasePath" | "redirectBasePath">,
  shortUrlBase?: string,
): Shell["shortUrl"] {
  return (link) =>
    shortUrlBase !== undefined
      ? buildShortUrl(link, shortUrlBase)
      : (link.shortUrl ??
        buildShortUrl(link, link.basePath !== undefined ? link.basePath : configPrefix(config)));
}

/** Permission check shared by the shell and tests. */
export function canPerform(
  config: Pick<LinksConfig, "readonly" | "viewer" | "allow">,
  action: string,
): boolean {
  if (config.readonly && MUTATING.has(action)) return false;
  if (!config.viewer) return true;
  return (config.allow ?? ["analytics:read", "link:read"]).includes(action);
}

export const ShellContext = React.createContext<Shell | null>(null);

export function useShell(): Shell {
  const ctx = React.useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used within the links App");
  return ctx;
}
