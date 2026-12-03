/** Webhook target policy — the server-side request forgery gate for callback URLs.
 *
 * `webhook_url` is attacker-controlled input. It is accepted at submit and dereferenced by
 * this server minutes later, from inside whatever network this server sits in. Without a
 * gate a caller can aim our POST at loopback (this API), at RFC1918 neighbours, or at the
 * cloud metadata service (169.254.169.254) and use the callback as a probe into networks
 * they cannot reach themselves, with the delivery record as a side channel.
 *
 * Two checks, deliberately happening at different times:
 *  1) submit-time `validateWebhookUrl` — synchronous, no DNS. Rejects non-HTTP schemes,
 *     embedded credentials, IP literals and reserved suffixes. Cheap enough to run before a
 *     job exists, so a misconfigured consumer learns immediately instead of at the terminal
 *     transition, where the only feedback channel is a delivery record.
 *  2) delivery-time `resolveWebhookTarget` — resolves the hostname and rejects the target if
 *     *any* returned address is loopback, private, link-local or otherwise non-public. This
 *     is the check that actually protects us, because it looks at what we are about to
 *     connect to rather than at how the name was spelled.
 *
 * What this does not do, stated honestly: it does not pin the checked address to the socket,
 * so a DNS server that answers differently on a second lookup (rebinding) is narrowed rather
 * than eliminated. Two things keep that gap small: redirects are never followed (a 3xx is a
 * failed delivery, not a hop to somewhere unvalidated), and every attempt re-resolves and
 * re-checks all answers.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** Rejection codes are part of the contract: consumers branch on them, not on our prose. */
export const WEBHOOK_URL_REJECTED = "WEBHOOK_URL_REJECTED";

export class WebhookUrlRejected extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WebhookUrlRejected";
    this.code = code;
  }
}

export interface WebhookUrlCheck {
  url: URL;
  /** Lowercased, trailing-dot stripped, brackets removed for IPv6 literals. */
  hostname: string;
  /** Set when the hostname was an IP literal, so the caller can skip DNS entirely. */
  literalAddress: string | null;
}

export interface ResolvedTarget extends WebhookUrlCheck {
  /** Every address the name resolved to at check time. */
  addresses: string[];
}

export interface ResolveOptions {
  /** Injection point for tests; defaults to node:dns lookup with all addresses. */
  resolve?: (hostname: string) => Promise<string[]>;
  /** Escape hatch for self-hosted deployments that genuinely call back into their own LAN. */
  allowPrivateTargets?: boolean;
}

/** Names that only ever make sense inside a private network. Checked before DNS so the
 *  rejection reason is specific ("reserved name") rather than a generic private-range hit. */
const RESERVED_SUFFIXES = [
  "localhost",
  "localhost.localdomain",
  "local",
  "localdomain",
  "internal",
  "intranet",
  "lan",
  "home.arpa",
  "corp",
  "private",
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

interface V4Range {
  base: string;
  bits: number;
  why: string;
}

/** Ranges that must never be reachable from a server-side POST. The metadata entry is called
 *  out separately because that is the credential-theft path, not just an internal probe. */
const BLOCKED_V4: V4Range[] = [
  { base: "0.0.0.0", bits: 8, why: "\"this network\" (0.0.0.0/8)" },
  { base: "10.0.0.0", bits: 8, why: "private (RFC1918 10/8)" },
  { base: "100.64.0.0", bits: 10, why: "carrier-grade NAT (100.64/10)" },
  { base: "127.0.0.0", bits: 8, why: "loopback (127/8)" },
  { base: "169.254.0.0", bits: 16, why: "link-local (169.254/16), which includes the cloud metadata endpoint" },
  { base: "172.16.0.0", bits: 12, why: "private (RFC1918 172.16/12)" },
  { base: "192.0.0.0", bits: 24, why: "IETF protocol assignments (192.0.0/24)" },
  { base: "192.0.2.0", bits: 24, why: "documentation (TEST-NET-1)" },
  { base: "192.88.99.0", bits: 24, why: "6to4 relay anycast (192.88.99/24)" },
  { base: "192.168.0.0", bits: 16, why: "private (RFC1918 192.168/16)" },
  { base: "198.18.0.0", bits: 15, why: "benchmarking (198.18/15)" },
  { base: "198.51.100.0", bits: 24, why: "documentation (TEST-NET-2)" },
  { base: "203.0.113.0", bits: 24, why: "documentation (TEST-NET-3)" },
  { base: "224.0.0.0", bits: 4, why: "multicast (224/4)" },
  { base: "240.0.0.0", bits: 4, why: "reserved (240/4)" },
];

function inV4Range(value: number, range: V4Range): boolean {
  const base = ipv4ToInt(range.base);
  if (base === null) return false;
  const mask = range.bits === 0 ? 0 : (0xffffffff << (32 - range.bits)) >>> 0;
  return (value & mask) === (base & mask);
}

function blockedIpv4(ip: string): string | null {
  const value = ipv4ToInt(ip);
  if (value === null) return null;
  for (const range of BLOCKED_V4) {
    if (inV4Range(value, range)) return range.why;
  }
  return null;
}

function parseIpv6(ip: string): number[] | null {
  const [headRaw, tailRaw] = ip.split("%")[0]!.split("::");
  const head = headRaw ? headRaw.split(":") : [];
  const tail = tailRaw !== undefined && tailRaw !== "" ? tailRaw.split(":") : [];
  if (ip.split("::").length > 2) return null;
  const expand = (group: string[]): number[] => {
    const out: number[] = [];
    for (const [index, part] of group.entries()) {
      if (part.includes(".")) {
        // Embedded IPv4 tail (::ffff:127.0.0.1 and friends) occupies two hextets.
        const v4 = ipv4ToInt(part);
        if (v4 === null || index !== group.length - 1) return [];
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
        continue;
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return [];
      out.push(parseInt(part, 16));
    }
    return out;
  };
  const headParts = expand(head);
  const tailParts = expand(tail);
  if (headRaw && headParts.length !== head.length && !headRaw.includes(".")) return null;
  const missing = 8 - headParts.length - tailParts.length;
  if (tailRaw === undefined) {
    if (headParts.length !== 8) return null;
    return headParts;
  }
  if (missing < 0) return null;
  return [...headParts, ...new Array<number>(missing).fill(0), ...tailParts];
}

function blockedIpv6(ip: string): string | null {
  const hextets = parseIpv6(ip);
  if (!hextets) return null;
  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0] = hextets;
  const allZeroHead = hextets.slice(0, 7).every((h) => h === 0);

  const embeddedV4 = (): string | null => {
    const value = ((h4 & 0xffff) * 0x10000 + (h5 & 0xffff)) >>> 0;
    const dotted = [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff].join(".");
    return blockedIpv4(dotted);
  };

  if (hextets.every((h) => h === 0)) return "unspecified address (::)";
  if (allZeroHead && hextets[7] === 1) return "loopback (::1)";
  if ((h0 & 0xfe00) === 0xfc00) return "unique local (fc00::/7)";
  if ((h0 & 0xffc0) === 0xfe80) return "link-local (fe80::/10)";
  if ((h0 & 0xff00) === 0xff00) return "multicast (ff00::/8)";
  if (h0 === 0x2001 && h1 === 0x0db8) return "documentation (2001:db8::/32)";
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return "discard-only (100::/64)";
  // IPv4-mapped (::ffff:0:0/96), NAT64 (64:ff9b::/96) and 6to4 (2002::/16) all carry a v4
  // address that the kernel will ultimately talk to, so judge the inner address, not the shell.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) return embeddedV4();
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return embeddedV4();
  if (h0 === 0x2002) return embeddedV4() ?? "6to4 (2002::/16)";
  if (h0 === 0x2001 && h1 === 0) return "Teredo (2001::/32)";
  return null;
}

/** Returns a human-readable reason when the address must not be called, else null. */
export function describeBlockedAddress(ip: string): string | null {
  const stripped = ip.trim().replace(/^\[(.*)\]$/, "$1").split("%")[0]!;
  const family = isIP(stripped);
  if (family === 4) return blockedIpv4(stripped);
  if (family === 6) return blockedIpv6(stripped);
  return null;
}

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1").replace(/\.+$/, "");
}

function reject(code: string, message: string): never {
  throw new WebhookUrlRejected(code, message);
}

/**
 * Synchronous checks: what the URL literally is. No network access, so this is safe to call
 * on the submit path before any job is created.
 */
export function validateWebhookUrl(raw: string, options: { allowPrivateTargets?: boolean } = {}): WebhookUrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return reject("WEBHOOK_URL_INVALID", "webhook_url is not a valid absolute URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return reject("WEBHOOK_URL_SCHEME", `webhook_url must use http or https, got "${url.protocol.replace(":", "")}".`);
  }
  if (url.username || url.password) {
    return reject("WEBHOOK_URL_CREDENTIALS", "webhook_url must not embed credentials.");
  }
  const hostname = normalizeHostname(url.hostname);
  if (!hostname) return reject("WEBHOOK_URL_HOST_MISSING", "webhook_url has no host.");

  const literal = isIP(hostname) ? hostname : null;
  if (!literal) {
    if (!options.allowPrivateTargets && RESERVED_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))) {
      return reject("WEBHOOK_URL_RESERVED_HOST", `webhook_url host "${hostname}" is a private-network name and cannot be called.`);
    }
    return { url, hostname, literalAddress: null };
  }

  const blocked = options.allowPrivateTargets ? null : describeBlockedAddress(literal);
  if (blocked) {
    return reject("WEBHOOK_URL_PRIVATE_TARGET", `webhook_url host ${literal} is not a public address: ${blocked}.`);
  }
  return { url, hostname, literalAddress: literal };
}

async function defaultResolve(hostname: string): Promise<string[]> {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return answers.map((answer) => answer.address);
}

/**
 * Asynchronous checks: what the name currently resolves to. Called immediately before the
 * POST so the decision is made against the address we are about to use, not against a record
 * cached when the job was submitted minutes ago.
 */
export async function resolveWebhookTarget(raw: string, options: ResolveOptions = {}): Promise<ResolvedTarget> {
  const checked = validateWebhookUrl(raw, options);
  if (checked.literalAddress) {
    return { ...checked, addresses: [checked.literalAddress] };
  }
  const resolve = options.resolve ?? defaultResolve;
  let addresses: string[];
  try {
    addresses = await resolve(checked.hostname);
  } catch (err) {
    return reject(
      "WEBHOOK_URL_UNRESOLVABLE",
      `webhook_url host "${checked.hostname}" could not be resolved: ${(err as Error).message}`,
    );
  }
  if (addresses.length === 0) {
    return reject("WEBHOOK_URL_UNRESOLVABLE", `webhook_url host "${checked.hostname}" resolved to no addresses.`);
  }
  if (!options.allowPrivateTargets) {
    for (const address of addresses) {
      const blocked = describeBlockedAddress(address);
      if (blocked) {
        return reject(
          "WEBHOOK_URL_PRIVATE_TARGET",
          `webhook_url host "${checked.hostname}" resolves to ${address}, which is not a public address: ${blocked}.`,
        );
      }
    }
  }
  return { ...checked, addresses };
}
