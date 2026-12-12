# short URL shapes × @xtandard/links

Every shape from [Short URL shapes](../../docs/SHORT_URLS.md) as a working setup, in one script.
Each shape is set once on the core (`createLinksCore({ shortUrls })`). The panel and the redirect
handler share that core without per-adapter options. For each shape the script creates a link
through the panel API, prints the `shortUrl` the dashboard shows, copies and QR-encodes, then
requests that URL from the redirect handler and checks for the 302.

## Run it

```bash
# from the repo root (build once first: bun run build)
bun run examples:short-urls

# or in this directory
bun install
bun run start
```

Expected output:

```
(a) path prefix on the main host
  ✓ https://acme.com/l/spring  → 302 https://acme.com/spring-sale
(b) dedicated short domain, no prefix
  ✓ https://go.acme.com/spring  → 302 https://acme.com/spring-sale
(c) several domains, a default one
  ✓ https://go.acme.com/sale  → 302 https://acme.com/a
  ✓ https://promo.acme.com/sale  → 302 https://acme.com/b
(d) prefix on the main host + a short domain without it
  ✓ https://acme.com/l/spring  → 302 https://acme.com/a
  ✓ https://go.acme.com/summer  → 302 https://acme.com/b
(e) behind a proxy that strips /l (X-Forwarded-Host + X-Forwarded-Prefix)
  ✓ https://acme.com/l/spring  → 302 https://acme.com/a
(f) per-tenant domains and prefixes
  ✓ https://links.acme.com/go/spring  → 302 https://acme.com/a
  ✓ https://globex.com/l/spring  → 302 https://globex.com/b
(g) root-level slugs beside the app's routes
  ✓ https://acme.com/spring  → 302 https://acme.com/spring-sale
  ✓ https://acme.com/pricing → falls through to the app
(h) local development
  ✓ http://localhost:3000/l/spring  → 302 https://acme.com/a
```

The script exits non-zero if any shape builds a different URL or does not redirect.
