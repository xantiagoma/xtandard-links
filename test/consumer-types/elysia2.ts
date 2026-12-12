/**
 * Consumer type test for the published declarations (run after `bun run build`
 * by `bun run check:consumer-types`): objects created from the root entry must
 * be accepted by the `/elysia2` API. Before kit 0.1.5's `fix-elysia2-types`,
 * `dist/types-elysia2` carried its own copy of every shared module, and this
 * failed with "Two different types with this name exist".
 *
 * `@xtandard/links` resolves through the package's own `exports` (self-
 * reference), i.e. to `dist/`, exactly as an installed copy would.
 */
import { createLinksCore, createRedirectHandler } from "@xtandard/links";
import { linksElysia, linksPanel, linksRedirect } from "@xtandard/links/elysia2";
import { createMemoryStorage } from "@xtandard/links/storage/memory";
import { Elysia } from "elysia";

const core = createLinksCore({ storage: createMemoryStorage() });
const redirects = createRedirectHandler({ core });

new Elysia().use(linksElysia({ core })).use(linksRedirect(redirects)).use(linksRedirect({ core }));

linksPanel({ core }).core satisfies typeof core;
