/**
 * Every short-URL shape (docs/SHORT_URLS.md), end to end: the shape is set once on
 * the core, then the panel API shows it (`shortUrl`, list, CSV, QR) and the redirect
 * handler sharing that core answers the very same URL with a 302.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createLinksCore,
  createRedirectHandler,
  DEFAULT_RESERVED_SLUGS,
  type LinksCoreOptions,
  type RedirectHandlerOptions,
} from "../src/index.ts";
import { renderQrSvg } from "../src/qr.ts";
import { createFetchHandler, type LinksPanelOptions } from "../src/server/create-fetch-handler.ts";
import { createMemoryStorage } from "../src/storage/memory.ts";
import { noteShortUrlBasePath } from "../src/short-urls.ts";
import { clickRequest, type ClickRequestOptions } from "../src/testing.ts";

type Json = Record<string, any>;

function shape(
  core: Omit<LinksCoreOptions, "storage">,
  options: { panel?: Partial<LinksPanelOptions>; redirect?: Partial<RedirectHandlerOptions> } = {},
) {
  const links = createLinksCore({ storage: createMemoryStorage(), counterFlushMs: 0, ...core });
  const panel = createFetchHandler({
    core: links,
    basePath: "/links",
    uiDir: "/nonexistent-ui-dir",
    ...options.panel,
  });
  const redirects = createRedirectHandler({ core: links, ingestor: false, ...options.redirect });
  const api = async (
    method: string,
    path: string,
    body?: unknown,
    origin = "http://admin.test",
  ) => {
    const res = await panel.fetch(
      new Request(`${origin}/links${path}`, {
        method,
        ...(body !== undefined
          ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
          : {}),
      }),
    );
    const type = res.headers.get("content-type") ?? "";
    return {
      status: res.status,
      data: (type.includes("json") ? await res.json() : await res.text()) as any,
    };
  };
  /** Create a link through the panel API; return its served payload. */
  const create = async (tenant: string, body: Json): Promise<Json> => {
    const res = await api("POST", `/api/tenants/${tenant}/links`, body);
    expect(res.status, JSON.stringify(res.data)).toBe(201);
    return res.data as Json;
  };
  /** The short URL is the same everywhere the panel shows it, and it redirects. */
  const expectShortUrl = async (
    tenant: string,
    link: Json,
    expected: string,
    destination: string,
  ) => {
    expect(link.shortUrl).toBe(expected);
    expect((await api("GET", `/api/tenants/${tenant}/links/${link.id}`)).data.shortUrl).toBe(
      expected,
    );
    const list = (await api("GET", `/api/tenants/${tenant}/links`)).data.links as Json[];
    expect(list.find((l) => l.id === link.id)?.shortUrl).toBe(expected);
    expect((await api("GET", `/api/tenants/${tenant}/links.csv`)).data).toContain(expected);
    // The QR code encodes exactly that URL (tagged as a scan).
    const qr = await api("GET", `/api/tenants/${tenant}/links/${link.id}/qr.svg`);
    expect(qr.data).toBe(renderQrSvg(`${expected}?qr=1`));
    await expectRedirect(expected, destination);
  };
  const expectRedirect = async (url: string, destination: string, init?: ClickRequestOptions) => {
    const res = await redirects.handle(clickRequest(url, init));
    expect(res?.status, `GET ${url}`).toBe(302);
    expect(res?.headers.get("location")).toBe(destination);
  };
  const handle = (url: string, headers: Record<string, string> = {}) =>
    redirects.handle(clickRequest(url, { headers }));
  return { core: links, panel, redirects, api, create, expectShortUrl, expectRedirect, handle };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("(a) a path prefix on the main host", () => {
  test.each(["/l", "/link", "/go"])("acme.com%s/{slug}", async (prefix) => {
    const s = shape({ shortUrls: { basePath: prefix, defaultDomain: "acme.com" } });
    expect((await s.api("GET", "/api/config")).data).toMatchObject({
      shortUrlBasePath: prefix,
      redirectBasePath: prefix,
    });
    const link = await s.create("acme", { url: "https://acme.com/spring-sale", slug: "spring" });
    await s.expectShortUrl(
      "acme",
      link,
      `https://acme.com${prefix}/spring`,
      "https://acme.com/spring-sale",
    );
    // The app keeps everything outside the prefix.
    expect(await s.handle("https://acme.com/spring")).toBeNull();
    expect(await s.handle("https://acme.com/pricing")).toBeNull();
    // Under the prefix, any host works (www, a preview deploy): looked up on the default domain.
    await s.expectRedirect(`https://www.acme.com${prefix}/spring`, "https://acme.com/spring-sale");
  });
});

describe("(b) a dedicated short domain, no prefix", () => {
  test("go.acme.com/{slug}", async () => {
    const s = shape({ shortUrls: { defaultDomain: "go.acme.com" } });
    expect((await s.api("GET", "/api/config")).data.shortUrlBasePath).toBe("");
    const link = await s.create("acme", { url: "https://acme.com/a", slug: "spring" });
    await s.expectShortUrl("acme", link, "https://go.acme.com/spring", "https://acme.com/a");
    // Other hosts are not ours (no prefix → no default-domain fallback).
    expect(await s.handle("https://acme.com/spring")).toBeNull();
  });
});

describe("(c) several domains, a default one", () => {
  test("links pick go. or promo.; the same slug lives on both", async () => {
    const s = shape({ shortUrls: { defaultDomain: "go.acme.com", domains: ["promo.acme.com"] } });
    const domains = (await s.api("GET", "/api/domains?tenant=acme")).data as Json[];
    expect(domains.map((d) => d.hostname).sort()).toEqual(["go.acme.com", "promo.acme.com"]);
    const onGo = await s.create("acme", { url: "https://acme.com/go", slug: "sale" });
    const onPromo = await s.create("acme", {
      url: "https://acme.com/promo",
      slug: "sale",
      domain: "promo.acme.com",
    });
    await s.expectShortUrl("acme", onGo, "https://go.acme.com/sale", "https://acme.com/go");
    await s.expectShortUrl(
      "acme",
      onPromo,
      "https://promo.acme.com/sale",
      "https://acme.com/promo",
    );
  });

  test("a seeded domain record is not overwritten", async () => {
    const storage = createMemoryStorage();
    const first = createLinksCore({ storage, shortUrls: { domains: ["promo.acme.com"] } });
    await first.updateDomain("promo.acme.com", { rootUrl: "https://acme.com" });
    const second = createLinksCore({
      storage,
      shortUrls: { domains: [{ hostname: "promo.acme.com", rootUrl: "https://other.com" }] },
    });
    expect((await second.getDomain("promo.acme.com"))?.rootUrl).toBe("https://acme.com");
  });
});

describe("(d) a prefix and a custom domain together", () => {
  test("acme.com/l/{slug} beside go.acme.com/{slug} (a domain's own basePath)", async () => {
    const s = shape({
      shortUrls: {
        basePath: "/l",
        defaultDomain: "acme.com",
        domains: [{ hostname: "go.acme.com", basePath: "" }],
      },
    });
    const main = await s.create("acme", { url: "https://acme.com/a", slug: "spring" });
    const short = await s.create("acme", {
      url: "https://acme.com/b",
      slug: "summer",
      domain: "go.acme.com",
    });
    await s.expectShortUrl("acme", main, "https://acme.com/l/spring", "https://acme.com/a");
    await s.expectShortUrl("acme", short, "https://go.acme.com/summer", "https://acme.com/b");
    expect(await s.handle("https://go.acme.com/l/summer")).toBeNull();
    expect(await s.handle("https://acme.com/spring")).toBeNull();
  });

  test("a domain added from the panel with its own prefix (custom.com/go/{slug})", async () => {
    const s = shape({ shortUrls: { basePath: "/l", defaultDomain: "acme.com" } });
    const created = await s.api("POST", "/api/domains", {
      hostname: "custom.com",
      basePath: "go/",
    });
    expect(created.status).toBe(201);
    expect(created.data.basePath).toBe("/go");
    const link = await s.create("acme", {
      url: "https://acme.com/c",
      slug: "x",
      domain: "custom.com",
    });
    await s.expectShortUrl("acme", link, "https://custom.com/go/x", "https://acme.com/c");
    // Clearing it falls back to the shared prefix, for the panel and the redirect handler alike.
    expect((await s.api("PUT", "/api/domains/custom.com", { basePath: null })).status).toBe(200);
    expect((await s.api("GET", `/api/tenants/acme/links/${link.id}`)).data.shortUrl).toBe(
      "https://custom.com/l/x",
    );
    await s.expectRedirect("https://custom.com/l/x", "https://acme.com/c");
  });

  test("an invalid domain prefix is rejected", async () => {
    const s = shape({ shortUrls: { defaultDomain: "acme.com" } });
    const res = await s.api("POST", "/api/domains", { hostname: "bad.com", basePath: "/a b" });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.data)).toContain("domain.basePath");
    expect(() =>
      createLinksCore({ storage: createMemoryStorage(), shortUrls: { basePath: "/../x" } }),
    ).toThrow(/shortUrls.basePath/);
  });
});

describe("(e) behind a proxy / an internal host", () => {
  test("X-Forwarded-Host picks the domain; X-Forwarded-Proto marks the unlock cookie Secure", async () => {
    const s = shape({
      shortUrls: { basePath: "/l", defaultDomain: "acme.com", domains: ["go.acme.com"] },
    });
    const link = await s.create("acme", {
      url: "https://acme.com/p",
      slug: "vip",
      domain: "go.acme.com",
      password: "hunter22",
    });
    expect(link.shortUrl).toBe("https://go.acme.com/l/vip");
    // The proxy forwards to http://links:3000 with the public host and scheme in headers.
    const form = new FormData();
    form.set("password", "hunter22");
    const res = await s.redirects.handle(
      new Request("http://links:3000/l/vip", {
        method: "POST",
        body: form,
        headers: { "x-forwarded-host": "go.acme.com", "x-forwarded-proto": "https" },
      }),
    );
    expect(res?.status).toBe(303);
    expect(res?.headers.get("location")).toBe("/l/vip");
    expect(res?.headers.get("set-cookie")).toContain("; Secure");
  });

  test("a proxy that strips the prefix: trustForwardedPrefix puts it back", async () => {
    const strict = shape({ shortUrls: { basePath: "/l", defaultDomain: "acme.com" } });
    await strict.create("acme", { url: "https://acme.com/a", slug: "spring" });
    // Without trust, the stripped request is outside the prefix.
    expect(
      await strict.handle("http://links:3000/spring", { "x-forwarded-prefix": "/l" }),
    ).toBeNull();

    const s = shape(
      { shortUrls: { basePath: "/l", defaultDomain: "acme.com" } },
      { redirect: { trustForwardedPrefix: true } },
    );
    const link = await s.create("acme", { url: "https://acme.com/a", slug: "spring" });
    expect(link.shortUrl).toBe("https://acme.com/l/spring");
    await s.expectRedirect("http://links:3000/spring", "https://acme.com/a", {
      headers: { "x-forwarded-host": "acme.com", "x-forwarded-prefix": "/l" },
    });
  });

  test("the panel builds short URLs from the link's domain, never its own (internal) host", async () => {
    const s = shape({ shortUrls: { basePath: "/l", defaultDomain: "acme.com" } });
    const res = await s.api(
      "POST",
      "/api/tenants/acme/links",
      { url: "https://acme.com/a", slug: "spring" },
      "http://10.0.0.7:8080",
    );
    expect(res.data.shortUrl).toBe("https://acme.com/l/spring");
  });

  test("a public origin override, and getHost for a proxy that rewrites Host", async () => {
    const s = shape(
      { shortUrls: { defaultDomain: "links.internal", origin: "https://acme.com" } },
      { redirect: { getHost: () => "links.internal" } },
    );
    const link = await s.create("acme", { url: "https://acme.com/a", slug: "spring" });
    expect(link.shortUrl).toBe("https://acme.com/spring");
    await s.expectShortUrl("acme", link, "https://acme.com/spring", "https://acme.com/a");
  });

  test("an origin must be an origin", () => {
    expect(() =>
      createLinksCore({
        storage: createMemoryStorage(),
        shortUrls: { defaultDomain: "acme.com", origin: "https://acme.com/l" },
      }),
    ).toThrow(/must be an origin/);
    expect(() =>
      createLinksCore({
        storage: createMemoryStorage(),
        shortUrls: { origin: "https://acme.com" },
      }),
    ).toThrow(/default domain/);
  });
});

describe("(f) per-tenant domains and prefixes", () => {
  test("each tenant's own domain and prefix, plus a shared domain", async () => {
    const s = shape({
      shortUrls: {
        defaultDomain: "sho.rt",
        domains: [
          { hostname: "links.acme.com", tenant: "acme", basePath: "/go", isDefault: true },
          { hostname: "globex.com", tenant: "globex", basePath: "/l", isDefault: true },
        ],
      },
    });
    const acme = await s.create("acme", { url: "https://acme.com/a", slug: "spring" });
    const globex = await s.create("globex", { url: "https://globex.com/b", slug: "spring" });
    const shared = await s.create("acme", {
      url: "https://acme.com/c",
      slug: "x",
      domain: "sho.rt",
    });
    await s.expectShortUrl("acme", acme, "https://links.acme.com/go/spring", "https://acme.com/a");
    await s.expectShortUrl("globex", globex, "https://globex.com/l/spring", "https://globex.com/b");
    await s.expectShortUrl("acme", shared, "https://sho.rt/x", "https://acme.com/c");
    // A tenant cannot put links on another tenant's domain.
    const denied = await s.api("POST", "/api/tenants/acme/links", {
      url: "https://acme.com/a",
      domain: "globex.com",
    });
    expect(denied.status).toBe(400);
  });
});

describe("(g) root-level slugs beside the app's own routes", () => {
  test("reserved slugs fall through to the app and cannot be taken", async () => {
    const s = shape({
      shortUrls: { defaultDomain: "acme.com" },
      reservedSlugs: [...DEFAULT_RESERVED_SLUGS, "pricing", "login", "app"],
    });
    const app = (req: Request) => new Response(`app:${new URL(req.url).pathname}`);
    const serve = async (url: string) => (await s.handle(url)) ?? app(clickRequest(url));

    const link = await s.create("acme", { url: "https://acme.com/spring-sale", slug: "spring" });
    await s.expectShortUrl("acme", link, "https://acme.com/spring", "https://acme.com/spring-sale");
    const taken = await s.api("POST", "/api/tenants/acme/links", {
      url: "https://x.com",
      slug: "pricing",
    });
    expect(taken.status).toBe(400);
    expect(JSON.stringify(taken.data)).toContain("reserved");
    expect(await (await serve("https://acme.com/pricing")).text()).toBe("app:/pricing");
    expect(await (await serve("https://acme.com/app/settings")).text()).toBe("app:/app/settings");
    // An unknown slug is not a link: the app answers (its own 404).
    expect(await (await serve("https://acme.com/nope")).text()).toBe("app:/nope");
  });
});

describe("(h) local development vs production", () => {
  test("localhost builds http:// and the dev server's origin; production builds https://", async () => {
    const dev = shape({
      shortUrls: { defaultDomain: "localhost", origin: "http://localhost:3000", basePath: "/l" },
    });
    const link = await dev.create("acme", { url: "https://acme.com/a", slug: "spring" });
    await dev.expectShortUrl("acme", link, "http://localhost:3000/l/spring", "https://acme.com/a");

    const bare = shape({ shortUrls: { defaultDomain: "localhost" } });
    expect((await bare.create("acme", { url: "https://acme.com/a", slug: "x" })).shortUrl).toBe(
      "http://localhost/x",
    );
    const prod = shape({ shortUrls: { defaultDomain: "go.acme.com" } });
    expect((await prod.create("acme", { url: "https://acme.com/a", slug: "x" })).shortUrl).toBe(
      "https://go.acme.com/x",
    );
    const forced = shape({ shortUrls: { defaultDomain: "go.acme.test", protocol: "http:" } });
    expect((await forced.create("acme", { url: "https://acme.com/a", slug: "x" })).shortUrl).toBe(
      "http://go.acme.test/x",
    );
  });
});

describe("one config, overrides and the disagreement warning", () => {
  test("the panel and the redirect handler read the core's prefix by default", async () => {
    const s = shape({ shortUrls: { basePath: "/go", defaultDomain: "acme.com" } });
    const link = await s.create("acme", { url: "https://acme.com/a", slug: "x" });
    await s.expectShortUrl("acme", link, "https://acme.com/go/x", "https://acme.com/a");
  });

  test("redirectBasePath still works as the deprecated name of shortUrlBasePath", async () => {
    const s = shape(
      { defaultDomain: "acme.com" },
      { panel: { redirectBasePath: "/l" }, redirect: { basePath: "/l" } },
    );
    const link = await s.create("acme", { url: "https://acme.com/a", slug: "x" });
    await s.expectShortUrl("acme", link, "https://acme.com/l/x", "https://acme.com/a");
    const both = shape(
      { defaultDomain: "acme.com" },
      {
        panel: { redirectBasePath: "/old", shortUrlBasePath: "/new" },
        redirect: { basePath: "/new" },
      },
    );
    expect((await both.api("GET", "/api/config")).data.shortUrlBasePath).toBe("/new");
  });

  test("warns once when a panel shows a prefix no redirect handler on its core serves", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    shape(
      { shortUrls: { basePath: "/l", defaultDomain: "acme.com" } },
      { panel: { shortUrlBasePath: "/x" } },
    );
    await Promise.resolve();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/panel shows links under "\/x".*serves "\/l"/);

    warn.mockClear();
    // Agreeing mounts, several prefixes on one core (each served), and production: silent.
    shape({ shortUrls: { basePath: "/l", defaultDomain: "acme.com" } });
    const core = createLinksCore({ storage: createMemoryStorage() });
    createFetchHandler({ core, uiDir: "/x" });
    createFetchHandler({ core, uiDir: "/x", shortUrlBasePath: "/l" });
    createRedirectHandler({ core });
    createRedirectHandler({ core, basePath: "/l" });
    await Promise.resolve();
    expect(warn).not.toHaveBeenCalled();
  });

  test("the check is silent in production and when no redirect handler shares the core", async () => {
    const messages: string[] = [];
    const core = {};
    noteShortUrlBasePath(core, "panel", "/l", (m) => messages.push(m));
    await Promise.resolve();
    expect(messages).toEqual([]);
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      noteShortUrlBasePath(core, "redirect", "", (m) => messages.push(m));
      await Promise.resolve();
      expect(messages).toEqual([]);
    } finally {
      process.env.NODE_ENV = env;
    }
    noteShortUrlBasePath(core, "redirect", "", (m) => messages.push(m));
    await Promise.resolve();
    expect(messages).toHaveLength(1);
  });

  test("defaultDomain and shortUrls.defaultDomain must agree", () => {
    expect(() =>
      createLinksCore({
        storage: createMemoryStorage(),
        defaultDomain: "a.com",
        shortUrls: { defaultDomain: "b.com" },
      }),
    ).toThrow(/disagree/);
    expect(
      createLinksCore({
        storage: createMemoryStorage(),
        defaultDomain: "A.com",
        shortUrls: { defaultDomain: "a.com" },
      }).shortUrls.defaultDomain,
    ).toBe("a.com");
  });

  test("QR ?base= encodes the embed's override; a bad base is a 400", async () => {
    const s = shape({ shortUrls: { defaultDomain: "acme.com" } });
    const link = await s.create("acme", { url: "https://acme.com/a", slug: "x" });
    const qr = await s.api("GET", `/api/tenants/acme/links/${link.id}/qr.svg?base=/l`);
    expect(qr.data).toBe(renderQrSvg("https://acme.com/l/x?qr=1"));
    expect(
      (await s.api("GET", `/api/tenants/acme/links/${link.id}/qr.svg?base=/a%20b`)).status,
    ).toBe(400);
  });

  test("deep-link files are served at the root of a prefixed domain", async () => {
    const s = shape({
      shortUrls: {
        basePath: "/l",
        defaultDomain: "acme.com",
        domains: [
          { hostname: "go.acme.com", apps: { ios: { appIds: ["ABCDE12345.com.acme.app"] } } },
        ],
      },
    });
    const res = await s.handle("https://go.acme.com/.well-known/apple-app-site-association");
    expect(res?.status).toBe(200);
    // The app's own .well-known files are untouched.
    expect(await s.handle("https://go.acme.com/.well-known/security.txt")).toBeNull();
  });
});
