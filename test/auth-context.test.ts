// `delegatedAuth` receives the framework context the adapter saw (kit 0.1.7), so a host app can
// reuse the principal it already resolved (Elysia `derive`, Hono `c.set`, Express `req.user`).
import { describe, expect, test } from "vitest";
import { Elysia } from "elysia";
import express from "express";
import type { Server } from "node:http";
import { linksElysia } from "../src/adapters/elysia.ts";
import { delegatedAuth } from "../src/auth/delegated.ts";
import type { Principal } from "../src/auth/contract.ts";
import { createMemoryStorage } from "../src/storage/memory.ts";

const alice: Principal = { id: "alice", roles: ["admin"] };

/** `/config` reports the resolved principal without rejecting. */
async function principalOf(res: Response): Promise<string | undefined> {
  return ((await res.json()) as { principal?: { id: string } }).principal?.id;
}

describe("delegatedAuth sees the framework context", () => {
  test("hono: the `c` a middleware filled", async () => {
    const { Hono } = await import("hono");
    const { linksPanel } = await import("../src/adapters/hono.ts");
    type Env = { Variables: { user: Principal } };
    const app = new Hono<Env>();
    app.use("*", async (c, next) => {
      c.set("user", alice);
      await next();
    });
    const auth = delegatedAuth<{ get(key: "user"): Principal | undefined }>({
      authenticate: (_request, c) => c?.get("user") ?? null,
    });
    app.route("/links", linksPanel({ storage: createMemoryStorage(), basePath: "/links", auth }));
    expect(await principalOf(await app.request("/links/config"))).toBe("alice");
  });

  test("express: req.user from an earlier middleware", async () => {
    const { linksPanel } = await import("../src/adapters/express.ts");
    const app = express();
    app.use((req, _res, next) => {
      (req as express.Request & { user?: Principal }).user = alice;
      next();
    });
    const auth = delegatedAuth<express.Request & { user?: Principal }>({
      authenticate: (_request, req) => req?.user ?? null,
    });
    app.use("/links", linksPanel({ storage: createMemoryStorage(), basePath: "/links", auth }));
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      expect(await principalOf(await fetch(`http://localhost:${port}/links/config`))).toBe("alice");
    } finally {
      server.close();
    }
  });

  test("elysia: a derived field, through the typed linksElysia routes", async () => {
    const auth = delegatedAuth<{ user?: Principal }>({
      authenticate: (_request, ctx) => ctx?.user ?? null,
    });
    const app = new Elysia()
      .derive({ as: "global" }, () => ({ user: alice }))
      .use(linksElysia({ storage: createMemoryStorage(), prefix: "/links", auth }));
    expect(await principalOf(await app.handle(new Request("https://app.test/links/config")))).toBe(
      "alice",
    );
  });

  test("without an adapter (plain fetch handler) ctx is undefined", async () => {
    const { createFetchHandler } = await import("../src/server/create-fetch-handler.ts");
    const seen: unknown[] = [];
    const auth = delegatedAuth({
      authenticate: (_request, ctx, context) => {
        seen.push(ctx, context);
        return null;
      },
    });
    const panel = createFetchHandler({ storage: createMemoryStorage(), auth });
    expect(await principalOf(await panel.fetch(new Request("http://x/config")))).toBeUndefined();
    expect(seen).toEqual([undefined, undefined]);
  });
});
