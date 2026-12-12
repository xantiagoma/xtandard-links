/**
 * Bot and link-preview detection from the user agent (ADR 0007):
 * `@xtandard/kit/server/request-meta`'s, shared with `@xtandard/events`. A
 * built-in, zero-dependency pattern list in the spirit of `isbot`: crawlers,
 * link-preview unfurlers, uptime monitors, headless browsers and HTTP
 * libraries. Links uses the strict check (the default): a missing or
 * non-browser user agent is a bot too.
 *
 * @module
 */

export { isBot, isPreviewBot } from "@xtandard/kit/server/request-meta";
