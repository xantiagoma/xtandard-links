/**
 * A small, zero-dependency user-agent parser: device class, OS family and
 * browser family — enough for link analytics and rule targeting
 * (`@xtandard/kit/server/request-meta`'s). Hosts that need more can pass any
 * `parseUserAgent` (e.g. one built on `ua-parser-js`).
 *
 * @module
 */

export {
  parseUserAgent,
  type ParsedUserAgent,
  type UserAgentParser,
} from "@xtandard/kit/server/request-meta";
