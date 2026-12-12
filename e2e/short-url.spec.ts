import { expect, test, type Page } from "@playwright/test";

// Short links served under a path prefix: `createRedirectHandler({ basePath: "/l" })`. The demo
// app mounts a second panel at /links-l with `redirectBasePath: "/l"` (scripts/demo-app.ts); the
// dashboard must show and copy `https://go.acme.com/l/spring`, and that URL must resolve.

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

async function findSpring(page: Page) {
  await page.getByLabel("Search links").fill("spring");
  await expect(page.getByTestId("link-row")).toHaveCount(1);
  return page.getByTestId("link-row").first();
}

async function copyFrom(page: Page, label: RegExp): Promise<string> {
  await page.getByRole("button", { name: label }).first().click();
  return page.evaluate(() => navigator.clipboard.readText());
}

test("panel with redirectBasePath: list and detail show and copy domain/l/slug", async ({
  page,
}) => {
  await page.goto("/links-l/?tenant=acme");
  const row = await findSpring(page);
  await expect(row).toContainText("go.acme.com/l/spring");
  const copied = await copyFrom(page, /^Copy go\.acme\.com\/l\/spring$/);
  expect(copied).toBe("https://go.acme.com/l/spring");

  // The copied URL resolves (the redirect handler serves /l/* for that host).
  const res = await page.request.get("/l/spring", {
    headers: { "x-forwarded-host": "go.acme.com" },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(302);

  await row.click();
  await expect(page.getByRole("heading", { name: "go.acme.com/l/spring" })).toBeVisible();
  expect(await copyFrom(page, /^Copy short link$/)).toBe("https://go.acme.com/l/spring");
});

test("panel without a prefix still shows and copies domain/slug", async ({ page }) => {
  await page.goto("/links/?tenant=acme");
  const row = await findSpring(page);
  await expect(row).toContainText("go.acme.com/spring");
  await expect(row).not.toContainText("/l/");
  expect(await copyFrom(page, /^Copy go\.acme\.com\/spring$/)).toBe("https://go.acme.com/spring");
});

test("LinksDashboard shortUrlBase overrides the server's prefix", async ({ page }) => {
  // The plain panel (/links, no redirectBasePath) with the embed prop set.
  await page.goto("/e2e/embed?mode=dashboard&theme=light&panel=/links&shortUrlBase=/l");
  const row = await findSpring(page);
  await expect(row).toContainText("go.acme.com/l/spring");
  expect(await copyFrom(page, /^Copy go\.acme\.com\/l\/spring$/)).toBe(
    "https://go.acme.com/l/spring",
  );
});

test("LinksDashboard against a panel with redirectBasePath picks it up from the server", async ({
  page,
}) => {
  await page.goto("/e2e/embed?mode=dashboard&theme=light&panel=/links-l");
  const row = await findSpring(page);
  await expect(row).toContainText("go.acme.com/l/spring");
  expect(await copyFrom(page, /^Copy go\.acme\.com\/l\/spring$/)).toBe(
    "https://go.acme.com/l/spring",
  );
});
