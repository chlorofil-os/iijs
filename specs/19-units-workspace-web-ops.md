# 19 — Unit Designs: workspace contract, client, delivery

HLD and LLD of units `WS-01`–`WS-07`, `WEB-01`–`WEB-12` and `OPS-01`–`OPS-06` as catalogued in [doc 14](14-module-dependency.md) §3.6–§3.8. Docs 07, 13 and `reference/quote-flow-rules.md` remain the rule source and win on any conflict; this document says where each rule lives and what it may call.

The ChloroFilOS contract (`contract/openapi.yaml`, `asyncapi.yaml` in the pinned framework checkout, doc 13 §6) is the authority for the wire format of the `WS-*` units. It was **not read** for this document: the `WS-*` sections describe responsibilities and storage and mark wire details *(per framework contract)*. No endpoint path is given here beyond those named in doc 13.

Code layout: `apps/api/src/workspace/<unit>/` (public interface = `index.ts`), `apps/web/src/app/<unit>/`. Workspace tables live in their own schema (called `workspace` below *(confirm name)*), separate from the eight domain schemas and from `pgboss`; domain rows are referenced by id only, never by FK.

---

## WS-01 `store` — workspace documents and the card tree (L0, L1)

**HLD:**

- **Purpose:** persist each workspace document and its cards so that the framework client can load, list and mutate a tree; be the only unit that writes card rows.
- **Owns:** `workspace.workspaces`, `workspace.cards`, `workspace.tombstones` *(table names confirm; the specs list "cards `rev`, `order_key COLLATE "C"`, tombstones", doc 13 §6)*.
- **Public interface:** contract routes for L0 document and L1 tree *(per framework contract)*; exported `getWorkspace`, `listChildren`, `applyCardWrite` (used by WS-02), `createWorkspace`, `deleteWorkspace` (used by WS-07).
- **Depends on:** base (AP-01, AP-02, AP-05, AP-07, AP-15, AP-18) · **Used by:** WS-02, WS-04, WS-05, WS-07
- **Requirements:** doc 13 §3, §6 Surface A, C-2, C-3; NFR-6 · **Phase:** P3

**LLD:**

- **Files:** `apps/api/src/workspace/store/{index.ts,repository.ts,routes.ts,types.ts}`; migration in `apps/api/db/migrations` (new numbered file for the workspace schema).

```ts
interface CardRow {
  workspaceId: string; cardId: string;        // client-minted UUID v4 (doc 05 §0)
  parentId: string | null; type: string;
  orderKey: string;                           // compared bytewise: column COLLATE "C"
  rev: number;                                // changes on every write
  data: unknown;                              // opaque jsonb; the server never interprets it
  summary: unknown | null; deletedAt: string | null;
}
function applyCardWrite(tx: Tx, ws: string, write: CardWrite): Promise<CardRow>;
function listChildren(tx: Tx, ws: string, parentId: string | null): Promise<CardRow[]>;
```

- **Behaviour:**
  1. Siblings are ordered by `(order_key, card_id)` bytewise; `order_key` is `text COLLATE "C"`.
  2. Every write increments the card's `rev`; a write never leaves `rev` unchanged.
  3. Card `data` is stored as received. No domain rule reads it; no PII check is done server-side (the rule "no PII/KYC in cards" is enforced in WEB units, doc 13 §3).
  4. A permanent delete leaves a tombstone so that sync (WS-02) can tell other devices.
  5. Access is by grant: owner or a WS-04 grant; a partner's grant never covers a board workspace (doc 13 §3).
  6. Limits declared in `/capabilities` (card budget, persisted size) come from the framework contract *(per framework contract)*; doc 13 §3 names a 2,000-card budget and a 4 MB warning on the client side.
  7. *Built (2026-12-24):* card types follow the server's placement table (`workspace/store/placement.ts`, OQ-66) on every write route: a card that L1 create or move, an L2 push or `PUT …/document` adds, moves or changes in type must be of a known type (`400 validation-failed`) and fit its parent (`409 type-not-accepted`). The trash and what is in it are outside the type rules; a card that stays where it is keeps its place.
- **Errors:** RFC 9457 problems; unknown workspace or no grant gives the same `404`; a stale `rev` is a conflict *(status per framework contract)*.
- **Tests:** ordering by `(orderKey,id)` with non-ASCII keys; `rev` strictly increases; tombstone written on delete; grant scoping per actor; the framework's fake server stays the reference double for behaviour.

---

## WS-02 `sync` — push, pull, outbox and checkpoint (L2)

**HLD:**

- **Purpose:** apply client mutations exactly once and let any device pull everything after a checkpoint.
- **Owns:** `workspace.outbox` (change log), `workspace.mutations` (seen `mutationId`s), the per-workspace checkpoint sequence.
- **Public interface:** L2 push and pull routes *(per framework contract)*; exported `subscribe(ws, fromCheckpoint)` for WS-03.
- **Depends on:** WS-01 · **Used by:** WS-03
- **Requirements:** doc 13 §6 (L2, `mutationId` dedupe, checkpoint), P3 exit "two-device sync" · **Phase:** P3

**LLD:**

- **Files:** `apps/api/src/workspace/sync/{index.ts,push.ts,pull.ts,outbox.ts,routes.ts}`.

```ts
interface Mutation { mutationId: string; op: string; cardId: string; payload: unknown }
interface OutboxEntry { workspaceId: string; checkpoint: bigint; cardId: string; rev: number; change: unknown }
function push(principal: Principal, ws: string, mutations: Mutation[]): Promise<PushResult>;
function pull(principal: Principal, ws: string, after: bigint, limit: number): Promise<{ entries: OutboxEntry[]; checkpoint: bigint }>;
```

- **Behaviour:**
  1. One transaction per push: for each mutation, skip it if `mutationId` was already applied (return the original outcome); otherwise call `applyCardWrite` and append one outbox entry.
  2. `checkpoint` is a per-workspace monotonic sequence; an entry's checkpoint is assigned inside the push transaction so pulls never see gaps that later fill.
  3. Seen `mutationId`s are kept for `limits.mutationIdRetentionSeconds` (value from `/capabilities`) and then purged through the `Purger` port (AP-20) *(the port list in doc 14 §6 does not yet name WS-02: confirm)*.
  4. Merge is per card field, not transactional across cards (doc 13 §3); the merge rule itself is the contract's *(per framework contract)*.
  5. After commit, notify WS-03 subscribers of the new checkpoint (Postgres `LISTEN/NOTIFY` or polling *(confirm)*); every node must see it.
- **Errors:** push of an unauthorised card → per-mutation rejection, the rest of the batch still applies *(per framework contract)*; pull with a checkpoint older than retention → full reload required.
- **Tests:** replay of the same `mutationId` changes nothing; two concurrent pushes give distinct increasing checkpoints; pull after N returns exactly entries > N; `contract:fuzz` (Schemathesis) green against this server.

---

## WS-03 `stream` — SSE stream of changes (L3)

**HLD:**

- **Purpose:** push outbox changes to connected clients over a long-lived connection.
- **Owns:** no tables; in-memory connection registry per node; short-lived stream tickets *(storage confirm)*.
- **Public interface:** L3 SSE route and the `stream-ticket` route for bearer clients *(per framework contract)*.
- **Depends on:** WS-02, IAM-04 · **Used by:** AP-00
- **Requirements:** doc 13 §6 (L3, "SSE needs a runtime that holds long connections cheaply"), C-9 · **Phase:** P3

**LLD:**

- **Files:** `apps/api/src/workspace/stream/{index.ts,sse.ts,ticket.ts,routes.ts}`.

```ts
function openStream(principal: Principal, ws: string, fromCheckpoint: bigint, reply: FastifyReply): void;
function issueStreamTicket(principal: Principal, ws: string): Promise<{ ticket: string; expiresAt: string }>;
```

- **Behaviour:**
  1. Cookie sessions authenticate the stream directly. A bearer client cannot set a header on `EventSource`, so it first exchanges its token for a single-use ticket and opens the stream with it (doc 13 §6).
  2. On open, replay outbox entries after `fromCheckpoint`, then forward new ones as WS-02 signals them.
  3. The session is re-validated periodically (IAM-04); a revoked or expired session closes the stream.
  4. Heartbeat comments keep proxies from closing idle connections *(interval confirm)*.
  5. The stream carries change notices, not authority: a client that misses events recovers by pull.
- **Errors:** `401` on missing or spent ticket; the stream ends with a close event when the grant is revoked.
- **Tests:** change pushed on node A reaches a stream on node B; revoking the session closes the stream; reconnect with a checkpoint replays the gap.
- *Built (2026-12-24):* the LLD files under `workspace/stream/`; AP-00 registers the routes on the contract scope and declares L3 with `streamTicket` and `streamMaxSeconds`. Each open stream reads the WS-02 change feed every second (polling: AP-02 has no dedicated connection to `LISTEN` on), so a change committed on any node reaches the streams of every node; events for cards the caller cannot read are left out (WS-02 `visibleChanges`). The session and the caller's access are re-checked every 60 s by session id, without sliding the idle expiry; a `: ping` comment goes every 15 s; a stream ends after 300 s and the client resumes with its last event id; a position the server did not issue gives one `workspace.reset`. A ticket is single use for 60 s and kept as a hash in `workspace.stream_tickets` (migration 0048), so one issued on one node opens a stream on another. A lost grant ends the response without a close event, as the contract defines none *(confirm: the intervals)*.

---

## WS-04 `share` — grants and link tokens (L4)

**HLD:**

- **Purpose:** let an owner share a card subtree with a user or by link, replacing public PDF URLs (doc 13 §2).
- **Owns:** `workspace.grants`, `workspace.links`.
- **Public interface:** L4 routes *(per framework contract)*; exported `hasAccess(principal, ws, cardId, role)` for WS-01; handles events `UserDisabled`, `UserAnonymised`.
- **Depends on:** WS-01, IAM-01, AP-06 · **Used by:** WS-01 (access check through an injected function, no import cycle), AP-00
- **Requirements:** FR-Q5, doc 13 §2 "Sharing a quote", P3 exit "share link redeem" · **Phase:** P3

**LLD:**

- **Files:** `apps/api/src/workspace/share/{index.ts,grants.ts,links.ts,routes.ts}`.

```ts
interface Grant { workspaceId: string; cardId: string; granteeUserId: string; role: "viewer" | string; createdBy: string }
interface LinkToken { tokenHash: string; workspaceId: string; cardId: string; role: "viewer"; expiresAt: string | null; revokedAt: string | null }
function redeemLink(token: string, principal: Principal | null): Promise<Grant | AnonymousView>;
```

- **Behaviour:**
  1. A link token is at least 128 bits from the CSPRNG and is stored only as `token_hash` (SHA-256, doc 05 §0).
  2. A link gives the viewer role only (doc 13 §2); roles beyond viewer and their meaning are the contract's *(per framework contract)*.
  3. A reader with a grant sees the whole card `data` (framework need N7): this is why cards hold no PII, KYC or bank data.
  4. On `UserDisabled` / `UserAnonymised` every grant to or by that user is revoked (doc 14 §5).
  5. A shared quote card carries `quoteId`; the PDF itself is still fetched through `GET /quotes/{id}/pdf` under the domain API's own authorisation.
  6. A grant or link in an archived workspace (WS-07 behaviour 6) opens nothing: the grantee no longer reaches the workspace, and the link is not redeemed (migration 0051).
  7. *Named staff (OQ-81):* AP-00 gives the handlers IAM-01's `people` port. Only staff share, a grant or a link, never on the root card; a grant goes to another active member of staff (`400` on `/principal/id` otherwise) and lists the person's `displayName`; `actions.share` is false where sharing is refused. Served and not offered: `/capabilities` declares no L4 (doc 27).
  8. *Audit and staff loss (OQ-88):* every direct grant made or set again writes `card_shared`, every one that ends `card_share_ended` with `reason` (`revoked`, `account_closed`, `staff_role_lost`); entity `card_grant`, the grant id, metadata the workspace, card and grantee ids and the role or reason. On `UserRolesChanged` WS-04 asks IAM-01 (port `holdsStaffRole`) whether the user still holds a staff role and, if not, deletes the direct grants to them. Grants from a redeemed link are not audited and stay.
- **Errors:** unknown, expired or revoked token, or one into an archived workspace → one uniform `404`.
- **Tests:** token not stored in clear; revoked link fails; grant on a card does not expose siblings; grants vanish when the user is disabled; an archived workspace is reached by no grantee and its links are not redeemed.

---

## WS-05 `engagement` — activity, notifications, watches, people, connectors

**HLD:**

- **Purpose:** the contract's engagement features: activity feed, in-app and pushed notifications (with schedule), watches, the people directory, and delivery connectors.
- **Owns:** `workspace.activity`, `workspace.notifications`, `workspace.watches`, `workspace.connectors`, `workspace.delivery_log`, Web Push subscriptions (doc 06 §2: push subscriptions belong to the contract).
- **Public interface:** contract routes for activity, notifications, `/me/watches`, people directory, connectors *(per framework contract)*; exported `notify(input)` for domain modules through AP-13's in-app channel; `createInAppChannel` (implements AP-13's port `InAppChannel`, doc 14 §6); implements IAM-10's `Anonymiser` and `DataExporter` (`engagementAnonymiser`, `engagementExporter`).
- **Depends on:** WS-01, IAM-01, AP-06 (connector secrets), AP-08, AP-13 · **Used by:** AP-00
- **Requirements:** doc 13 §2 (reminders via `workspace.notify` with `deliverAt` + `key`; connectors; watches `card.changed` / `card.deleted`), FR-M9, FR-R4 · **Phase:** P3

**LLD:**

- **Files:** `apps/api/src/workspace/engagement/{index.ts,activity.ts,notifications.ts,watches.ts,people.ts,connectors.ts,routes.ts,inapp.ts,privacy.ts}`.

```ts
interface NotifyInput { workspaceId: string; userId: string; kind: string; key?: string; deliverAt?: string; title: string; cardId?: string }
function notify(tx: Tx, input: NotifyInput): Promise<void>;   // same key replaces the pending one
function cancel(tx: Tx, workspaceId: string, key: string): Promise<void>;
interface ConnectorDecl { kind: "whatsapp" | "sms" | "email" | "webhook"; connect: "form"; configSchema: object; secretFields: string[] }
```

- **Behaviour:**
  1. A notification with `deliverAt` is a pg-boss job scheduled for that instant (AP-08); `key` makes it replaceable and cancellable (renewal reminders, doc 13 §2).
  2. Delivery to WhatsApp, SMS and e-mail goes through AP-13 providers; each attempt is written to the delivery log.
  3. Outgoing webhook bodies are signed (`X-Chlorofil-Signature`, doc 13 §6); connector secrets are stored `*_encrypted` (AP-06 *(doc 14 lists no AP-06 dependency for WS-05: confirm)*).
  4. The people directory lists staff users for assignee pickers from IAM-01; it returns names and roles only.
  5. Notification text follows doc 07 §7 and never carries a credential, an OTP or PII beyond the recipient's own.
  6. Preferences and quiet hours are the contract's *(per framework contract)*.
  7. AP-13's in-app channel writes each notification AP-13 queues into the recipient's inbox, in the workspace AP-00 names (the recipient's book), once per source: the id is a UUID v7 of the instant the source was queued over a hash of the source key and the recipient. Nothing, and no error, for a recipient outside the workspace, an archived workspace or a kind turned off for `inApp` *(OQ-75)*.
  8. A workspace archived by WS-07 receives nothing more: the delivery jobs (`system`) take its pending notifications without fan-out and settle its held channel deliveries as `skipped` (`workspace_archived`); `workspaceAudience` lists nobody for it.
  9. IAM-10: the `Anonymiser` (in the caller's transaction, the user's own actor) removes the user's inbox, watches, user channels (their delivery log by cascade) and Web Push subscriptions and returns the preferences to the defaults; nothing is retained. The `DataExporter` gives the notifications, preferences, watches and user channels without secrets *(OQ-75)*.
- **Errors:** connector config failing its `configSchema` → `422` with field errors.
- **Tests:** same `key` twice leaves one pending job; cancel removes it; webhook signature verifies; delivery failure retries with backoff and lands in the dead-letter queue; an in-app source handed twice leaves one inbox row; nothing is delivered from an archived workspace; deletion as the user's actor removes the user's rows and no one else's.

---

## WS-06 `assistant` — assistant turn endpoint

**HLD:**

- **Purpose:** relay one assistant turn between the client and the AI provider while holding the key server-side.
- **Owns:** no tables; prompt policy and limits in code and `platform.settings`.
- **Public interface:** `POST /workspaces/{ws}/assistant/turns` (SSE, doc 13 §6).
- **Depends on:** AP-19, IAM-04, base · **Used by:** WEB-12 (over HTTP), AP-00
- **Requirements:** AI-3, AI-4, doc 13 §6 and §9, decision 89 (no client keys), N2 · **Phase:** P4

**LLD:**

- **Files:** `apps/api/src/workspace/assistant/{index.ts,turn.ts,policy.ts,routes.ts}`.

```ts
interface TurnRequest { messages: unknown[]; context: string; tools: ToolDecl[] }   // shape per framework contract
function handleTurn(principal: Principal, ws: string, req: TurnRequest, reply: FastifyReply): Promise<void>;
```

- **Behaviour:**
  1. Stateless per request: the client sends the conversation, the scoped context and the tool declarations; nothing is stored.
  2. The server **never executes a tool**. Tool calls are streamed to the client, which runs them through the registry and sends results in the next request (doc 13 §6).
  3. Limits: context at most 16 KB, at most 25 tool calls per turn (framework budgets); over the limit the turn is refused.
  4. Model per tier (cheap and fast for field mapping, larger for multi-step) is AP-19's choice; model ids are picked at build time and are not in this spec.
  5. Logs record size, model, latency and cost, never message content with PII (AP-19).
  6. Per-user rate and cost limits *(values confirm, doc 13 P4 "cost/latency limits")*.
  7. Behind a feature flag in `platform.settings`; sending documents to the model is a separate unit (POL-04) and a separate gate (`OQ-47`).
- **Errors:** upstream failure → an SSE error event with a problem body; limit exceeded → `429` or `413`.
- **Tests:** scripted turn with a stub AP-19; a request over 16 KB is refused; no tool is executed server-side; key never appears in a response.
- **Built (2026-12-25):** behind `features.flags.ai_features` and a configured AP-19 driver, both off by default: while off the route is not mounted and `/capabilities` does not offer `assistant`. Tested against a stub AP-19 only; no provider is approved (OQ-47). Limits and prompt policy: OQ-85.
- **ChloroFilOS 0.5.0 (2026-12-25):** a user message may be parts: text as text, a card mention as a delimited reference (id and title, untrusted user data), an attachment refused with `422 unsupported-attachment`, as no L5 or attachment media type is declared (OQ-91).

---

## WS-07 `directory` — workspaces per user, `/capabilities`, `/me`

**HLD:**

- **Purpose:** tell a signed-in user which workspaces exist for them and what this server supports.
- **Owns:** `workspace.memberships` *(confirm; may be derived from `workspace.workspaces.owner_user_id`)*.
- **Public interface:** `GET /capabilities`, `GET /me`, L1 `listWorkspaces` / `createWorkspace` / `DELETE` *(per framework contract)*; declares the `WorkspaceProvisioner` port; implements the `Anonymiser` and `DataExporter` ports of IAM-10 (behaviour 6); handles event `PartnerCreated`.
- **Depends on:** WS-01, IAM-01 · **Used by:** AP-00; port implemented by PRT-01, IAM-01
- **Requirements:** C-5, C-6, doc 13 §3 "Workspaces per role" · **Phase:** P3

**LLD:**

- **Files:** `apps/api/src/workspace/directory/{index.ts,capabilities.ts,provision.ts,routes.ts,privacy.ts}`.

```ts
type WorkspaceKind = "book" | "desk" | "board" | "tariff-board";
interface WorkspaceProvisioner { workspacesFor(user: { userId: string; roles: string[] }): Promise<{ kind: WorkspaceKind; rootType: string }[]> }
function ensureWorkspaces(tx: Tx, userId: string): Promise<void>;   // idempotent
```

- **Behaviour:**
  1. Role → workspace: agent and customer → `book` (root type `book`); partner → `desk`; operations and finance → operations `board`; tariff admin → tariff board (`tariff-root`). A user with several roles gets each.
  2. Provisioning is idempotent and runs at first sign-in and on `PartnerCreated`; a workspace is never created from client input alone for the `desk`, `board` and tariff kinds.
  3. An agent may create extra books (doc 13 §3 "optional extra books"); the board and tariff board are shared by staff of the role, not per user *(confirm: one shared board or one per user)*.
  4. `/capabilities` declares auth `cookie` + CSRF, the feature list (`schemasWrite`, `export`/`import`, `activity`, `notifications` + connectors, `assistant`) and limits (doc 13 §6).
  5. `/me` returns the framework principal id (`user_id::text`, doc 05 §2), display name and roles.
  6. When a person deletes their account (IAM-10) their personal workspaces are archived, not deleted: `archived_at` is set (migration 0051), nobody but the system actor reaches them (not the owner, staff of a role it is shared with or a WS-04 grantee), and they no longer change. Shared staff workspaces stay in use. The data export holds the cards of the caller's own workspaces (OQ-74).
- **Errors:** listing never reveals a workspace without a grant.
- **Tests:** a partner never lists a board; second provisioning creates nothing; `/capabilities` matches the contract schema; an archived workspace is reached by the system actor alone and neither changes nor is provisioned again.

---

## WEB-01 `host` — host app wiring and mount

**HLD:**

- **Purpose:** make `apps/web` a ChloroFilOS host app built against the pinned framework checkout, and mount the shell with calc-v2's types, wording and seed.
- **Owns:** `apps/web/vite.config.ts`, `tailwind.config.js`, `tsconfig*.json`, `src/app/main.tsx`, `strings.ts`, `seed.ts`, `locale/`, `public/config.json`.
- **Public interface:** `mountApp()`; `getConfig()`; `t(key)`; the type registry that WEB-05, 07, 08, 09, 12 register into.
- **Depends on:** framework checkout · **Used by:** WEB-05 to WEB-12
- **Requirements:** doc 13 §5, §7, C-1, C-7, C-8, OQ-31, NFR-8 · **Phase:** P0

**LLD:**

- **Files:** as above plus `src/app/host/{index.ts,config.ts,register.ts}`.

```ts
interface RuntimeConfig { apiBase: string; contractBase: string; assistant?: { endpoint: string } }  // any other member is ignored
function mountApp(el: HTMLElement, cfg: RuntimeConfig): void;
```

- **Behaviour:**
  1. The framework is consumed as the published npm packages `@chlorofil-os/core` and `@chlorofil-os/react`, pinned at an exact version, now `0.7.0` (owner decision, 2026-12-11, at `0.4.0`; it replaces the checkout and the `@` alias). Imports are by package name; the framework is never patched from this repo.
  2. No `./demo` stub: the packages do not ship the dev-only demo.
  3. Tailwind: the shell ships no compiled CSS; the host builds it with Tailwind 3 (the package's peer version) as a PostCSS plugin and the preset `@chlorofil-os/react/tailwind-preset` (`presets: [chlorofilPreset]`, `content: [<app files>, ...chlorofilContent]`). React is 18.3, the package's peer version.
  4. CSS: `import "@chlorofil-os/react/theme.css"` for theme tokens, then the app's own entry with the three `@tailwind` directives. TypeScript: the framework's strict flags, `types: ["vite/client"]`.
  5. `builtInTypes`: keep `note`, `link`, `trash`, `templates`, `assistant`; `chrome: { numbers: false, cardIds: false }`; no workspace option: the framework is always multi-workspace (decision 250, `0.7.0`) and lists the workspaces of the contract surface's directory.
  6. `strings` holds all domain wording (users never see "card"); locale formatting uses `Intl` with `en-IN`; active locales come from `/app-config`; English ships first.
  7. `config.json` is fetched at start (runtime, not build time) so one image serves every environment.
  8. `BootOptions.seed` (`createSeed({ assistant })`) creates the first workspace content; it creates and docks the assistant card beside the stage only when `config.json` names an `assistant` endpoint.
- **Errors:** missing or invalid `config.json` → a blocking "cannot start" screen, no partial mount.
- **Tests:** P0 exit: `npm run check` green and the app mounts the shell with a seeded `book`; production build has no `window.__chlorofil`.

---

## WEB-02 `api-client` — typed client for `/api/v1`

**HLD:**

- **Purpose:** the only place in `apps/web` that calls `fetch` for the domain API.
- **Owns:** `src/app/api-client/`.
- **Public interface:** `api.get/post/patch/del`, typed by DT-01; `ProblemError`; `onStepUpRequired(handler)`.
- **Depends on:** DT-01 · **Used by:** WEB-03, WEB-05 to WEB-11
- **Requirements:** doc 06 §1, doc 07 §5, S3, S14 · **Phase:** P2

**LLD:**

- **Files:** `src/app/api-client/{index.ts,request.ts,problem.ts,idempotency.ts,step-up.ts}`.

```ts
class ProblemError extends Error { status: number; code: string; errors?: Record<string, string[]>; requestId?: string }
function request<T>(method: string, path: string, opts?: { body?: unknown; idempotent?: boolean; etag?: string }): Promise<{ data: T; etag?: string; status: number }>;
function onStepUpRequired(handler: (action: string) => Promise<boolean>): void;
```

- **Behaviour:**
  1. Same-origin requests with `credentials: "include"`; the session is the httpOnly `__Host-` cookie. No token is kept in JavaScript storage.
  2. Every non-safe request carries the CSRF token *(header name per AP-05, confirm)*.
  3. A non-2xx response is parsed as RFC 9457 `application/problem+json` and thrown as `ProblemError`; `errors{field:[msg]}` is passed to forms unchanged.
  4. `idempotent: true` adds an `Idempotency-Key` (UUID) that is reused on retry of the same logical action (`POST /quotes`, `/policies`, `/payout-batches`).
  5. `403` with code `step_up_required` calls the registered handler (WEB-06 modal) with `{action}`; on success the original request is retried once.
  6. `401 session_expired` routes to sign-in and keeps the unsaved card state.
  7. `If-None-Match` is sent when `etag` is given; `304` returns the cached body's marker.
  8. Money stays a string end to end; the client never parses it to a float for arithmetic.
- **Errors:** network failure → `ProblemError` with code `network`; never a raw exception in the UI.
- **Tests:** problem parsing; one retry after step-up, none after a second `403`; idempotency key stable across retry; types drift check fails when DT-01 changes shape.

---

## WEB-03 `tariff-cache` — tariff bundle cache and registry

**HLD:**

- **Purpose:** have the rate card, guideline and insurer override cards in memory before any card action runs, so `calculate` stays pure and synchronous.
- **Owns:** IndexedDB store `tariff-bundle`; the in-memory registry.
- **Public interface:** `loadBundle(on?)`, `getBundle(checksumOrDate)`, `refresh()`.
- **Depends on:** WEB-02, CC-03, CC-04 · **Used by:** WEB-05
- **Requirements:** doc 13 §4, doc 06 §3 `GET /tariff/bundle`, doc 03 §12 · **Phase:** P2

**LLD:**

- **Files:** `src/app/tariff-cache/{index.ts,idb.ts,registry.ts}`.

```ts
interface CachedBundle { asOf: string; etag: string; bundle: TariffBundleDto; fetchedAt: string }
function loadBundle(asOf?: string): Promise<void>;                 // called before mount
function getBundle(insurerId?: string): TariffBundle | undefined;  // sync, for card actions
```

- **Behaviour:**
  1. Before mount: read IndexedDB, then `GET /tariff/bundle?on=<IST today>` with `If-None-Match`; `304` keeps the cache, `200` replaces it.
  2. The registry is keyed by as-of date; a bundle is valid for one IST date. When the IST date changes while the app is open, the bundle is refetched (a new card or guideline may start that day).
  3. `getBundle(insurerId)` returns the rate card, the guideline and that insurer's override card if one is published; otherwise the base tariff, so the result is badged `base_tariff`.
  4. Offline: the cached bundle is used and the preview is badged as preview; if its as-of date is not today the badge says the rates may be out of date.
  5. No bundle at all → `card.quote.calculate` refuses with a worded refusal (`byType`), never a zero.
  6. The cache holds published tariff data only; no PII.
- **Errors:** fetch failure with a usable cache is silent apart from the badge; without a cache the calculator shows "rates unavailable".
- **Tests:** ETag round trip; date roll-over refetch; override selection; offline start uses the cache.

---

## WEB-04 `schema-form` — one form renderer for every class

**HLD:**

- **Purpose:** render and validate the calculator form (and other capability-driven forms) from the class capability, with no per-class screen.
- **Owns:** `src/app/schema-form/`.
- **Public interface:** `<SchemaForm capability value onChange errors />`; pure `visibleFields(capability, value)`, `resetDependents(capability, prev, next)`.
- **Depends on:** CC-05, CC-06 · **Used by:** WEB-05, WEB-07
- **Requirements:** FR-K11, doc 07 §1, §3, quote-flow-rules §2–§4 · **Phase:** P2

**LLD:**

- **Files:** `src/app/schema-form/{index.tsx,visibility.ts,reset.ts,inputs/*.tsx}`.

```ts
function visibleFields(cap: Capability, value: Partial<QuoteRequest>): FieldId[];           // pure, ordered
function resetDependents(cap: Capability, prev: Partial<QuoteRequest>, next: Partial<QuoteRequest>): Partial<QuoteRequest>;
```

- **Behaviour:**
  1. Order of disclosure (quote-flow-rules §2.1): variant, zone, fuel, subclass, age, equipment type, band, insured value and GVW, NCB, additional options. A control appears only when the ones before it are answered and the capability offers it.
  2. Variant gating: liability only hides zone, insured value, NCB, adjustment, add-ons, accessories and kit OD; stand-alone own damage hides every TP control.
  3. Reset: changing variant, fuel, class, subclass or age clears every later control and every option whose visibility depended on the change; a hidden field is never submitted.
  4. `new` hides and clears NCB unless transfer is enabled and selected. Clear it again when eligibility changes. EV hides and clears the kit. `external` kit reveals the kit value. Each add-on is a tick that reveals its amount input.
  5. `paid_driver` and `ll_employees` are never both shown for one class (doc 03 §2).
  6. Controls that do not apply are not rendered (not disabled).
  7. Inputs: digits and one decimal point, at most 2 decimals, paste cleaned; NCB and loading from lists; option lists come from the capability and rate card, matched by code.
  8. Validation runs `validateRequest` (CC-06); server `errors[field]` are shown under the same field keys. A "required" hint shows only after blur or on save.
- **Errors:** inline per field; a malformed value never breaks the screen.
- **Tests:** visibility and reset as table-driven unit tests per class; no hidden value in the submitted request; keyboard and screen-reader pass (WCAG 2.2 AA).

---

## WEB-05 `quoting` — quoting card types and the calculator view

**HLD:**

- **Purpose:** the agent's working surface: `book`, `client`, `vehicle`, `quote`, `comparison` and the calculator full view.
- **Owns:** `src/app/types/{book,client,vehicle,quote,comparison}/`, `src/app/views/calculator/`.
- **Public interface:** the five card types (pure parts + views); actions `card.quote.setInput`, `calculate`, `adopt`, `clearAddons`, `card.client.setContact`, `card.vehicle.setVehicle`, `card.comparison.setInsurers`, `calculateAll`.
- **Depends on:** WEB-01 to WEB-04, CC-10, CC-12 · **Used by:** WEB-12
- **Requirements:** FR-Q1 to FR-Q5, FR-K1, ADR-05, doc 13 §4, §5, quote-flow-rules §5–§7 · **Phase:** P2

**LLD:**

- **Files:** per type `data.ts` (shape, `isValid`), `summarize.ts`, `actions.ts` (all view-free), `view.tsx`; `views/calculator/{Calculator.tsx,Breakdown.tsx,GetQuotation.tsx}`.

```ts
interface QuoteData {
  variant: PolicyVariant; vehicleClass: VehicleClass; insurerId?: string;
  inputs: Partial<QuoteRequest>; status: "draft" | "calculated" | "verified";
  preview?: Snapshot;                                  // client result, not authoritative
  snapshot?: Snapshot; quoteId?: string; verifiedAt?: string;
  rateCardChecksum?: string; guidelineChecksum?: string; insurerOverrideChecksum?: string;
  quotedOn?: string;                                   // fact bucket, e.g. period.2026-12
}
interface Snapshot { rateCard: string; engineVersion: string; lines: Line[]; totals: Totals; pdfRef?: string }
// summarize(quote) → { status, metrics: [final premium], facts: { "premium.final", "quotes.count": 1 } }
// comparison data: { vehicleClass, variant, inputs, insurerIds: string[] } ; summarize → cheapest, highest, spread from direct quote children
```

- **Behaviour:**
  1. Placement: `book` accepts `client`, `quote`, `comparison`, `note`, `trash` (`defaultChildType: "quote"`); `client` accepts `vehicle`, `quote`, `note`, `link`; `vehicle` accepts `quote`, `comparison`, `note`; `comparison` accepts `quote` only and has `controls.add: "never"`. Client and vehicle are optional, not a gate.
  2. `calculate` is a pure synchronous action: `calculate(request, bundle, { asOf, rounding })` from CC-10 with the bundle from WEB-03; it writes `preview`. The form recalculates 400 ms after the last change; until then the total is hidden as out of date.
  3. A preview is badged "preview — final figure on save". Nothing is persisted on the server by calculating.
  4. **Get Quotation** (view level, async): asks for insured name and vehicle number (optional), `POST /quotes` with an idempotency key and `client_request_id`, then calls pure `adopt` with the server snapshot. If the server totals differ from the preview, the server's win and a notice shows the difference.
  5. Insured name and vehicle number go to the server (`quotes.subjects`); they are not stored in `summary`. Summaries hold class, status, insurer and premium totals only.
  6. `copyData` drops `quoteId`, `verifiedAt` and `snapshot`: a copy is a draft. `onDelete` releases local caches and never deletes a domain record.
  7. Editing a verified quote and pressing Get Quotation again creates a new server quote; the card points at the latest.
  8. Comparison: `calculateAll` runs the engine once per insurer column with that insurer's override card or the base tariff; saving a column is a normal quote save into a child `quote` card.
  9. Result layout follows `totals.disclosure_sections[]` of the guideline in force; lines carry "(+)" / "(-)"; amounts use Indian grouping and two decimals; lines sum exactly to totals.
  10. Auto title: `"<client> — <regNo|class> — Quote k"`; the tile shows final premium, status chip and insurer.
  11. PDF: `GET /quotes/{id}/pdf` (signed URL, or `202` while rendering); share through the Web Share API, WhatsApp or e-mail; never a public URL.
  12. The page behind a quote's QR code, `/quotes/verify?t=…` (`src/app/quote-verify`): mounted without the shell and without a sign-in; shows total, class, date and validity to compare with the paper.
- **Errors:** missing bundle → worded refusal; `tariff_missing` / `unsupported_combination` shown above the lines; `422` field errors inline.
- **Tests:** pure parts unit-tested without React; e2e `quote-criteria` (quote → Get Quotation → PDF → share) and `compare-criteria`; copy produces a draft; a tampered preview is overwritten by the server snapshot.

---

## WEB-06 `auth-ui` — sign-in and security screens

**HLD:**

- **Purpose:** every screen that deals with identity: sign-in, magic-link landing, invite acceptance, second factor, the security page and the step-up modal.
- **Owns:** `src/app/auth-ui/`.
- **Public interface:** routes `/sign-in`, `/auth/magic`, `/invite`, `/security`; `<StepUpModal>` registered with WEB-02.
- **Depends on:** WEB-01, WEB-02 · **Used by:** WEB-08, WEB-09, WEB-10
- **Requirements:** FR-A1, FR-A2, FR-A4, doc 07 §5.1, doc 06 §2, OQ-38, OQ-39, S1–S5, S14, S18 · **Phase:** P3

**LLD:**

- **Files:** `src/app/auth-ui/{SignIn.tsx,MagicLanding.tsx,Invite.tsx,SecondFactor.tsx,Security.tsx,StepUpModal.tsx,webauthn.ts}`.

```ts
type Method = "otp_sms" | "otp_whatsapp" | "otp_email" | "magic_link" | "passkey" | "oauth";
function stepUp(action: string): Promise<boolean>;   // resolves after /auth/step-up/verify
```

- **Behaviour:**
  1. Sign-in offers every enabled method to every user; role-based ordering is a recommendation only (`OQ-39`).
  2. Messages never reveal whether an account exists ("If an account exists, a code was sent"); resend shows a countdown.
  3. Magic-link landing reads the token from the URL fragment and shows **Continue**; only the button's `POST /auth/magic-link/confirm` consumes it. `409 same_browser_required` shows the "open in the original browser or use an OTP" message with the OTP fallback.
  4. Invite: link → OTP to the recorded mobile → enrol a passkey (TOTP as fallback). No password field exists anywhere.
  5. Second factor screen for roles with `is_multi_factor_required`: passkey with user verification, TOTP, or a recovery code.
  6. Security page: passkeys (list, add, rename, revoke), TOTP enrol (QR shown once), recovery codes (shown once), linked accounts, sessions (sign out one or all). Removing the last usable factor is blocked with an explanation (`last_factor`).
  7. Step-up modal: opened by WEB-02 on `403 step_up_required`; asks for passkey or TOTP (OTP where policy allows; never the e-mail code), then lets the request retry; valid for the policy window.
  8. This unit does not run in a development sign-in build of P2 *(the P2 development sign-in is named in doc 14 §8 and specified nowhere: confirm)*.
- **Errors:** uniform `invalid_credentials`; `too_many_attempts` shows the wait time.
- **Tests:** e2e `auth` suite: OTP, passkey (virtual authenticator), magic link same-browser and cross-browser, invite, step-up retry; no screen has a password input.

---

## WEB-07 `desk` — partner workspace

**As built (2026-12-25).** `types/statement` holds the `statement` card (data, summarize, actions, view); `desk` and `policy-ref` are the WEB-08 types of `types/operations`, so a policy card holds `RecordData` (id and a short summary), not `PolicyRefData`. The desk accepts `statement` and `policy-ref` besides its tools; a partner's desk is made with one statement card; a policy is pinned by moving its card from the Policies list to the desk. The statement view reuses the operations `StatementSection` and commission `Ledger` (`views/operations/index.ts`) and stores what it read through `refresh`. The server's placement table lists the same (OQ-84).

**HLD:**

- **Purpose:** the partner's portal as a workspace: statements and pinned policies.
- **Owns:** card types `desk`, `statement`, `policy-ref` in `src/app/types/`.
- **Public interface:** the three types; pure `refresh` actions.
- **Depends on:** WEB-01, WEB-02, WEB-04 · **Used by:** —
- **Requirements:** FR-P8, FR-F9, FR-M4, FR-M7, C-6, doc 13 §5 · **Phase:** P5

**LLD:**

- **Files:** `src/app/types/{desk,statement,policy-ref}/{data.ts,summarize.ts,actions.ts,view.tsx}`.

```ts
interface StatementData { partnerId: string; period: { from: string; to: string }; cached?: { commissionPayable: string; tds: string; gst: string; fetchedAt: string } }
interface PolicyRefData { policyId: string; cached: { insurer: string; policyNo: string; net: string; start: string; end: string; status: string } }
// isValid: ids + cached summary only.  summarize: reads cache only (pure).  refresh(data, fetched) → { data } (pure setData)
```

- **Behaviour:**
  1. `desk` accepts `statement`, `policy-ref`, `note`, `link`, `trash`.
  2. `*-ref` rule (all domain-backed types): the card holds ids and a cached display summary; `summarize` never fetches; the view fetches through WEB-02 and calls the pure `refresh` action, so tiles never block on the network.
  3. `statement` full view: server-paginated commission, TDS and GST table from `GET /partners/{id}/statement` and `GET /commission-entries`; download as PDF or XLSX.
  4. `policy-ref` is materialised on open or pin; its view shows detail and documents (signed URL resolved at click, never stored in the card).
  5. "Add Business" (booking form, WEB-04 style sections) appears only when booking is enabled globally and for the partner (`OQ-27`).
  6. Card data and summaries hold no policyholder name, mobile, KYC or bank data; policy number and premium totals are the ceiling.
  7. `controls.copy: "never"` on `policy-ref` and `statement`; `onDelete` deletes nothing on the server.
  8. Views are first-party React (same origin, cookie auth), not iframe cards.
- **Errors:** `403`/`404` from the API render as "not available"; the card stays with its last cache.
- **Tests:** a partner sees only own rows (e2e against RLS); summarize is pure; no PII in persisted card JSON.

---

## WEB-08 `board` — operations and finance workspace

**As built (2026-12-22).** `types/operations` and `views/operations`; every screen is a card, there is no page beside the shell.
- `board` and `desk` sit in the book and hold tool cards: `overview`, `quote-list`, `partner-list`, `policy-list`, `renewal-list`, `commission`, `payout-list`, `modules`, `admin`. A tool shows a server-side list; opening a row makes (or finds) its record card below the tool: `partner-ref`, `policy-ref`, `payout-batch`, `quote-ref`, `import-job`, `renewal-ref`.
- A record card holds the server id and a short summary without personal data. One without an id is the form that creates the record; `refresh` stores what the view read and never changes the id.
- A policy is booked from a quote as a `policy-ref` under the `quote-ref`, or in the book from Saved quotes.
- The server's placement table (`workspace/store/placement.ts`) lists the same types.
- WEB-06's security page is the `account` card; the callback of a linked sign-in account returns to it (`/?oauth=…`).

**HLD:**

- **Purpose:** the staff consoles for partners, policies, imports and payouts.
- **Owns:** card types `board`, `partner-ref`, `payout-batch`, `import-job`; consoles under `src/app/views/{partner,policies,payout,import}/`.
- **Public interface:** the four types and their full views.
- **Depends on:** WEB-01, WEB-02, WEB-06 · **Used by:** —
- **Requirements:** FR-P1 to FR-P7, FR-M1 to FR-M8, FR-F1 to FR-F10, doc 07 §6, doc 13 §5 · **Phase:** P5–P6

**LLD:**

- **Files:** `src/app/types/{board,partner-ref,payout-batch,import-job}/…`, `src/app/views/…`.

```ts
interface PartnerRefData { partnerId: string; cached: { code: string; name: string; status: string; kycStatus: string } }
interface PayoutBatchData { batchId: string; cached: { partner: string; period: string; status: string; payable: string } }
interface ImportJobData { jobId: string; cached: { status: string; rows: number; errors: number } }
```

- **Behaviour:**
  1. `board` accepts `partner-ref`, `payout-batch`, `import-job`, `note`, `link`, `trash`. The `*-ref` rule of WEB-07 applies.
  2. Partner console (full view of `partner-ref`): wizard Basics → KYC → Bank → Documents → Review; masked PAN and bank account; Aadhaar last four digits only; status transitions with reason; invite and resend; commission rules with validity ranges, approval and "test against policy" (`POST /commission-rules/resolve`); tax profile form for finance only.
  3. Policy MIS: server-side table with filters and saved views; booking form with LOB-aware sections and a live OD + TP = net check; duplicate own policy number warns, another partner's number shows the generic refusal; import tab creates an `import-job`.
  4. `payout-batch` full view: draft → approved → paid → reconciled; the amount is the frozen total payable (differences are adjustments, never typed in); approve and pay go through the step-up modal; maker ≠ checker is surfaced when the API refuses.
  5. Menus and actions are permission-driven from `/me` roles; the server still enforces every rule.
  6. Large collections are tables inside a full view, never child cards.
  7. `partner-ref.cached.name` is a display name for staff workspaces *(doc 13 §3 says summaries hold no PII and names stay in `data`: the name is in `data.cached`, not in `summary`)*.
  8. `commission` tool: Ledger and Cut and pay for finance and partners, Rules for staff, Tax rates for finance. Cut and pay lists what cut and pay left owing (`GET /commission-recoverables`, a partner its own) with its state; finance records a receivable paid in another system (`POST /commission-recoverables/{id}/settle`); no money is moved *(confirm, OQ-77)*.
- **Errors:** `step_up_required` handled by WEB-06; API field errors inline; an import's row errors as a downloadable report.
- **Tests:** e2e `MIS` and `finance` suites: onboard → book → payout without database access; a finance user cannot approve an own batch.

---

## WEB-09 `tariff-board` — rate-card workspace

**HLD:**

- **Purpose:** the tariff admin's surface for rate cards, guidelines and insurer overrides.
- **Owns:** card types `tariff-root`, `rate-card`, `guideline`, `insurer-override` (doc 13 §5; the last two follow the `rate-card` pattern: ids + cached summary, full view = rows, validate, publish); view `src/app/views/tariff/`.
- **Public interface:** the two types and the rate-card full view.
- **Depends on:** WEB-01, WEB-02, WEB-06 · **Used by:** —
- **Requirements:** FR-C3, FR-C4, FR-C5, FR-C7, doc 06 §8, doc 03 §10 · **Phase:** P2

**LLD:**

- **Files:** `src/app/types/{tariff-root,rate-card}/…`, `src/app/views/tariff/{Import.tsx,Validate.tsx,Diff.tsx,Publish.tsx}`.

```ts
interface RateCardData { rateCardId: string; cached: { code: string; status: "draft" | "validated" | "published"; validFrom?: string } }
```

- **Behaviour:**
  1. `tariff-root` accepts `rate-card`; the `*-ref` rule applies.
  2. Full view steps: import (CSV/XLSX, draft only) → validate (shows errors and warnings of doc 03 §10, sets the checksum) → diff against another card (percentage change per cell) → publish with a start date.
  3. Publish needs a second admin (maker ≠ checker) and a step-up (`rate_card_publish`). There is no activate or retire action: active and retired are derived from `valid_during`.
  4. Cells flagged `is_review_required` are highlighted; the view never edits a value of a card that has left draft.
  5. Guidelines and insurer override cards use the same view pattern against `/tariff/guidelines` and `/tariff/insurer-overrides`; a guideline violation is shown per row *(doc 13 §5 names only `rate-card`; card types for guidelines and overrides are not catalogued: confirm whether they are tabs of the same view)*.
- **Errors:** validation errors block the publish button; `guideline_violation` listed per override row.
- **Tests:** import → validate → publish with two users; own-card publish refused; diff shows a changed cell.

---

## WEB-10 `admin` — administration views

**HLD:**

- **Purpose:** users and roles, auth policies, settings, insurers, audit log, dashboards and reports.
- **Owns:** card type `admin` (no domain data, a child of `board`, doc 13 §5) and its full views in `src/app/views/admin/`.
- **Public interface:** full views reachable from the board workspace *(doc 13 §5 defines no card type for admin: mount point confirm)*.
- **Depends on:** WEB-01, WEB-02, WEB-06 · **Used by:** —
- **Requirements:** FR-A3, FR-A6, FR-A7, FR-C1, FR-R1 to FR-R3, doc 06 §8, doc 07 §6 · **Phase:** P3–P6

**LLD:**

- **Files:** `src/app/views/admin/{Users.tsx,AuthPolicies.tsx,Settings.tsx,Insurers.tsx,AuditLog.tsx,Dashboards.tsx,Reports.tsx}`.

```ts
type AdminView = "users" | "auth-policies" | "settings" | "insurers" | "audit-log" | "dashboards" | "reports";
```

- **Behaviour:**
  1. Users: invite, assign roles, disable (the server revokes sessions); changes need step-up (`user_admin`). An admin can never set or see a credential.
  2. Auth policies: methods, recommended methods, MFA, idle and absolute session age, step-up windows (`/auth-policies`, super admin, step-up).
  3. Settings: branding, support and grievance contacts, IRDAI licence text, notice version, feature flags, company legal details, quote validity days, reminder cadence.
  4. Insurers: add, rename (slug kept), lines of business, logo, active flag.
  5. Audit log: filter by actor, entity, action, period; PII fields show field names only.
  6. Dashboards and reports: tiles and charts from `/dashboard/*` and `/reports/{name}`; one period selector for every tile; exports are server-generated.
  7. Views are role-gated in the UI and authorised on the server.
- **Errors:** `403` hides the view; step-up through WEB-06.
- **Tests:** role matrix e2e (a view not permitted is absent and its API call is `403`); disabling a user ends that user's session.

---

## WEB-11 `pwa` — manifest, service worker, offline shell

**HLD:**

- **Purpose:** make the client installable and usable for preview without a network.
- **Owns:** service worker, manifest link, version check.
- **Public interface:** `registerServiceWorker()`, `checkClientVersion()`.
- **Depends on:** WEB-01, WEB-02 · **Used by:** —
- **Requirements:** NFR-8, FR-R3, doc 07 §5, OQ-30, doc 13 §2 "Installable offline PWA" · **Phase:** P2

**LLD:**

- **Files:** `src/app/pwa/{index.ts,sw.ts,version.ts}`; the manifest is served by the backend (`manifest.webmanifest` from `platform.settings`, AP-11).

```ts
interface AppConfig { min_client_version: string; force_reload: boolean; site_name: string; theme_color: string; icon_urls: string[] /* … doc 06 §2 */ }
function checkClientVersion(cfg: AppConfig): "ok" | "reload";
```

- **Behaviour:**
  1. On start fetch `/app-config`; show a loading state only for that fetch. If the loaded client is below `min_client_version` or `force_reload` is set, reload to the current build.
  2. The manifest is dynamic (brand name, colours, icons 192, 512, 512 maskable, 180 Apple touch) and comes from the same settings.
  3. Service worker caches the app shell, class schemas, the insurer list and the tariff bundle (ETag). It never caches authenticated API responses with personal data, signed URLs or PDFs.
  4. Offline: preview works from the cached bundle; Get Quotation needs the network (queued save is a candidate, not built).
  5. Install: Android and desktop Chromium through the install prompt; iOS through Add to Home Screen; desktop Firefox runs it as a site. Web Push on iOS works only when installed to the Home Screen.
  6. The framework's own offline shell (spec §11.5) is used where it exists; this unit adds only what the host must supply *(split between framework and host: per framework docs)*.
- **Errors:** service-worker failure degrades to an online-only app.
- **Tests:** offline start renders the shell and a preview; version below minimum reloads; manifest reflects settings; no API response with PII in the cache.

---

## WEB-12 `assistant-ui` — assistant scope and rules

**HLD:**

- **Purpose:** configure the framework's assistant card for quoting: which tools it may call, what needs confirmation, what it may never do.
- **Owns:** `src/app/assistant-ui/`.
- **Public interface:** assistant scope and tool allow-list registered at mount.
- **Depends on:** WEB-05, framework · **Used by:** —
- **Requirements:** AI-3, AI-4, doc 13 §4, §9, N2 · **Phase:** P4

**LLD:**

- **Files:** `src/app/assistant-ui/{index.ts,scope.ts,tools.ts,evals/}`.

```ts
const ALLOWED_TOOLS = ["card.quote.setInput", "card.quote.calculate", "card.quote.clearAddons",
  "card.client.setContact", "card.vehicle.setVehicle", "workspace.card.create", "workspace.card.query"] as const;
```

- **Behaviour:**
  1. The assistant runs through `createAssistantTurn` against WS-06; tools execute in the client registry, never on the server.
  2. Scope is a client, vehicle or book subtree; context is the cards' `describe()` output (at most 2 KB per card), which contains `lines` but no PII beyond what the card holds.
  3. **Every number comes from `calculate`.** The assistant may set inputs and calculate; it may not write totals, snapshots or `adopt`.
  4. It cannot save: Get Quotation is a user action (no server write from a model).
  5. Destructive calls ask for confirmation; every change is undoable through the registry audit.
  6. Explain premium (AI-4) is read-only over the stored `lines`.
  7. Model output is validated with the same `isValid` and JSON-Schema subset the registry uses; an invalid tool call is refused and reported back to the model.
  8. Eval set: natural-language → fields cases written from the golden vectors (doc 13 §9).
- **Errors:** refusals are worded for the user; a failed turn leaves card data unchanged.
- **Tests:** scripted evals (stubbed model) and live evals (P4 exit); a tool outside the allow-list is rejected; no path lets the assistant call `adopt`.

---

## OPS-01 `dev-stack` — the development environment

**HLD:**

- **Purpose:** one way to run anything: inside the development environment, never on the host.
- **Owns:** `dev-stack/` (toolkit; its own rules are in `dev-stack/CLAUDE.md`).
- **Public interface:** `dev-stack/ssmd` (for example `dev-stack/ssmd exec app <command>`); the `dev-stack-ops` skill of `dev-stack/claude-plugin`.
- **Depends on:** — · **Used by:** OPS-02, OPS-03, OPS-04, every developer
- **Requirements:** repo `CONTRIBUTING.md` "State of the repo" · **Phase:** P0

**LLD:**

- **Files:** `dev-stack/` (not described further here; this document does not restate the toolkit's internals).

```ts
// no code interface; contract is the command line:
//   dev-stack/ssmd exec app npm run check
//   dev-stack/ssmd exec app npm run db:migrate -w apps/api
```

- **Behaviour:**
  1. Every app command (install, check, migrate, seed, dev server, tests) runs through `dev-stack/ssmd`, never directly on the host.
  2. The stack provides the app container and PostgreSQL; object storage, mail and SMS doubles are needed from P2–P3 *(which services the stack provides beyond app and database is not stated in the specs: confirm)*.
  3. Rebuilding the dev database before first release: drop the eight schemas, re-run `db:migrate` and `db:seed`.
- **Errors:** a command run on the host is a process error, not a supported path.
- **Tests:** a fresh stack reaches "`npm run check` green" with no manual step.

---

## OPS-02 `check` — the check chain and CI

**HLD:**

- **Purpose:** one command that says whether the repository is sound, run locally in the dev stack and on every push.
- **Owns:** root `package.json` scripts, lint config (boundary and cycle rules), the CI workflow file.
- **Public interface:** `npm run check`.
- **Depends on:** every package · **Used by:** OPS-05 (gate)
- **Requirements:** NFR-7, doc 13 §7 "Flow", doc 14 §2 rules 1–4 · **Phase:** P0

**LLD:**

- **Files:** `package.json`, `eslint.config.js`, CI workflow *(location depends on the CI system)*.

```ts
// today:   check = typecheck (apps/web) && check (apps/api) && build
// target:  lint → format check → typecheck → build → unit tests (Vitest) → comment audit
//          → db:check-comments → package builds → domain contract check (OPS-03)
```

- **Behaviour:**
  1. Today the chain is typecheck of `apps/web`, `check` of `apps/api`, and the web build. The target chain mirrors the framework's (doc 13 §7) plus the domain contract check.
  2. Boundary lint: a unit imports only its own module or a lower layer, only through `index.ts`; `apps/web` and `apps/api` never import each other; `calc-core` imports nothing from the repo. Any import cycle fails the check.
  3. Database catalog tests (RLS per actor kind, FK has index, immutable tables, secret-column naming, SECURITY DEFINER hygiene) run in the integration step against a real PostgreSQL.
  4. Secret scanning (gitleaks) and `npm audit` run in CI.
  5. CI system: a Gitea Actions runner *(the specs name no CI system: confirm)*. Flow: commit on `main`, run `check` and the phase's suite, fix, push.
- **Errors:** any failing step fails the run; there is no "allowed to fail" step.
- **Tests:** a deliberate deep import and a deliberate cycle each fail the check (kept as fixtures).

---

## OPS-03 `contract-tests` — OpenAPI lint, types drift, fuzzing

**HLD:**

- **Purpose:** keep the domain contract, the generated types and the running server in agreement.
- **Owns:** `contract-domain/redocly.yaml`, `contract-domain/schemathesis.toml`, the drift script.
- **Public interface:** `npm run contract:lint`, `contract:types`, `contract:fuzz` *(script names confirm; `contract:fuzz` is named in doc 13 §6)*.
- **Depends on:** CD-01, DT-01, AP-00 · **Used by:** OPS-02
- **Requirements:** doc 06 intro, doc 10 §3, doc 13 §6, P3 exit "contract:fuzz green" · **Phase:** P0–P3

**LLD:**

- **Files:** `contract-domain/{openapi.yaml,redocly.yaml,schemathesis.toml}`, `packages/domain-types/scripts/check-drift.mjs`.

```ts
// drift: regenerate types from openapi.yaml into a temp dir; fail if they differ from packages/domain-types
```

- **Behaviour:**
  1. Lint `openapi.yaml` (OpenAPI 3.1) on every check.
  2. Types drift: generated types must equal the committed ones; a hand edit of `domain-types` fails.
  3. Schemathesis runs against the real server in CI for both surfaces: the domain API, and the framework contract (`contract:fuzz`).
  4. It asserts schema conformance, status codes, the RFC 9457 error shape, idempotency-key behaviour and `422` for unsupported combinations.
  5. Fuzzing runs with a seeded test database and a signed-in session per role; it never runs against production.
- **Errors:** a response not in the contract fails the run with the offending example.
- **Tests:** the suite itself; a deliberately undocumented field in a response is caught.

---

## OPS-04 `e2e` — Playwright suites per phase

**HLD:**

- **Purpose:** prove each phase's exit criterion through the real client.
- **Owns:** `e2e/` (Playwright-library node scripts, `run.mjs`, framework style).
- **Public interface:** `node e2e/run.mjs <suite>` inside the dev stack or CI.
- **Depends on:** WEB-*, AP-00 · **Used by:** OPS-02 (phase gate)
- **Requirements:** NFR-7, doc 10 §1, doc 13 §7, §10 · **Phase:** P2

**LLD:**

- **Files:** `e2e/{run.mjs,quote-criteria.mjs,compare-criteria.mjs,auth.mjs,mis.mjs,finance.mjs,helpers/}`.

```ts
// suites by phase: P2 quote-criteria, compare-criteria · P3 auth (+ two-device sync, share link) · P5 mis · P6 finance
```

- **Behaviour:**
  1. Production builds have no `window.__chlorofil`, so scripts drive the shell by roles and accessible names: `article[data-chlorofil-card]` tiles with "Open", "Card actions", "Zoom out"; Plus by `strings.addType`; menu entries as flat items.
  2. `quote-criteria`: sign in, new quote, fill the form, preview, Get Quotation, PDF link, share. `compare-criteria`: two to four insurers side by side, save a column.
  3. `auth`: OTP, passkey with a virtual authenticator, magic link in the same and in another browser context, invite, step-up.
  4. `mis`: onboard a partner, verify KYC, book and import policies; a partner sees only own business.
  5. `finance`: rule, accrual, batch, approve by a second user, pay, statement.
  6. Data is synthetic; each suite seeds and cleans its own rows.
  7. An accessibility pass (axe) runs on the main screens.
- **Errors:** a failed step saves a screenshot and trace.
- **Tests:** the suites are the tests; each maps to a phase exit in doc 13 §10.

---

## OPS-05 `deploy` — image, deploy, runtime config

**HLD:**

- **Purpose:** build one image and put it into an environment repeatably.
- **Owns:** `Dockerfile`, `deploy/` scripts *(paths follow the framework's `deploy/lxc/deploy.sh` model, doc 13 §7: confirm)*, per-environment `config.json`.
- **Public interface:** the deploy script; health endpoints of AP-15 as the readiness gate.
- **Depends on:** AP-00, AP-03, WEB-01 · **Used by:** OPS-06
- **Requirements:** OQ-28, doc 02 §6, doc 13 §7 "Infra", NFR-3, doc 12 §7 · **Phase:** P3

**LLD:**

- **Files:** `Dockerfile`, `deploy/deploy.sh`, `deploy/config/<env>.json`.

```ts
// one image, two process roles (doc 14 §1): `web` (HTTP: contract + /api/v1 + static client) and `worker` (pg-boss jobs, PDF)
```

- **Behaviour:**
  1. Refuse to deploy from a dirty tree; tag the image by commit SHA.
  2. Order: build image → run migrations as `calc_migrator` (`npm run db:migrate -w apps/api`) → start `web` and `worker` as `calc_app` → health check → switch traffic. The server never uses the migrator credential.
  3. `config.json` is runtime config (API base, `assistant.endpoint`, flags); secrets come from the environment or a secret manager, never from the image or the repo.
  4. PostgreSQL runs as a separate container or service; the bucket is private.
  5. Hosting is in an India region (records must be held in data centres in India, doc 08 §4).
  6. HTTPS terminates at the load balancer or proxy; HSTS, CSP and the other headers are AP-05's.
  7. Rollback is redeploying the previous SHA; migrations after release are forward-only (expand, then contract).
  8. The worker image contains the Chromium that the PDF renderer needs.
- **Errors:** failed migration or health check stops the deploy before traffic moves.
- **Tests:** deploy to staging from CI; a dirty tree is refused; `web` starts without the migrator credential present.

---

## OPS-06 `backup-dr` — backups, recovery, restore drill

**HLD:**

- **Purpose:** meet the recovery targets and prove them.
- **Owns:** backup schedule, WAL archiving config, the restore runbook.
- **Public interface:** runbooks; a quarterly drill report.
- **Depends on:** OPS-05 · **Used by:** —
- **Requirements:** NFR-3 (RPO ≤ 15 min, RTO ≤ 4 h), doc 02 §7 "Backups/DR", doc 08 §5 · **Phase:** P3

**LLD:**

- **Files:** `deploy/backup/`, `docs` runbooks *(location confirm)*.

```ts
// targets: daily full backup + continuous WAL archive (PITR) · RPO ≤ 15 min · RTO ≤ 4 h · restore drill every quarter
```

- **Behaviour:**
  1. PostgreSQL: daily full backup and continuous WAL archiving; point-in-time recovery to any moment within retention *(retention length not stated: confirm)*.
  2. Object storage: bucket versioning on, so an overwritten or deleted document can be restored.
  3. Backups are encrypted and stay in India; the field-encryption keys are backed up separately from the data (losing them loses PAN and bank fields).
  4. Restore drill every quarter into a scratch environment: restore, run `db:check-*`, compare row counts and the latest audit log id, record the time taken.
  5. After a crash or failover the UNLOGGED tables (`iam.throttles`, `iam.oauth_states`) are empty and are not on the replica: rate counters restart and in-flight OAuth logins must be restarted (doc 05 §2). This is expected and is in the runbook.
  6. pg-boss jobs are ordinary logged tables and survive; a job in flight at the crash is retried, so handlers are idempotent.
  7. Incident clocks (CERT-In 6 hours, Data Protection Board 72 hours) are in the breach runbook of doc 08 §4, not here.
- **Errors:** a failed backup or a WAL archive gap raises an alert (AP-15).
- **Tests:** the quarterly drill; an automated nightly restore of the latest backup into a throwaway database *(confirm)*.
