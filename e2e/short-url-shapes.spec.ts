import { expect, test, type Page } from "@playwright/test";
import { renderQrSvg, type QrEcc } from "../src/qr.ts";

// Short-URL shapes set once on a core (docs/SHORT_URLS.md). The demo app's /links-shapes
// panel and its redirect handler share a core with `shortUrls: { basePath: "/s",
// defaultDomain: "acme.test", domains: [go.acme.test (basePath ""), promo.acme.test
// (basePath "/p")] }` and pass no per-adapter options; /links-dev is a localhost core under
// /d with this server's origin (scripts/demo-app.ts). For each shape the dashboard must
// show, copy and QR-encode the same URL, and that URL must redirect (302).

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

interface Shape {
  name: string;
  panel: string;
  slug: string;
  /** The short URL, as shown without its scheme. */
  display: string;
  url: string;
  /** How the request reaches the demo server: the public host goes in X-Forwarded-Host. */
  host?: string;
}

const SHAPES: Shape[] = [
  {
    name: "(a) prefix on the main host",
    panel: "/links-shapes",
    slug: "spring",
    display: "acme.test/s/spring",
    url: "https://acme.test/s/spring",
    host: "acme.test",
  },
  {
    name: "(b, c) a short domain without the prefix",
    panel: "/links-shapes",
    slug: "summer",
    display: "go.acme.test/summer",
    url: "https://go.acme.test/summer",
    host: "go.acme.test",
  },
  {
    name: "(d, f) a domain with its own prefix",
    panel: "/links-shapes",
    slug: "autumn",
    display: "promo.acme.test/p/autumn",
    url: "https://promo.acme.test/p/autumn",
    host: "promo.acme.test",
  },
];

async function findRow(page: Page, slug: string) {
  await page.getByLabel("Search links").fill(slug);
  await expect(page.getByTestId("link-row")).toHaveCount(1);
  return page.getByTestId("link-row").first();
}

async function copyFrom(page: Page, label: string): Promise<string> {
  await page.getByRole("button", { name: label, exact: true }).first().click();
  return page.evaluate(() => navigator.clipboard.readText());
}

/** Open the link's detail page and check its QR code encodes `url` (tagged `?qr=1`). */
async function expectQr(page: Page, row: ReturnType<Page["getByTestId"]>, url: string) {
  const response = page.waitForResponse((r) => r.url().includes("/qr.svg"));
  await row.click();
  const res = await response;
  const q = new URL(res.url()).searchParams;
  const expected = renderQrSvg(`${url}?qr=1`, {
    size: Number(q.get("size")),
    margin: Number(q.get("margin")),
    foreground: q.get("fg") ?? undefined,
    background: q.get("bg") ?? undefined,
    ecc: (q.get("ecc") ?? "M") as QrEcc,
  });
  expect(await res.text()).toBe(expected);
}

for (const shape of SHAPES) {
  test(`${shape.name}: ${shape.display} is shown, copied, QR-encoded and redirects`, async ({
    page,
  }) => {
    await page.goto(`${shape.panel}/?tenant=acme`);
    const row = await findRow(page, shape.slug);
    await expect(row).toContainText(shape.display);
    expect(await copyFrom(page, `Copy ${shape.display}`)).toBe(shape.url);

    const target = new URL(shape.url);
    const res = await page.request.get(target.pathname, {
      headers: { "x-forwarded-host": shape.host ?? target.host },
      maxRedirects: 0,
    });
    expect(res.status()).toBe(302);
    expect(res.headers().location).toBe(`https://example.com/${shape.slug}`);

    await expectQr(page, row, shape.url);
    await expect(page.getByRole("heading", { name: shape.display })).toBeVisible();
    expect(await copyFrom(page, "Copy short link")).toBe(shape.url);
  });
}

test("(a) under the prefix, any host is served on the default domain", async ({ page }) => {
  const res = await page.request.get("/s/spring", {
    headers: { "x-forwarded-host": "www.acme.test" },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(302);
  expect(res.headers().location).toBe("https://example.com/spring");
});

test("the domains page shows each domain's prefix", async ({ page }) => {
  await page.goto("/links-shapes/domains?tenant=acme");
  const cards = page.getByTestId("domain-card");
  await expect(cards.filter({ hasText: "promo.acme.test" })).toContainText("promo.acme.test/p");
  await expect(cards.filter({ hasText: "go.acme.test" }).first()).not.toContainText(
    "go.acme.test/",
  );
  await expect(cards.filter({ hasText: /^acme\.test/ }).first()).toContainText("acme.test/s");
});

test("(h) local development: the copied http://localhost:<port>/d/… URL opens in the browser", async ({
  page,
  baseURL,
}) => {
  const origin = new URL(baseURL ?? "http://localhost:3311").origin;
  const display = `${new URL(origin).host}/d/spring`;
  const url = `${origin}/d/spring`;
  await page.goto("/links-dev/?tenant=acme");
  const row = await findRow(page, "spring");
  await expect(row).toContainText(display);
  expect(await copyFrom(page, `Copy ${display}`)).toBe(url);
  // No forwarded headers: the URL as copied.
  const res = await page.request.get(url, { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers().location).toBe("https://example.com/dev");
  await expectQr(page, row, url);
});

test("the embed's shortUrlBase override reaches the QR code too", async ({ page }) => {
  await page.goto("/e2e/embed?mode=dashboard&theme=light&panel=/links&shortUrlBase=/l");
  const row = await findRow(page, "spring");
  await expect(row).toContainText("go.acme.com/l/spring");
  await expectQr(page, row, "https://go.acme.com/l/spring");
});
