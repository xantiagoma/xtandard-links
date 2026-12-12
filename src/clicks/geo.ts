/**
 * Geo resolution port (ADR 0007). Built-ins read the headers edge platforms
 * already attach to every request — no IP database needed. For self-hosted
 * setups, wrap any lookup (e.g. MaxMind via the `maxmind` package) in a
 * {@link GeoResolver} function.
 *
 * Reading and cleaning the headers (and Workers' `request.cf`) is
 * `@xtandard/kit/server/request-meta`'s (shared with `@xtandard/events`);
 * the continent table and {@link normalizeGeo} are links'.
 *
 * @module
 */

import {
  CLOUDFLARE_GEO_HEADERS,
  clientIp as kitClientIp,
  FASTLY_GEO_HEADERS,
  normalizeIp,
  readCloudflareGeo,
  readGeoHeaders,
  VERCEL_GEO_HEADERS,
  type HeaderGeoOptions,
} from "@xtandard/kit/server/request-meta";
import type { GeoInfo } from "../schema.ts";

export type { HeaderGeoOptions };

/** Resolve geo information for a request. May be async; must not throw (errors are caught). */
export type GeoResolver = (request: Request, ip: string | undefined) => GeoInfo | Promise<GeoInfo>;

const COUNTRY_TO_CONTINENT: Record<string, string> = {};
// Compact continent table: continent code → space-separated ISO alpha-2 codes.
const CONTINENTS: Record<string, string> = {
  AF: "AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TG TN TZ UG YT ZA ZM ZW",
  AN: "AQ BV GS HM TF",
  AS: "AE AF AM AZ BD BH BN BT CC CN CX GE HK ID IL IN IO IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TR TW UZ VN YE",
  EU: "AD AL AT AX BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK",
  NA: "AG AI AW BB BL BM BQ BS BZ CA CR CU CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS MX NI PA PM PR SV SX TC TT US VC VG VI",
  OC: "AS AU CK FJ FM GU KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV UM VU WF WS",
  SA: "AR BO BR CL CO EC FK GF GY PE PY SR UY VE",
};
for (const [continent, list] of Object.entries(CONTINENTS)) {
  for (const cc of list.split(" ")) COUNTRY_TO_CONTINENT[cc] = continent;
}

/** Continent code for an ISO alpha-2 country, if known. */
export function continentOf(country: string | undefined): string | undefined {
  return country ? COUNTRY_TO_CONTINENT[country.toUpperCase()] : undefined;
}

/** Fill `continent` from `country` when missing and uppercase codes. */
export function normalizeGeo(geo: GeoInfo): GeoInfo {
  const out: GeoInfo = { ...geo };
  if (out.country) out.country = out.country.toUpperCase();
  if (out.continent) out.continent = out.continent.toUpperCase();
  else if (out.country) {
    const c = continentOf(out.country);
    if (c) out.continent = c;
  }
  return out;
}

/** Read geo from arbitrary request headers (any CDN or proxy that sets them). */
export function headerGeo(names: HeaderGeoOptions): GeoResolver {
  return (request) => normalizeGeo(readGeoHeaders(request, names));
}

/**
 * Cloudflare: `request.cf` (Workers) with a `CF-IPCountry` header fallback
 * (any Cloudflare-proxied origin with IP geolocation enabled).
 */
export function cloudflareGeo(): GeoResolver {
  const fromHeaders = headerGeo(CLOUDFLARE_GEO_HEADERS);
  return (request, ip) => {
    const cf = readCloudflareGeo(request);
    return cf.country ? normalizeGeo(cf) : fromHeaders(request, ip);
  };
}

/** Vercel: `x-vercel-ip-*` headers. */
export function vercelGeo(): GeoResolver {
  return headerGeo(VERCEL_GEO_HEADERS);
}

/** Fastly / CloudFront / generic proxies: tries the common country headers. */
export function edgeHeadersGeo(): GeoResolver {
  const resolvers = [
    cloudflareGeo(),
    vercelGeo(),
    headerGeo({
      country: "cloudfront-viewer-country",
      city: "cloudfront-viewer-city",
      region: "cloudfront-viewer-country-region",
    }),
    headerGeo(FASTLY_GEO_HEADERS),
    headerGeo({ country: "x-country-code", city: "x-city", region: "x-region" }),
  ];
  return async (request, ip) => {
    for (const resolve of resolvers) {
      const geo = await resolve(request, ip);
      if (geo.country) return geo;
    }
    return {};
  };
}

/**
 * Best-effort client IP: `CF-Connecting-IP`, `True-Client-IP`, `X-Real-IP`,
 * `Fly-Client-IP`, then the first `X-Forwarded-For` entry; when none is set,
 * `socketIp` — the connection's peer address, as the adapter reports it
 * (normalized: `::ffff:1.2.3.4` → `1.2.3.4`). Only trust the headers behind a
 * proxy that sets them; pass `getIp` to the redirect handler otherwise. (The
 * kit's `clientIp` with `trustProxy: true`.)
 */
export function clientIp(request: Request, socketIp?: string): string | undefined {
  return kitClientIp(request, {
    trustProxy: true,
    socketIp: socketIp ? normalizeIp(socketIp) : undefined,
  });
}
