// WS-05 engagement: the request-forgery guard of every outgoing request of the unit (webhook
// channels and Web Push endpoints; both URLs are given by a user). OQ-82.
//
//  - A target is `https:` with no user name or password in it, on the default port or one of
//    `ALLOWED_PORTS` (confirm: 8443 besides 443).
//  - Its host, an address or a DNS name, must stand only for public addresses: every address a
//    name resolves to is checked, and one that is loopback, private, link-local, CGNAT, multicast,
//    reserved or documentation (IPv4), or outside the global unicast 2000::/3 or in its special
//    ranges (IPv6; so `::1`, unique-local, link-local, IPv4-mapped and -compatible, NAT64, 6to4 and
//    Teredo forms) refuses the whole target.
//  - It is checked when a channel or a subscription is registered (a field error) and again at
//    each delivery, where the request connects only to the address that was just checked: the
//    name is resolved once, the socket's lookup answers that address alone (TLS still checks the
//    certificate against the name), and the address the socket connected to is checked once more.
//    A DNS answer that changes between registration and delivery (rebinding) is refused then.
//  - Redirects are never followed: a 3xx is the answer of the request (a failed delivery).
//
// Node built-ins only (dns, net, http, https).
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction, Socket } from "node:net";
import type { FetchLike } from "./types.js";

/** Ports a target may name: the https default and 8443. (confirm, OQ-82) */
export const ALLOWED_PORTS: readonly number[] = [443, 8443];

/** Time the resolution of a target's name may take. (confirm) */
const RESOLVE_TIMEOUT_MS = 5_000;

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Resolves a DNS name to every address it stands for. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

/**
 * What a target may be. AP-00 uses `defaultTargetPolicy()`; tests replace the resolver, and the
 * guard's own tests widen `addressAllowed` and `scheme` to reach a server on loopback.
 */
export interface TargetPolicy {
  scheme: "https:" | "http:";
  ports: readonly number[];
  resolve: Resolver;
  addressAllowed: (address: string) => boolean;
}

/** The system resolver (getaddrinfo, as a connection would use), every address, in its order. */
export const systemResolver: Resolver = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 }));

export function defaultTargetPolicy(resolve: Resolver = systemResolver): TargetPolicy {
  return { scheme: "https:", ports: ALLOWED_PORTS, resolve, addressAllowed: isPublicAddress };
}

/** A refused target. `reason` is a fixed text: never an address or a resolved name. */
export class TargetRefused extends Error {
  constructor(readonly reason: string) {
    super(`target refused: ${reason}`);
    this.name = "TargetRefused";
  }
}

// ---------------------------------------------------------------- addresses

function ipv4Bytes(text: string): number[] | null {
  if (isIP(text) !== 4) return null;
  return text.split(".").map(Number);
}

/** The 16 bytes of an IPv6 address; null for anything else and for a scoped one (`%zone`). */
function ipv6Bytes(text: string): number[] | null {
  if (text.includes("%") || isIP(text) !== 6) return null;
  let head = text;
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = ipv4Bytes(tail);
    if (v4 === null) return null;
    head = `${text.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const [left = "", right] = head.split("::");
  const groupsOf = (part: string) => (part === "" ? [] : part.split(":"));
  const l = groupsOf(left);
  const r = right === undefined ? [] : groupsOf(right);
  const fill = right === undefined ? 0 : 8 - l.length - r.length;
  const groups = [...l, ...Array<string>(Math.max(fill, 0)).fill("0"), ...r].map((group) => parseInt(group, 16));
  if (groups.length !== 8 || groups.some((group) => Number.isNaN(group))) return null;
  return groups.flatMap((group) => [group >> 8, group & 0xff]);
}

function inPrefix(bytes: readonly number[], prefix: readonly number[], bits: number): boolean {
  for (let i = 0; i < bits; i++) {
    const byte = i >> 3;
    const mask = 0x80 >> (i & 7);
    if (((bytes[byte] ?? 0) & mask) !== ((prefix[byte] ?? 0) & mask)) return false;
  }
  return true;
}

/** IPv4 ranges that are not the public internet (RFC 6890 and the multicast / reserved blocks). */
const V4_REFUSED: ReadonlyArray<readonly [number[], number]> = [
  [[0, 0, 0, 0], 8], // "this network"
  [[10, 0, 0, 0], 8], // private
  [[100, 64, 0, 0], 10], // CGNAT (shared address space)
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local (cloud metadata services)
  [[172, 16, 0, 0], 12], // private
  [[192, 0, 0, 0], 24], // IETF protocol assignments
  [[192, 0, 2, 0], 24], // documentation
  [[192, 88, 99, 0], 24], // 6to4 relay anycast
  [[192, 168, 0, 0], 16], // private
  [[198, 18, 0, 0], 15], // benchmarking
  [[198, 51, 100, 0], 24], // documentation
  [[203, 0, 113, 0], 24], // documentation
  [[224, 0, 0, 0], 4], // multicast
  [[240, 0, 0, 0], 4], // reserved and broadcast
];

/** Special ranges inside the global unicast 2000::/3. */
const V6_REFUSED: ReadonlyArray<readonly [number[], number]> = [
  [[0x20, 0x01, 0x00, 0x00], 23], // IETF protocol assignments (Teredo 2001::/32, ORCHID)
  [[0x20, 0x01, 0x0d, 0xb8], 32], // documentation
  [[0x20, 0x02], 16], // 6to4 (embeds an IPv4 address)
  [[0x3f, 0xff, 0x00], 20], // documentation (RFC 9637)
];

/**
 * Whether `address` is a public internet address. IPv6 must be global unicast (2000::/3) outside
 * its special ranges, which refuses every form that embeds or maps an IPv4 address.
 */
export function isPublicAddress(address: string): boolean {
  const v4 = ipv4Bytes(address);
  if (v4 !== null) return !V4_REFUSED.some(([prefix, bits]) => inPrefix(v4, prefix, bits));
  const v6 = ipv6Bytes(address);
  if (v6 === null) return false;
  if (!inPrefix(v6, [0x20], 3)) return false;
  return !V6_REFUSED.some(([prefix, bits]) => inPrefix(v6, prefix, bits));
}

/** The same address in two spellings (`::1` and `0:0:0:0:0:0:0:1`). */
function sameAddress(a: string, b: string): boolean {
  const x = ipv4Bytes(a) ?? ipv6Bytes(a);
  const y = ipv4Bytes(b) ?? ipv6Bytes(b);
  return x !== null && y !== null && x.length === y.length && x.every((byte, i) => byte === y[i]);
}

// ---------------------------------------------------------------- targets

export interface CheckedTarget {
  url: URL;
  /** Every address the host stands for, each allowed; the request connects to the first. */
  addresses: ResolvedAddress[];
}

/** Refused for its form, before any resolution. */
function parsed(raw: string, policy: TargetPolicy): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TargetRefused("not a URL");
  }
  if (url.protocol !== policy.scheme) throw new TargetRefused(`not ${policy.scheme.slice(0, -1)}`);
  if (url.username !== "" || url.password !== "") throw new TargetRefused("credentials in the URL");
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (!policy.ports.includes(port)) throw new TargetRefused("port not allowed");
  if (url.hostname === "") throw new TargetRefused("no host");
  return url;
}

const NOT_PUBLIC = "host is not on the public internet";

async function resolved(host: string, policy: TargetPolicy): Promise<ResolvedAddress[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TargetRefused(NOT_PUBLIC)), RESOLVE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([policy.resolve(host), timeout]);
  } catch (error) {
    if (error instanceof TargetRefused) throw error;
    // A name that does not resolve gets the same answer as a private one: no oracle of the DNS.
    throw new TargetRefused(NOT_PUBLIC);
  } finally {
    clearTimeout(timer);
  }
}

/** The target, resolved, every address allowed; else TargetRefused. */
export async function checkTarget(raw: string, policy: TargetPolicy): Promise<CheckedTarget> {
  const url = parsed(raw, policy);
  // WHATWG URL has normalised the host (`127.1`, `0x7f000001` → 127.0.0.1); IPv6 is in brackets.
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  const family = isIP(host);
  const addresses: ResolvedAddress[] = family === 0 ? await resolved(host, policy) : [{ address: host, family: family === 6 ? 6 : 4 }];
  if (addresses.length === 0 || !addresses.every((entry) => policy.addressAllowed(entry.address))) throw new TargetRefused(NOT_PUBLIC);
  return { url, addresses };
}

/** The field-error detail of a refused target, or null for an allowed one (registration). */
export async function targetProblem(raw: string, policy: TargetPolicy): Promise<string | null> {
  try {
    await checkTarget(raw, policy);
    return null;
  } catch (error) {
    if (error instanceof TargetRefused) return `is refused: ${error.reason}`;
    throw error;
  }
}

/**
 * A FetchLike that checks the target at each request and connects only to the address it
 * checked. Redirects are not followed; the response body is not read.
 */
export function guardedFetch(policy: TargetPolicy): FetchLike {
  return async (raw, init) => {
    const target = await checkTarget(raw, policy);
    const pinned = target.addresses[0]!;
    // The socket asks this lookup instead of the DNS: the checked address, nothing else.
    const lookup: LookupFunction = (_hostname, options, callback) => {
      if (options.all === true) callback(null, [{ address: pinned.address, family: pinned.family }]);
      else callback(null, pinned.address, pinned.family);
    };
    const body = typeof init.body === "string" ? Buffer.from(init.body, "utf8") : Buffer.from(init.body);
    const send = policy.scheme === "https:" ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const request = send(
        target.url,
        {
          method: init.method,
          headers: { ...init.headers, "content-length": String(body.length) },
          lookup,
          agent: false,
          ...(init.signal === undefined ? {} : { signal: init.signal }),
        },
        (response) => {
          const status = response.statusCode ?? 0;
          response.destroy();
          resolve({ ok: status >= 200 && status < 300, status });
        },
      );
      const verify = (socket: Socket) => {
        const remote = socket.remoteAddress ?? "";
        if (!sameAddress(remote, pinned.address) || !policy.addressAllowed(remote)) {
          request.destroy(new TargetRefused("connected address is not the checked one"));
        }
      };
      request.once("socket", (socket: Socket) => {
        if (socket.connecting) socket.once("connect", () => verify(socket));
        else verify(socket);
      });
      request.once("error", reject);
      request.end(body);
    });
  };
}
