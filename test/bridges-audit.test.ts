import {
  createAuditCore,
  createRecorder,
  defineActions,
  type AuditActionSpecs,
  type AuditCore,
  type AuditRecorderLike,
  type JsonObject,
  type RecordInput,
} from "@xtandard/audit";
import { createMemoryStorage as createAuditMemoryStorage } from "@xtandard/audit/storage/memory";
import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  auditBridge,
  LINKS_AUDIT_ACTIONS,
  linksAuditActions,
  type AuditJsonObject,
  type AuditRecorder,
  type AuditRecordInput,
  type LinksAuditAction,
} from "../src/bridges/audit.ts";
import { createTestLinks } from "../src/testing.ts";

/** Drive every mutation that fires an `after` hook, so the bridge emits each action once. */
async function emitEverything(recorder: AuditRecorder, prefix?: string) {
  const errors: unknown[] = [];
  const { core } = createTestLinks({
    hooks: auditBridge({
      audit: recorder,
      onError: (e) => errors.push(e),
      ...(prefix ? { prefix } : {}),
    }),
  });
  await core.upsertTenant({ key: "acme" });
  await core.createDomain({ hostname: "go.acme.com", tenant: "acme" });
  await core.updateDomain("go.acme.com", { notFoundUrl: "https://acme.example" });
  const link = await core.createLink(
    { tenant: "acme", domain: "go.acme.com", url: "https://example.com", trackConversions: true },
    { actor: { id: "u1" } },
  );
  await core.updateLink("acme", link.id, { title: "New" }, { actor: { id: "u1" } });
  await core.recordClickRef({
    clickId: "clk_1",
    tenant: "acme",
    linkId: link.id,
    domain: link.domain,
    slug: link.slug,
    at: new Date().toISOString(),
  });
  await core.trackLead({ tenant: "acme", clickId: "clk_1", customerId: "c1" });
  await core.trackSale({ tenant: "acme", customerId: "c1", amount: 4999, currency: "usd" });
  await core.deleteLink("acme", link.id);
  await core.deleteDomain("go.acme.com");
  await core.deleteTenant("acme");
  return errors;
}

// Compile-time: the bridge stays dependency-free, so check here that its catalog is the shared
// @xtandard/audit bridge-catalog type and that a typed core is a valid recorder.
LINKS_AUDIT_ACTIONS satisfies AuditActionSpecs;
linksAuditActions("links.") satisfies AuditActionSpecs;
null as unknown as AuditCore satisfies AuditRecorder;
// The structural shapes line up with audit 0.3.1's shared ones, both ways.
null as unknown as AuditRecorderLike satisfies AuditRecorder;
null as unknown as AuditRecorder satisfies AuditRecorderLike;
null as unknown as JsonObject satisfies AuditJsonObject;
null as unknown as AuditJsonObject satisfies JsonObject;
null as unknown as RecordInput satisfies AuditRecordInput;

describe("audit bridge action catalog", () => {
  test("every action the bridge emits is in LINKS_AUDIT_ACTIONS, and every entry is emitted", async () => {
    const actions: string[] = [];
    const errors = await emitEverything({ record: async (e) => void actions.push(e.action) });
    expect(errors).toEqual([]);
    expect(new Set(actions)).toEqual(new Set(Object.keys(LINKS_AUDIT_ACTIONS)));
  });

  test("a strict @xtandard/audit core with defineActions({ ...mine, ...LINKS_AUDIT_ACTIONS }) accepts them all", async () => {
    const actions = defineActions({
      "invoice.paid": { targets: ["invoice"] },
      ...LINKS_AUDIT_ACTIONS,
    });
    const audit = createAuditCore({ storage: createAuditMemoryStorage(), actions });
    // strictActions defaults to on when a catalog is given: unknown actions throw.
    await expect(
      audit.record({ tenant: "acme", action: "nope" as "invoice.paid", actor: { id: "u1" } }),
    ).rejects.toThrow(/unknown action/);

    const errors = await emitEverything(audit);
    expect(errors).toEqual([]);
    const page = await audit.query({ tenant: "acme" });
    expect(new Set(page.items.map((e) => e.action))).toEqual(
      new Set<LinksAuditAction>(Object.keys(LINKS_AUDIT_ACTIONS) as LinksAuditAction[]),
    );
  });

  test("linksAuditActions(prefix) matches a prefixed bridge", async () => {
    const catalog = linksAuditActions("links.");
    expect(Object.keys(catalog).sort()).toEqual(
      Object.keys(LINKS_AUDIT_ACTIONS)
        .map((a) => `links.${a}`)
        .sort(),
    );
    const audit = createAuditCore({
      storage: createAuditMemoryStorage(),
      actions: defineActions({ ...catalog }),
    });
    const errors = await emitEverything(audit, "links.");
    expect(errors).toEqual([]);
    const page = await audit.query({ tenant: "acme" });
    expect(page.items.map((e) => e.action)).toContain("links.link.created");
  });

  test("linksAuditActions() copies specs, so callers can't mutate the shared catalog", () => {
    const copy = linksAuditActions();
    copy["link.created"].targets.push("x");
    expect(LINKS_AUDIT_ACTIONS["link.created"].targets).toEqual(["link"]);
  });

  test("systemActor: a custom actor, or false to leave it out", async () => {
    const actors: unknown[] = [];
    const recorder: AuditRecorder = { record: async (e) => void actors.push(e.actor) };
    for (const systemActor of [{ id: "system:ops", type: "system" }, false] as const) {
      const { core } = createTestLinks({ hooks: auditBridge({ audit: recorder, systemActor }) });
      await core.createLink({ tenant: "acme", url: "https://example.com" });
    }
    expect(actors).toEqual([{ id: "system:ops", type: "system" }, undefined]);
  });

  test("actor-less changes are accepted by a real audit core (system actor by default)", async () => {
    const audit = createAuditCore({
      storage: createAuditMemoryStorage(),
      actions: defineActions({ ...LINKS_AUDIT_ACTIONS }),
    });
    const errors: unknown[] = [];
    const { core } = createTestLinks({
      hooks: auditBridge({ audit, onError: (e) => errors.push(e) }),
    });
    await core.createLink({ tenant: "acme", url: "https://example.com" });
    expect(errors).toEqual([]);
    const page = await audit.query({ tenant: "acme" });
    expect(page.items[0]?.actor).toMatchObject({ id: "system:links", type: "system" });
  });

  test("takes a typed createAuditCore and a buffered createRecorder (sync record) with no cast", async () => {
    const actions = defineActions({
      "invoice.paid": { metadata: v.object({ amount: v.number() }), targets: ["invoice"] },
      ...LINKS_AUDIT_ACTIONS,
    });
    const core = createAuditCore({ storage: createAuditMemoryStorage(), actions });
    const recorder = createRecorder(core, { flushIntervalMs: 0 });
    const errors: unknown[] = [];
    // Both type-check as AuditRecorder as is: core.record → Promise, recorder.record → void.
    auditBridge({ audit: core });
    const { core: links } = createTestLinks({
      hooks: auditBridge({ audit: recorder, onError: (e) => errors.push(e) }),
    });
    await links.createLink({ tenant: "acme", url: "https://example.com" }, { actor: { id: "u1" } });
    await recorder.close();
    expect(errors).toEqual([]);
    const page = await core.query({ tenant: "acme" });
    expect(page.items.map((e) => e.action)).toEqual(["link.created"]);
    expect(page.items[0]?.metadata).toMatchObject({ domain: "sho.rt", url: "https://example.com" });
  });

  test("a sync recorder that throws goes to onError; a sync one that returns is not awaited", async () => {
    const errors: unknown[] = [];
    const seen: string[] = [];
    const boom = new Error("invalid");
    for (const audit of [
      {
        record: () => {
          throw boom;
        },
      },
      { record: (e: { action: string }) => void seen.push(e.action) },
    ]) {
      const { core } = createTestLinks({
        hooks: auditBridge({ audit, onError: (e) => errors.push(e) }),
      });
      await core.createLink({ tenant: "acme", url: "https://example.com" });
    }
    expect(errors).toEqual([boom]);
    expect(seen).toEqual(["link.created"]);
  });
});
