/**
 * Bridge to `@xtandard/audit`: record every control-plane change (links,
 * domains, tenants) and conversion into a tamper-evident, per-tenant audit log
 * your customers can see.
 *
 * Structural typing only — this module does not import `@xtandard/audit`;
 * pass anything with its `record({ tenant, action, actor, targets, metadata })`.
 *
 * ```ts
 * import { auditBridge } from "@xtandard/links/bridges/audit";
 *
 * const core = createLinksCore({ storage, hooks: auditBridge({ audit }) });
 * ```
 *
 * Changes made without an actor are recorded as {@link LINKS_SYSTEM_ACTOR}
 * (`systemActor` overrides it).
 *
 * Actions: `link.created|updated|deleted`, `domain.created|updated|deleted`,
 * `tenant.upserted|deleted`, `lead.created`, `sale.created`. If your audit core
 * has a typed catalog, merge {@link LINKS_AUDIT_ACTIONS} into it so these
 * actions are accepted:
 *
 * ```ts
 * import { defineActions } from "@xtandard/audit";
 * import { LINKS_AUDIT_ACTIONS } from "@xtandard/links/bridges/audit";
 *
 * const actions = defineActions({ ...mine, ...LINKS_AUDIT_ACTIONS });
 * ```
 *
 * @module
 */

import type { AfterEvent, LinksHooks } from "../hooks/contract.ts";
import type { Actor, JsonObject } from "../schema.ts";

/**
 * A JSON value as `@xtandard/audit` types it (object keys may be `undefined`).
 * Structurally the same as audit's `JsonValue`; no import, no dependency.
 */
export type AuditJsonValue =
  | string
  | number
  | boolean
  | null
  | AuditJsonValue[]
  | { [key: string]: AuditJsonValue | undefined };

/** A JSON object as `@xtandard/audit` types it (its `JsonObject`). */
export type AuditJsonObject = { [key: string]: AuditJsonValue | undefined };

/**
 * What the bridge passes to {@link AuditRecorder.record}. `tenant` is always
 * set; it is optional here only so a core typed with `defineActions`
 * (`AuditCore<typeof actions>`) is accepted as is.
 */
export interface AuditRecordInput {
  tenant?: string;
  action: string;
  occurredAt?: string | Date;
  actor?: { id: string; type?: string; name?: string; email?: string };
  targets?: { type: string; id: string; name?: string }[];
  metadata?: AuditJsonObject;
}

/**
 * The slice of `@xtandard/audit` this bridge needs: an `AuditCore` (typed or
 * not), whose `record` returns a promise, or a buffered `createRecorder`,
 * whose `record` returns `void` and throws synchronously on invalid input.
 * Either way, failures go to `onError`.
 */
export interface AuditRecorder {
  record(input: AuditRecordInput): unknown;
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === "object" || typeof value === "function") &&
  value !== null &&
  typeof (value as { then?: unknown }).then === "function";

/** Every action this bridge records (without the `prefix`). */
export type LinksAuditAction = AfterEvent["type"];

/**
 * One action's spec in an `@xtandard/audit` catalog. Structurally compatible
 * with audit's `ActionSpec`, so a catalog spreads into `defineActions`.
 */
export interface LinksAuditActionSpec {
  description: string;
  /** UI grouping label. */
  group: string;
  /** Target types the action carries. */
  targets: string[];
}

const spec = (description: string, target: string): LinksAuditActionSpec => ({
  description,
  group: "links",
  targets: [target],
});

/**
 * The `@xtandard/audit` action catalog for {@link auditBridge} with the
 * default (empty) `prefix`. Spread it into `defineActions` next to your own
 * actions; with a `prefix`, use {@link linksAuditActions} instead.
 */
export const LINKS_AUDIT_ACTIONS: Record<LinksAuditAction, LinksAuditActionSpec> = {
  "link.created": spec("A short link was created", "link"),
  "link.updated": spec("A short link was changed", "link"),
  "link.deleted": spec("A short link was deleted", "link"),
  "domain.created": spec("A domain was added", "domain"),
  "domain.updated": spec("A domain was changed", "domain"),
  "domain.deleted": spec("A domain was removed", "domain"),
  "tenant.upserted": spec("A tenant was created or changed", "tenant"),
  "tenant.deleted": spec("A tenant was deleted", "tenant"),
  "lead.created": spec("A lead was attributed to a link", "link"),
  "sale.created": spec("A sale was attributed to a link", "link"),
};

/**
 * The catalog for an {@link auditBridge} created with `prefix`: the same specs
 * as {@link LINKS_AUDIT_ACTIONS}, keyed `${prefix}${action}`.
 *
 * ```ts
 * const actions = defineActions({ ...mine, ...linksAuditActions("links.") });
 * auditBridge({ audit: createAuditCore({ storage, actions }), prefix: "links." });
 * ```
 */
export function linksAuditActions<const P extends string = "">(
  prefix: P = "" as P,
): Record<`${P}${LinksAuditAction}`, LinksAuditActionSpec> {
  return Object.fromEntries(
    Object.entries(LINKS_AUDIT_ACTIONS).map(([action, s]) => [
      `${prefix}${action}`,
      { ...s, targets: [...s.targets] },
    ]),
  ) as Record<`${P}${LinksAuditAction}`, LinksAuditActionSpec>;
}

/** Options for {@link auditBridge}. */
export interface AuditBridgeOptions {
  audit: AuditRecorder;
  /** Tenant used for shared (tenant-less) domains. Default `"default"`. */
  systemTenant?: string;
  /** Action prefix, e.g. `"links."`. Default `""`. */
  prefix?: string;
  /** Errors from `record`. Default `console.warn`. */
  onError?: (error: unknown) => void;
  /**
   * Actor for changes made without one (scripts, jobs, the CLI):
   * `@xtandard/audit` rejects events without an actor. Default
   * {@link LINKS_SYSTEM_ACTOR}; `false` leaves it out, so the audit log's
   * ambient context actor applies.
   */
  systemActor?: NonNullable<AuditRecordInput["actor"]> | false;
}

/** The default {@link AuditBridgeOptions.systemActor}. */
export const LINKS_SYSTEM_ACTOR: NonNullable<AuditRecordInput["actor"]> = {
  id: "system:links",
  type: "system",
  name: "@xtandard/links",
};

/** Create the hook. Pass it (or include it in an array) as the core's `hooks`. */
export function auditBridge(options: AuditBridgeOptions): LinksHooks {
  const prefix = options.prefix ?? "";
  const systemTenant = options.systemTenant ?? "default";
  const onError =
    options.onError ?? ((e: unknown) => console.warn("[@xtandard/links] audit bridge:", e));
  const systemActor = options.systemActor === undefined ? LINKS_SYSTEM_ACTOR : options.systemActor;
  const actorOf = (actor: Actor | null | undefined): AuditRecordInput["actor"] =>
    actor
      ? {
          id: actor.id,
          ...(actor.name ? { name: actor.name } : {}),
          ...(actor.email ? { email: actor.email } : {}),
        }
      : systemActor
        ? { ...systemActor }
        : undefined;
  const record = async (input: AuditRecordInput & { tenant: string; metadata?: JsonObject }) => {
    try {
      const { actor, ...rest } = input;
      const result = options.audit.record({
        ...rest,
        action: `${prefix}${input.action}`,
        ...(actor ? { actor } : {}),
      });
      if (isThenable(result)) await result;
    } catch (error) {
      onError(error);
    }
  };
  return {
    async after(event: AfterEvent) {
      switch (event.type) {
        case "link.created":
        case "link.updated":
        case "link.deleted": {
          const link = event.link;
          const metadata: JsonObject = { domain: link.domain, slug: link.slug, url: link.url };
          if (event.type === "link.updated") {
            const changed = Object.keys(link).filter(
              (k) =>
                k !== "updatedAt" &&
                JSON.stringify((link as unknown as Record<string, unknown>)[k]) !==
                  JSON.stringify((event.previous as unknown as Record<string, unknown>)[k]),
            );
            metadata.changed = changed;
          }
          return record({
            tenant: link.tenant,
            action: event.type,
            occurredAt: event.at,
            actor: actorOf(event.actor),
            targets: [{ type: "link", id: link.id, name: `${link.domain}/${link.slug}` }],
            metadata,
          });
        }
        case "domain.created":
        case "domain.updated":
        case "domain.deleted":
          return record({
            tenant: event.domain.tenant ?? systemTenant,
            action: event.type,
            occurredAt: event.at,
            actor: actorOf(event.actor),
            targets: [{ type: "domain", id: event.domain.hostname }],
          });
        case "tenant.upserted":
          return record({
            tenant: event.tenant.key,
            action: event.type,
            occurredAt: event.at,
            actor: actorOf(event.actor),
            targets: [{ type: "tenant", id: event.tenant.key }],
          });
        case "tenant.deleted":
          return record({
            tenant: event.tenant,
            action: event.type,
            occurredAt: event.at,
            actor: actorOf(event.actor),
            targets: [{ type: "tenant", id: event.tenant }],
          });
        case "lead.created":
        case "sale.created":
          return record({
            tenant: event.event.tenant,
            action: event.type,
            occurredAt: event.at,
            actor: { id: event.customer.id, type: "customer" },
            targets: [{ type: "link", id: event.event.linkId }],
            metadata:
              event.event.type === "sale"
                ? { amount: event.event.amount, currency: event.event.currency }
                : { name: event.event.name },
          });
      }
    },
  };
}
