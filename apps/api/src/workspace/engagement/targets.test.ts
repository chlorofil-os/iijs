// WS-05 engagement: the request-forgery guard of the webhook and Web Push targets (targets.ts,
// OQ-82). Each refused address range, the URL forms that spell a loopback address, a DNS name that
// resolves to a private address (at registration and at delivery), the pinned connection and a
// redirect that is not followed. The connection tests run a plain HTTP server on loopback, with a
// policy widened to reach it; AP-00's policy is https and public addresses only.
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { NotifyError } from "../../platform/notify/index.js";
import type { HandlerRequest } from "../http.js";
import { GRACE, caller, setup } from "./harness.js";
import { ALLOWED_PORTS, TargetRefused, checkTarget, defaultTargetPolicy, guardedFetch, isPublicAddress, targetProblem, webhookTransport } from "./index.js";
import type { ResolvedAddress, Resolver, TargetPolicy } from "./index.js";

const family = (address: string): 4 | 6 => (address.includes(":") ? 6 : 4);

/** A resolver over a fixed table, counting its calls. */
function table(entries: Record<string, string[]>): Resolver & { calls: string[] } {
  const calls: string[] = [];
  const resolve = async (host: string): Promise<ResolvedAddress[]> => {
    calls.push(host);
    const found = entries[host];
    if (found === undefined) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return found.map((address) => ({ address, family: family(address) }));
  };
  return Object.assign(resolve, { calls });
}

const PUBLIC = "93.184.215.14";
const PUBLIC_V6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";

describe("isPublicAddress", () => {
  it.each([
    ["0.0.0.0", "this network"],
    ["0.1.2.3", "this network"],
    ["10.0.0.1", "private 10/8"],
    ["100.64.0.1", "CGNAT"],
    ["100.127.255.254", "CGNAT"],
    ["127.0.0.1", "loopback"],
    ["127.255.0.9", "loopback"],
    ["169.254.169.254", "link-local (metadata)"],
    ["172.16.0.1", "private 172.16/12"],
    ["172.31.255.255", "private 172.16/12"],
    ["192.0.0.8", "IETF protocol assignments"],
    ["192.0.2.10", "documentation"],
    ["192.88.99.1", "6to4 relay"],
    ["192.168.1.1", "private 192.168/16"],
    ["198.18.0.1", "benchmarking"],
    ["198.51.100.7", "documentation"],
    ["203.0.113.9", "documentation"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.250", "multicast"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "broadcast"],
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["0:0:0:0:0:0:0:1", "loopback, long form"],
    ["fe80::1", "link-local"],
    ["fe80::1%eth0", "scoped link-local"],
    ["fec0::1", "site-local"],
    ["fc00::1", "unique-local"],
    ["fd12:3456:789a::1", "unique-local"],
    ["ff02::1", "multicast"],
    ["::ffff:127.0.0.1", "IPv4-mapped loopback"],
    ["::ffff:7f00:1", "IPv4-mapped loopback, hex"],
    ["::ffff:10.0.0.1", "IPv4-mapped private"],
    ["::ffff:93.184.215.14", "IPv4-mapped, even of a public address"],
    ["::127.0.0.1", "IPv4-compatible"],
    ["64:ff9b::a00:1", "NAT64"],
    ["100::1", "discard"],
    ["2001::1", "Teredo"],
    ["2001:db8::1", "documentation"],
    ["2002:7f00:1::1", "6to4"],
    ["3fff::1", "documentation"],
    ["not-an-address", "not an address"],
    ["", "empty"],
  ])("refuses %s (%s)", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([PUBLIC, "8.8.8.8", "1.1.1.1", "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1", "192.169.0.1", PUBLIC_V6, "2a00:1450:4001:82a::200e"])(
    "allows the public address %s",
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});

describe("checkTarget", () => {
  const dns = table({
    "hooks.example.com": [PUBLIC],
    "v6.example.com": [PUBLIC_V6],
    "internal.example.com": ["10.1.2.3"],
    "mixed.example.com": [PUBLIC, "192.168.0.10"],
    "mapped.example.com": ["::ffff:127.0.0.1"],
    "metadata.example.com": ["169.254.169.254"],
    localhost: ["127.0.0.1", "::1"],
    "none.example.com": [],
  });
  const policy = defaultTargetPolicy(dns);
  const refusedFor = async (url: string): Promise<string> => {
    try {
      await checkTarget(url, policy);
    } catch (error) {
      if (error instanceof TargetRefused) return error.reason;
      throw error;
    }
    throw new Error(`${url} was allowed`);
  };

  it("allows a public https target on the default port or an allowed one", async () => {
    expect(ALLOWED_PORTS).toEqual([443, 8443]);
    expect((await checkTarget("https://hooks.example.com/c", policy)).addresses).toEqual([{ address: PUBLIC, family: 4 }]);
    expect((await checkTarget("https://hooks.example.com:443/c", policy)).url.port).toBe("");
    await expect(checkTarget("https://hooks.example.com:8443/c", policy)).resolves.toBeDefined();
    await expect(checkTarget("https://v6.example.com/c", policy)).resolves.toBeDefined();
    await expect(checkTarget(`https://${PUBLIC}/c`, policy)).resolves.toBeDefined();
  });

  it("refuses http, credentials in the URL and any other port", async () => {
    expect(await refusedFor("http://hooks.example.com/c")).toBe("not https");
    expect(await refusedFor("ftp://hooks.example.com/c")).toBe("not https");
    expect(await refusedFor("https://user:pass@hooks.example.com/c")).toBe("credentials in the URL");
    expect(await refusedFor("https://user@hooks.example.com/c")).toBe("credentials in the URL");
    expect(await refusedFor("https://hooks.example.com:80/c")).toBe("port not allowed");
    expect(await refusedFor("https://hooks.example.com:22/c")).toBe("port not allowed");
    expect(await refusedFor("not a url")).toBe("not a URL");
  });

  it.each([
    "https://127.0.0.1/c",
    "https://127.1/c",
    "https://2130706433/c",
    "https://0x7f000001/c",
    "https://0177.0.0.1/c",
    "https://[::1]/c",
    "https://[::ffff:127.0.0.1]/c",
    "https://[::ffff:7f00:1]/c",
    "https://[fe80::1]/c",
    "https://[fd00::1]/c",
    "https://10.0.0.1/c",
    "https://100.64.1.1/c",
    "https://169.254.169.254/latest/meta-data",
    "https://224.0.0.1/c",
  ])("refuses the address target %s without resolving it", async (url) => {
    const before = dns.calls.length;
    expect(await refusedFor(url)).toBe("host is not on the public internet");
    expect(dns.calls.length).toBe(before);
  });

  it.each(["internal.example.com", "mixed.example.com", "mapped.example.com", "metadata.example.com", "localhost", "none.example.com", "unknown.example.com"])(
    "refuses a name that resolves to an address that is not public, or to none: %s",
    async (host) => {
      // One answer for every case: the reply tells nothing of the DNS beyond "refused".
      expect(await refusedFor(`https://${host}/c`)).toBe("host is not on the public internet");
    },
  );

  it("gives the field-error detail at registration", async () => {
    expect(await targetProblem("https://hooks.example.com/c", policy)).toBeNull();
    expect(await targetProblem("https://internal.example.com/c", policy)).toBe("is refused: host is not on the public internet");
  });
});

describe("registration of a webhook channel", () => {
  const SECRET = "0123456789abcdef-signing";
  const req = (part: Partial<HandlerRequest>): HandlerRequest => ({ params: {}, query: {}, headers: {}, ...part });

  it("refuses a URL whose host resolves to a private address, on create and on patch", async () => {
    const h = await setup();
    h.dns.set("hooks.internal.example", ["192.168.10.5"]);
    const created = await h.engagement.handlers.createChannel(
      req({ body: { kind: "webhook", config: { url: "https://hooks.internal.example/c", secret: SECRET } }, caller: caller(GRACE) }),
    );
    expect(created.status).toBe(400);
    expect((created.body as { errors: { pointer: string; detail: string }[] }).errors[0]).toEqual({
      pointer: "/config/url",
      detail: "url is refused: host is not on the public internet",
    });
    expect(h.repository.state.channels.size).toBe(0);

    const ok = await h.engagement.handlers.createChannel(
      req({ body: { kind: "webhook", config: { url: "https://hooks.example.com/c", secret: SECRET } }, caller: caller(GRACE) }),
    );
    expect(ok.status).toBe(201);
    const id = String((ok.body as { id: string }).id);
    for (const url of ["https://hooks.internal.example/d", "https://user:pw@hooks.example.com/d", "https://hooks.example.com:9443/d", "https://[::1]/d"]) {
      const patched = await h.engagement.handlers.updateChannel(req({ params: { channelId: id }, body: { config: { url } }, caller: caller(GRACE) }));
      expect(patched.status, url).toBe(400);
      expect((patched.body as { errors: { pointer: string }[] }).errors[0]?.pointer).toBe("/config/url");
    }
    expect(h.repository.state.channels.get(id)?.config).toEqual({ url: "https://hooks.example.com/c" });
  });
});

// ---------------------------------------------------------------- the connection

interface Hit {
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function serve(answer: (hit: Hit) => { status: number; headers?: Record<string, string> }): Promise<{ port: number; hits: Hit[] }> {
  const hits: Hit[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const hit = { url: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks).toString("utf8") };
      hits.push(hit);
      const { status, headers } = answer(hit);
      response.writeHead(status, headers).end("answer");
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, hits };
}

/** Plain HTTP to loopback on `ports`: the transport under test, AP-00 widened to reach a local server. */
function loopbackPolicy(resolve: Resolver, ports: number[], allow: (address: string) => boolean = (a) => a === "127.0.0.1"): TargetPolicy {
  return { scheme: "http:", ports, resolve, addressAllowed: allow };
}

const POST = (body: string) => ({ method: "POST" as const, headers: { "content-type": "application/json" }, body });

describe("guardedFetch", () => {
  it("connects to the address it checked, sending the name as the host", async () => {
    const { port, hits } = await serve(() => ({ status: 204 }));
    const dns = table({ "hooks.test": ["127.0.0.1"] });
    const fetch = guardedFetch(loopbackPolicy(dns, [port]));
    const response = await fetch(`http://hooks.test:${port}/c`, POST('{"a":1}'));
    expect(response).toEqual({ ok: true, status: 204 });
    expect(dns.calls).toEqual(["hooks.test"]);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.headers.host).toBe(`hooks.test:${port}`);
    expect(hits[0]?.body).toBe('{"a":1}');
  });

  it("does not follow a redirect", async () => {
    const elsewhere = await serve(() => ({ status: 200 }));
    const { port, hits } = await serve(() => ({ status: 302, headers: { location: `http://127.0.0.1:${elsewhere.port}/inside` } }));
    const fetch = guardedFetch(loopbackPolicy(table({ "hooks.test": ["127.0.0.1"] }), [port, elsewhere.port]));
    const response = await fetch(`http://hooks.test:${port}/c`, POST("{}"));
    expect(response).toEqual({ ok: false, status: 302 });
    expect(hits).toHaveLength(1);
    expect(elsewhere.hits).toHaveLength(0);
  });

  it("checks again at delivery: a name that now resolves to a private address is refused before any connection", async () => {
    const { port, hits } = await serve(() => ({ status: 200 }));
    // Registered while it resolved to a public address; the DNS now answers loopback (rebinding).
    const answers: Record<string, string[]> = { "hooks.test": [PUBLIC] };
    const dns: Resolver = async (host) => (answers[host] ?? []).map((address) => ({ address, family: family(address) }));
    const policy: TargetPolicy = { ...loopbackPolicy(dns, [port]), addressAllowed: isPublicAddress };
    expect(await targetProblem(`http://hooks.test:${port}/c`, policy)).toBeNull();
    answers["hooks.test"] = ["127.0.0.1"];
    await expect(guardedFetch(policy)(`http://hooks.test:${port}/c`, POST("{}"))).rejects.toBeInstanceOf(TargetRefused);
    answers["hooks.test"] = [PUBLIC, "127.0.0.1"];
    await expect(guardedFetch(policy)(`http://hooks.test:${port}/c`, POST("{}"))).rejects.toBeInstanceOf(TargetRefused);
    await expect(guardedFetch(policy)(`http://127.0.0.1:${port}/c`, POST("{}"))).rejects.toBeInstanceOf(TargetRefused);
    expect(hits).toHaveLength(0);
  });

  it("the webhook transport over it fails a refused target as invalid_target and sends nothing", async () => {
    const { port, hits } = await serve(() => ({ status: 200 }));
    const policy: TargetPolicy = { ...loopbackPolicy(table({ "hooks.test": ["127.0.0.1"] }), [port]), addressAllowed: isPublicAddress };
    const transport = webhookTransport(guardedFetch(policy));
    const channel = { id: "c1", kind: "webhook" as const, target: "user" as const, ownerUserId: GRACE, workspaceId: null, config: { url: `http://hooks.test:${port}/c` }, secrets: { secret: "0123456789abcdef" } };
    const message = { deliveryId: "d1", isTest: true, notificationId: null, workspaceId: null, kind: "test", level: "info" as const, text: "Test", cardId: null };
    const failure = await transport.deliver(channel, message, new AbortController().signal).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NotifyError);
    expect((failure as NotifyError).kind).toBe("invalid_target");
    expect(hits).toHaveLength(0);
  });

  it("the default policy refuses plain http and every non-public target, before any connection", async () => {
    const fetch = guardedFetch(defaultTargetPolicy(table({ "hooks.test": ["127.0.0.1"] })));
    await expect(fetch("http://hooks.example.com/c", POST("{}"))).rejects.toBeInstanceOf(TargetRefused);
    await expect(fetch("https://hooks.test/c", POST("{}"))).rejects.toBeInstanceOf(TargetRefused);
    await expect(fetch("https://[::ffff:127.0.0.1]/c", POST("{}"))).rejects.toBeInstanceOf(TargetRefused);
  });
});
