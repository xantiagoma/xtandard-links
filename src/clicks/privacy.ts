/**
 * Privacy modes for click capture (ADR 0007): what happens to the client IP
 * and whether a daily-salted visitor hash is computed. The IP helpers are
 * `@xtandard/kit/server/request-meta`'s (shared with `@xtandard/events`).
 *
 * @module
 */

import { dailySalt, protectIp as kitProtectIp, sha256Hex } from "@xtandard/kit/server/request-meta";

export { dailySalt, optedOut, truncateIp } from "@xtandard/kit/server/request-meta";

/** Privacy options. Defaults are the most private useful setting. */
export interface PrivacyOptions {
  /**
   * What to store of the client IP: `"drop"` (default) stores nothing,
   * `"truncate"` zeroes the last IPv4 octet / last 80 IPv6 bits, `"hash"` stores a
   * daily-salted SHA-256, `"full"` stores it as-is.
   */
  ip?: "drop" | "truncate" | "hash" | "full";
  /**
   * `"daily-hash"` (default) derives a visitor id from IP + user agent + tenant +
   * a salt rotating daily, so uniques are countable per day without storing IPs.
   * `"none"` disables it.
   */
  visitor?: "daily-hash" | "none";
  /** Store the raw user agent on click events. Default `false`. */
  userAgent?: boolean;
  /** Skip recording clicks from browsers sending `DNT: 1` / `Sec-GPC: 1`. Default `false`. */
  respectDoNotTrack?: boolean;
  /** Secret mixed into the daily salt. Default: a per-process random value. */
  salt?: string;
}

/** Apply the IP privacy mode (`options.ip`, default `"drop"`). */
export function protectIp(
  ip: string | undefined,
  options: PrivacyOptions,
  at: number,
): Promise<string | undefined> {
  return kitProtectIp(ip, options.ip ?? "drop", { salt: options.salt }, at);
}

/** Compute the daily visitor hash, or `undefined` when disabled or no IP. */
export async function visitorHash(
  input: { ip: string | undefined; userAgent: string; tenant: string },
  options: PrivacyOptions,
  at: number,
): Promise<string | undefined> {
  if ((options.visitor ?? "daily-hash") === "none") return undefined;
  if (!input.ip) return undefined;
  const digest = await sha256Hex(
    `${dailySalt(options.salt, at)}|v|${input.tenant}|${input.ip}|${input.userAgent}`,
  );
  return digest.slice(0, 24);
}
