/**
 * Every short-URL shape (docs/SHORT_URLS.md) as a working setup. Each shape is set
 * once on the core; the panel (`createFetchHandler`) and the redirect handler share
 * that core and take no per-adapter options. For each one the script creates a link
 * through the panel API, prints the `shortUrl` the dashboard shows, copies and puts
 * in QR codes, then requests that URL from the redirect handler and checks the 302.
 *
 *   bun run src/index.ts
 */
import {
  createFetchHandler,
  createLinksCore,
  createRedirectHandler,
  DEFAULT_RESERVED_SLUGS,
  type LinksCoreOptions,
  type RedirectHandlerOptions,
} from "@xtandard/links";
import { createMemoryStorage } from "@xtandard/links/storage/memory";
import { clickRequest } from "@xtandard/links/testing";

interface Shape {
  name: string;
  /** Set once, on the core. */
  core: Omit<LinksCoreOptions, "storage">;
  /** Only for deployment concerns of the redirect side (proxies). */
  redirect?: Partial<RedirectHandlerOptions>;
  links: {
    body: Record<string, unknown>;
    expect: string;
    request?: { url: string; headers?: Record<string, string> };
  }[];
}

const SHAPES: Shape[] = [
  {
    name: "(a) path prefix on the main host",
    core: { shortUrls: { basePath: "/l", defaultDomain: "acme.com" } },
    links: [
      {
        body: { url: "https://acme.com/spring-sale", slug: "spring" },
        expect: "https://acme.com/l/spring",
      },
    ],
  },
  {
    name: "(b) dedicated short domain, no prefix",
    core: { shortUrls: { defaultDomain: "go.acme.com" } },
    links: [
      {
        body: { url: "https://acme.com/spring-sale", slug: "spring" },
        expect: "https://go.acme.com/spring",
      },
    ],
  },
  {
    name: "(c) several domains, a default one",
    core: { shortUrls: { defaultDomain: "go.acme.com", domains: ["promo.acme.com"] } },
    links: [
      { body: { url: "https://acme.com/a", slug: "sale" }, expect: "https://go.acme.com/sale" },
      {
        body: { url: "https://acme.com/b", slug: "sale", domain: "promo.acme.com" },
        expect: "https://promo.acme.com/sale",
      },
    ],
  },
  {
    name: "(d) prefix on the main host + a short domain without it",
    core: {
      shortUrls: {
        basePath: "/l",
        defaultDomain: "acme.com",
        domains: [{ hostname: "go.acme.com", basePath: "" }],
      },
    },
    links: [
      { body: { url: "https://acme.com/a", slug: "spring" }, expect: "https://acme.com/l/spring" },
      {
        body: { url: "https://acme.com/b", slug: "summer", domain: "go.acme.com" },
        expect: "https://go.acme.com/summer",
      },
    ],
  },
  {
    name: "(e) behind a proxy that strips /l (X-Forwarded-Host + X-Forwarded-Prefix)",
    core: { shortUrls: { basePath: "/l", defaultDomain: "acme.com" } },
    redirect: { trustForwardedPrefix: true },
    links: [
      {
        body: { url: "https://acme.com/a", slug: "spring" },
        expect: "https://acme.com/l/spring",
        request: {
          url: "http://links:3000/spring",
          headers: { "x-forwarded-host": "acme.com", "x-forwarded-prefix": "/l" },
        },
      },
    ],
  },
  {
    name: "(f) per-tenant domains and prefixes",
    core: {
      shortUrls: {
        defaultDomain: "sho.rt",
        domains: [
          { hostname: "links.acme.com", tenant: "acme", basePath: "/go", isDefault: true },
          { hostname: "globex.com", tenant: "globex", basePath: "/l", isDefault: true },
        ],
      },
    },
    links: [
      {
        body: { tenant: "acme", url: "https://acme.com/a", slug: "spring" },
        expect: "https://links.acme.com/go/spring",
      },
      {
        body: { tenant: "globex", url: "https://globex.com/b", slug: "spring" },
        expect: "https://globex.com/l/spring",
      },
    ],
  },
  {
    name: "(g) root-level slugs beside the app's routes",
    core: {
      shortUrls: { defaultDomain: "acme.com" },
      reservedSlugs: [...DEFAULT_RESERVED_SLUGS, "pricing", "login", "app"],
    },
    links: [
      {
        body: { url: "https://acme.com/spring-sale", slug: "spring" },
        expect: "https://acme.com/spring",
      },
    ],
  },
  {
    name: "(h) local development",
    core: {
      shortUrls: { basePath: "/l", defaultDomain: "localhost", origin: "http://localhost:3000" },
    },
    links: [
      {
        body: { url: "https://acme.com/a", slug: "spring" },
        expect: "http://localhost:3000/l/spring",
      },
    ],
  },
];

let failures = 0;
for (const shape of SHAPES) {
  const core = createLinksCore({ storage: createMemoryStorage(), ...shape.core });
  const panel = createFetchHandler({ core, basePath: "/links" });
  const redirects = createRedirectHandler({ core, ingestor: false, ...shape.redirect });
  console.log(shape.name);
  for (const { body, expect, request } of shape.links) {
    const { tenant = "acme", ...input } = body as { tenant?: string };
    const res = await panel.fetch(
      new Request(`http://admin.internal/links/api/tenants/${tenant}/links`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      }),
    );
    const link = (await res.json()) as { shortUrl: string; url: string };
    const click = await redirects.handle(
      clickRequest(request?.url ?? link.shortUrl, { headers: request?.headers ?? {} }),
    );
    const ok = link.shortUrl === expect && click?.status === 302;
    if (!ok) failures++;
    console.log(
      `  ${ok ? "✓" : "✗"} ${link.shortUrl}  → ${click?.status ?? "not handled"} ${click?.headers.get("location") ?? ""}`,
    );
  }
  if (shape.name.startsWith("(g)")) {
    // The app's own routes fall through: `handle()` answers null.
    const app = await redirects.handle(clickRequest("https://acme.com/pricing"));
    console.log(
      `  ${app === null ? "✓" : "✗"} https://acme.com/pricing → falls through to the app`,
    );
    if (app !== null) failures++;
  }
  await redirects.close();
  await core.close();
}
if (failures) {
  console.error(`${failures} shape(s) failed`);
  process.exit(1);
}
