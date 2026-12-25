// WS-05 engagement: the doubles the unit's tests run against (no database, no pg-boss, no network).
// A FakeJobs that keeps the AP-08 semantics the unit relies on (startAfter, retries with backoff up
// to retryLimit, then the dead-letter queue), a reversible stand-in for AP-06 field encryption,
// a fixed people directory and a capturing fetch. Imported by the tests only, never by index.ts.
import { DEFAULT_RETRY } from "../../platform/jobs/index.js";
import type { EnqueueOptions, JobContext, JobOutcome, Jobs, QueueDef } from "../../platform/jobs/index.js";
import type { Db } from "../../platform/db/index.js";
import { logger } from "../../platform/observability/index.js";
import type { Caller } from "../http.js";
import { NO_ACCESS, createInMemoryWorkspaceRepository, createStoreHandlers } from "../store/index.js";
import type { AccessView, Held, WorkspaceAccess, WorkspaceRepository } from "../store/index.js";
import type { Role } from "../http.js";
import { createEngagement, createInMemoryEngagementRepository, defaultTargetPolicy } from "./index.js";
import type { Audience, Engagement, FetchLike, InMemoryEngagementRepository, Person, WebPushKeys } from "./index.js";

export const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
export const CHILD = "12345678-1234-4567-89ab-123456789abc";
export const GRANDCHILD = "22345678-1234-4567-89ab-123456789abc";

export const ADA = "0190a000-0000-7000-8000-0000000000a1";
export const GRACE = "0190a000-0000-7000-8000-0000000000b2";
export const LINUS = "0190a000-0000-7000-8000-0000000000c3";

export function caller(userId: string): Caller {
  return { userId, roles: ["agent"], actor: { kind: "agent", userId }, sessionId: null, via: "development", staff: false };
}

/** A clock the test moves by hand. */
export class Clock {
  constructor(public current: Date = new Date("2026-11-01T06:00:00.000Z")) {}
  now = (): Date => new Date(this.current.getTime());
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
  set(iso: string): void {
    this.current = new Date(iso);
  }
}

interface FakeJob {
  id: string;
  queue: string;
  payload: object;
  startAfter: number;
  retryCount: number;
}

/** AP-08 Jobs in memory: the test drains due jobs; a failed job comes back after its backoff. */
export class FakeJobs implements Jobs {
  readonly queues = new Map<string, QueueDef<object>>();
  readonly waiting: FakeJob[] = [];
  /** Dead-letter queue name → the payloads that landed there. */
  readonly dead = new Map<string, object[]>();
  /** Queue name → the delay (seconds) before each retry, in order. */
  readonly retryDelays = new Map<string, number[]>();
  private seq = 0;

  constructor(private readonly clock: Clock) {}

  defineQueue<P extends object>(def: QueueDef<P>): QueueDef<P> {
    if (this.queues.has(def.name)) throw new Error(`queue ${def.name} defined twice`);
    this.queues.set(def.name, def as unknown as QueueDef<object>);
    return def;
  }

  async enqueue<P extends object>(_trx: Db | null, queue: QueueDef<P>, payload: P, opts?: EnqueueOptions): Promise<string | null> {
    const parsed = queue.schema.parse(payload);
    const id = `job-${++this.seq}`;
    this.waiting.push({ id, queue: queue.name, payload: parsed, startAfter: opts?.startAfter?.getTime() ?? 0, retryCount: 0 });
    return id;
  }

  async latestState(): Promise<JobOutcome | null> {
    return null;
  }

  schedule(): void {}
  async start(): Promise<void> {}
  async startWorkers(): Promise<void> {}
  async stop(): Promise<void> {}

  /** Waiting jobs of `queue`. */
  pending(queue: string): FakeJob[] {
    return this.waiting.filter((job) => job.queue === queue);
  }

  /** Runs every job due now (and the jobs those enqueue when due), oldest first. */
  async drain(): Promise<void> {
    for (;;) {
      const now = this.clock.now().getTime();
      const index = this.waiting.findIndex((job) => job.startAfter <= now);
      if (index < 0) return;
      const [job] = this.waiting.splice(index, 1);
      if (job === undefined) return;
      await this.run(job);
    }
  }

  /** Moves the clock to each next waiting job and runs it, until none is left. */
  async drainAll(): Promise<void> {
    for (let guard = 0; guard < 1000 && this.waiting.length > 0; guard++) {
      const next = Math.min(...this.waiting.map((job) => job.startAfter));
      if (next > this.clock.now().getTime()) this.clock.set(new Date(next).toISOString());
      await this.drain();
    }
  }

  private async run(job: FakeJob): Promise<void> {
    const def = this.queues.get(job.queue);
    if (def === undefined) throw new Error(`no queue ${job.queue}`);
    const ctx: JobContext = {
      jobId: job.id,
      queue: job.queue,
      retryCount: job.retryCount,
      signal: new AbortController().signal,
      actor: { kind: "system" },
      withTransaction: (fn) => fn(null as unknown as Db),
      logger,
    };
    try {
      await def.handler(def.schema.parse(job.payload), ctx);
    } catch {
      if (job.retryCount < def.retryLimit) {
        // pg-boss retryBackoff: the delay doubles from retryDelay, capped (AP-08 DEFAULT_RETRY).
        const delay = def.retryBackoff
          ? Math.min(DEFAULT_RETRY.retryDelaySeconds * 2 ** job.retryCount, DEFAULT_RETRY.retryDelayMaxSeconds)
          : DEFAULT_RETRY.retryDelaySeconds;
        const delays = this.retryDelays.get(job.queue) ?? [];
        delays.push(delay);
        this.retryDelays.set(job.queue, delays);
        this.waiting.push({ ...job, retryCount: job.retryCount + 1, startAfter: this.clock.now().getTime() + delay * 1000 });
      } else {
        const list = this.dead.get(def.deadLetter) ?? [];
        list.push(job.payload);
        this.dead.set(def.deadLetter, list);
      }
    }
  }
}

/** A reversible stand-in for AP-06 encryptField / decryptField (not encryption: tests only). */
export const fakeCrypto = {
  encryptField: async (plain: string): Promise<Uint8Array> => new Uint8Array(Buffer.from(`enc:${Buffer.from(plain).toString("base64")}`)),
  decryptField: async (blob: Uint8Array): Promise<string> =>
    Buffer.from(Buffer.from(blob).toString("utf8").slice("enc:".length), "base64").toString("utf8"),
};

/**
 * The people of each workspace (the audience port AP-00 fills from WS-07, WS-04 and IAM-01); a workspace in
 * `archived` has nobody, as workspaceAudience answers for one archived by WS-07.
 */
export function fixedAudience(people: Record<string, Person[]>, archived: ReadonlySet<string> = new Set()): Audience {
  return {
    people: async (_trx, ws) => (archived.has(ws) ? [] : (people[ws] ?? [])),
    archived: async (_trx, ws) => archived.has(ws),
  };
}

/** A workspace-wide role (a member of a shared workspace). */
export const wholeWorkspace = (role: Role): AccessView => ({ workspace: { role, source: { kind: "workspace-owner" } }, cards: new Map() });

/** A role on card subtrees only (WS-04 grants). */
export function onCards(cards: Record<string, Role>): AccessView {
  return {
    workspace: null,
    cards: new Map(Object.entries(cards).map(([id, role]): [string, Held] => [id, { role, source: { kind: "grant", cardId: id } }])),
  };
}

/** The WS-01 access port with a fixed view per user (nothing for anyone else). */
export function fixedAccess(views: Record<string, AccessView>): WorkspaceAccess {
  return { view: async (caller) => views[caller.userId] ?? NO_ACCESS };
}

export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** A text body; "" for a binary one (see `raw`). */
  body: string;
  raw: string | Uint8Array;
}

/** A fetch that records each call and answers `status`. */
export function capturingFetch(status: () => number): { fetch: FetchLike; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: typeof init.body === "string" ? init.body : "", raw: init.body });
    return { ok: status() >= 200 && status() < 300, status: status() };
  };
  return { fetch, calls };
}

export interface Harness {
  clock: Clock;
  jobs: FakeJobs;
  store: WorkspaceRepository;
  repository: InMemoryEngagementRepository;
  engagement: Engagement;
  calls: FetchCall[];
  /** The status the webhook endpoint answers (change it in a test). */
  webhook: { status: number };
  /** The people port of the unit, the one `engagement` was built with. */
  audience: Audience;
  /** Workspaces archived by WS-07 (add one in a test). */
  archived: Set<string>;
  /**
   * The DNS of the forgery guard: host → addresses (set one in a test). A host not listed
   * resolves to PUBLIC_ADDRESS; no test reaches the real DNS.
   */
  dns: Map<string, string[]>;
}

/** A public address every unlisted host of the harness DNS resolves to. */
export const PUBLIC_ADDRESS = "93.184.215.14";

/** Ids that sort by creation, as UUID v7 do. */
function sequentialIds(): () => string {
  let n = 0;
  return () => {
    n++;
    return `0190b000-0000-7000-8000-${String(n).padStart(12, "0")}`;
  };
}

/**
 * A workspace WS with root → CHILD → GRANDCHILD, whose people are Ada, Grace and Linus, and the
 * engagement unit over in-memory doubles.
 */
export async function setup(options: { people?: Person[]; access?: WorkspaceAccess; webPush?: WebPushKeys } = {}): Promise<Harness> {
  const clock = new Clock();
  const jobs = new FakeJobs(clock);
  const store = createInMemoryWorkspaceRepository(clock.now);
  const storeHandlers = createStoreHandlers({ repository: store });
  const tree = {
    id: "root",
    title: "Book",
    autoTitle: false,
    type: "book",
    data: {},
    children: [
      {
        id: CHILD,
        title: "Client",
        autoTitle: false,
        type: "client",
        data: {},
        children: [{ id: GRANDCHILD, title: "Vehicle", autoTitle: false, type: "vehicle", data: {}, children: [] }],
      },
    ],
  };
  await store.transact(WS, { write: true, create: { title: "Book" } }, async () => undefined);
  const put = await storeHandlers.putDocument({ params: { ws: WS }, query: {}, headers: { "if-none-match": "*" }, body: { tree } });
  if (put.status !== 201) throw new Error(`setup: document PUT answered ${put.status}`);

  const people = options.people ?? [
    { id: GRACE, name: "Grace Hopper" },
    { id: ADA, name: "Ada Lovelace" },
    { id: LINUS, name: "Ada Lovelace" },
  ];
  const webhook = { status: 200 };
  const { fetch, calls } = capturingFetch(() => webhook.status);
  const repository = createInMemoryEngagementRepository();
  const archived = new Set<string>();
  const dns = new Map<string, string[]>();
  const targets = defaultTargetPolicy(async (host) =>
    (dns.get(host) ?? [PUBLIC_ADDRESS]).map((address) => ({ address, family: address.includes(":") ? (6 as const) : (4 as const) })));
  const audience = fixedAudience({ [WS]: people }, archived);
  const engagement = createEngagement({
    repository,
    store,
    audience,
    ...(options.access === undefined ? {} : { access: options.access }),
    ...(options.webPush === undefined ? {} : { webPush: options.webPush }),
    jobs,
    crypto: fakeCrypto,
    fetch,
    targets,
    now: clock.now,
    newId: sequentialIds(),
  });
  return { clock, jobs, store, repository, engagement, calls, webhook, audience, archived, dns };
}
