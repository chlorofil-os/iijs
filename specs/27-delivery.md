# 27 — Dependency-ordered delivery

A row is complete when its evidence exists for each applicable profile. Specs define target behaviour. Migrations and the published OpenAPI file describe current storage and wire support.

| Order | Units | Depends on | Acceptance evidence |
| --- | --- | --- | --- |
| 1 | DB-01, TEN-01, ENT-01 | AP-01, AP-05, AP-18 | resolve scope before repositories, deny missing context, profile matrix |
| 2 | DB-02/03, TEN-02/03 | 1 | SQLite restart and promotion, pooled isolation, restore and placement fencing |
| 3 | IAM, ENT-02, BILL-01, BRAND-01 | 1–2 | role and module matrix, revision checks and free installation |
| 4 | CAT, TAR, CC, QUO, WEB-03–05 | 3 | golden vectors, NCB transfer, rounding parity, authoritative quote and PDF replay |
| 5 | PRT, POL, WEB-07, POL-04 | 3–4 | KYC, booking, import, renewals, local and hosted extraction gates |
| 6 | COM, RPT, WEB-08 | 5 | M-12–15, scoped statements, reversal and tax-year tests |
| 7 | BILL-02/03, BRAND-02/03 | 3 | billing replay and domain reassignment tests |
| 8 | OPS-03–12 | all applicable rows | generated contract and client parity, load and recovery evidence, doc 11 launch approvals |

For every row update doc 06, CD-01, DT-01 and schema migrations before enabling clients. A pending professional gate blocks its affected capability. No fallback may silently activate it.

## Status following the audit

| Finding in doc 21 | Changes available for verification in the dev environment | Remaining work |
| --- | --- | --- |
| Calculator | Migration 0027 stores transfer eligibility and rounding. TAR-04, QUO and WEB use the published defaults. Migration 0028 reconciles signed adjustments and retains GST groups. Browser and API tests cover whole-rupee saving. | Complete the publication lifecycle, verify enabled transfer, offline replay and mixed insurer defaults. Confirm the source tariff before launch. |
| M-12 to M-14 | Migration 0022, batch PDF ownership, masked Aadhaar verifier hook. Existing TDS field retained. | Wire verified evidence and expiry, local masking verifier and COM handlers. Reconcile pre-existing GST rows before upgrade. |
| Reporting and search | Migration 0021 adds trigram indexes and two invoker views. | Remaining RPT-01 reports, plan checks, SQLite lookup and restore verification. |
| AI | Local or hosted Messages endpoints with a separate approval and document preparation callback; POL-04's callback reads the file through the `pdfprep` sidecar and masks it. | Approve a provider (OQ-47). No processing without it. Other protocols require adapters. |
| Contract | Published operations include module settings, session capabilities and quote rounding inputs. Development sign-in excluded. | Verify handlers and response schemas, add control and product APIs, publish and regenerate. |
| Deployment | Dedicated PostgreSQL binds placement and session epochs. The workspace reads effective modules at startup. Quote saves and tariff reads recheck access. The SQLite lease queue is separate. | Integrate storage, tenant registry and scope into request, sync and worker lifecycles. Billing and white-labelling extensions remain design work for implementation. |

Run migration checks on an isolated development database before rollout. Verify prior data presence before 0022, review the generated DB projection, run the workspace checks and build the target contract. The new SQLite test uses Node's built-in SQLite API. Do not enable pooled database placement or switch the web process to SQLite based on these changes alone.

## Review of 2026-12-22: progress and todo

Verified in the dev environment (`npm run check`, `e2e/isolated.sh`, `e2e/quote.mjs`, `e2e/quote-browser.mjs`, Chrome).

| # | Finding | State | Commits |
| --- | --- | --- | --- |
| 1 | Server provisioned desk, board and tariff-root workspaces the client discards (one `rootType` per mount) | Done: only `book` workspaces are provisioned and listed (`MOUNTED_ROOT_TYPE`) | `fb7b48a` |
| 2 | `round_off` summed into a premium disclosure section, so sections did not add up to net | Done: "Rounding adjustment" row after GST, section `payable`; engine 2.2.0 | `6f432d1`, `691f61a` |
| 3 | Any user could choose the premium rounding | Done: read-only note for everyone; override for `tariff_admin` / `super_admin` only; server refuses others with 403 | `a09b732` |
| 4 | Class schema rebuilt the whole tariff bundle per request, ignored `on`, 503 without a card | Done: cached per bundle tag, `?on=`, constant lists as fallback; spec 17 CAT-01 b5 | `10fa0e6`, `6ec658f` |
| 5 | A deleted workspace came back from a cached tab | Done: `workspace.deleted_workspaces` (migration 0029); re-create 409, document PUT 404 | `199b046` |
| 6 | Quote and comparison cards inconsistent; old-app wording | Done: one searchable insurer picker, same rounding note, named missing field, "GST 18%", new disclaimer, labelled engine-size ranges, even chip grids | `a09b732`, `e82627f` |
| 7 | Framework usage gaps | Done: `ctx.confirm`, `onError`, `describe` ≤ 2 KB, assistant seeded only when configured, `workspaces: true` required, "This month" view, server card placement | `b6f47d9`, `199b046` |
| 8 | Doc drift and unfiled framework needs | Done: docs 11, 13, 14, 15, 19 and CONTRIBUTING.md; needs filed in chlorofil `specs/app-requirements.md` (A-1 to A-7) | `aa7410f`, `99996d8`, `bcdabea`, `812b60d` |

Todo:

- [x] Every role gets a book; its other tools are cards in it (OQ-63).
- [ ] Confirm or change the proposed defaults OQ-62 to OQ-69 in doc 11 (including "This month" by UTC or IST month, OQ-68).
- [ ] Push the framework needs commit `42af0c6b` in the chlorofil repo (remote `chlorofil-os/chlorofil-src`) once approved.
- [x] `PUT …/document` applies the placement rules to every card it adds, moves or changes in type, as a push does (OQ-66).
- [ ] Hash navigation to a freshly created workspace bounces back until reload (framework shell behaviour; file with the framework if it persists).
- [x] WS-03: a change saved on one device is sent within about a second to every open stream of the workspace, whichever web node serves it (`GET /workspaces/{ws}/sync/stream`; `/capabilities` declares L3 with stream tickets for bearer clients, migration 0048).
- [x] WS-04: staff share a card, with everything inside it, with another active member of staff, by grant (viewer, editor or owner) or by a viewer link; never the whole workspace, and agents, partners and customers do not share; a grant names the person (migration 0049, OQ-81).
- [ ] WS-04 is served and not offered: `/capabilities` declares no L4, so the shell hides Share. An earlier build found that the shell (0.4.1) puts a stand-in root in place of a partly readable workspace when the app's root type is not `container`; the changelog up to 0.4.3, the version in use, names no change to it. Once a browser check with two people passes, add `L4` to the levels in `apps/api/src/server.ts`. (OQ-64, OQ-81).
- [x] WS-04 grants are audited, ids only: `card_shared` each time one is made or its role set, `card_share_ended` with the reason (`revoked`, `account_closed`, `staff_role_lost`) when it ends. A role change (`UserRolesChanged`, IAM-01) ends the direct grants to someone left without a staff role; their link grants and the grants they gave stay (OQ-88).
- [x] WS-05 is mounted on the contract surface, its contract operations with its inbox (OQ-82).

## Quote documents (QUO-03)

Built: the PDF job names the quote only and prints the insured block; `pdf_failed`; staff access to any quote's PDF; QR check with its public page (off by default); the two-year sweep of `quotes.subjects`; migration 0031 (a partner sees the PDFs of its own quotes); the rows of a rate card are read in key order; Chromium in the dev image.

- [x] Shared links (`quotes.share_links`, migrations 0039 and 0040) last 7 days unless the user chooses, 30 at most; both are the site setting `quotes.share_links`. The owner sees and ends them. They open the PDF only; the L4 link of doc 06 §4 still needs WS-04 (OQ-64).
- [x] `POST /quotes/{id}/convert`: served by POL-02, because the check of the partner needs PRT-01; `GET /me/capabilities` says whether to offer it. Off until `features.flags.quote_conversion` is on.
- [x] Staff see every quote, with filters and ordering, in the Quotes card.

## Deployment, partners, policies, commission and payouts

Built: OPS-05 and OPS-06 (`deploy/README.md`), with `deploy/watch.sh` (OPS-09: uptime, backup age, disks, failed jobs, certificates) and `deploy/rotate-key.sh` (OPS-10: a new key version, put back when the app does not come up), PRT-01 to PRT-03, POL-01, POL-02, COM-01 to COM-06, POL-03, POL-05, RPT-01, and the operation cards (WEB-08, doc 19). Modules `partners`, `policies`, `commissions`, `payouts`, `renewals` and `reporting` are installed and off until an administrator switches them on.

Decisions taken where the specs were silent or disagreed, all to confirm:

- [x] Changing the PAN, bank account or licence withdraws the verification of the document that proved it: the document is rejected with a reason, on record, the gate falls back and the partner is told which proof needs a new check (`PartnerKycVerified` with `lost`; OQ-83).
- [x] A renewed licence waiting for its check does not end the authority of the verified one: it holds until the old licence expires or the renewal is verified (migration 0054; OQ-83, to confirm with counsel).
- [x] A payout needs a verified bank account, when the draft is made and at approval (`409 bank_not_verified`); statements for unregistered partners have their own number series, `<prefix>-<YY-YY>-<NNNNNN>` per partner (OQ-83, to confirm with a tax adviser).
- [ ] With a tax adviser: every rate and threshold, TDS to the paisa rather than the rupee, a certificate whose limit is smaller than the entry, tax on adjustments, a bounced payout without a second tax.

Open:

- [ ] ClamAV is the scanner (`CLAMD_ADDRESS`, doc 20 §4); confirm the product.
- [x] OPS-12 release path: migrate, worker, web, smoke check with a golden calculation (G1); a release history and `deploy/rollback.sh`, which goes back without a migration; a CycloneDX SBOM per image and per release (`deploy/README.md`, OQ-90).
- [x] OPS-12 signed images: `deploy/publish.sh` pushes both images to the private registry in `REGISTRY` tagged by commit and signs each digest with cosign and a key pair, the SBOM attached as a CycloneDX attestation, nothing in the public log; `deploy.sh` and `rollback.sh` verify and pull by digest and refuse an image that fails; cosign is a pinned, checksum-checked release (`deploy/cosign.sh`, `deploy/README.md`, OQ-93).
- [ ] OPS-12, waiting for a decision, a tool or an account: the image scan, contract and e2e tests against the built image, the staging sign-in of the smoke check (OQ-90); a pipeline job that publishes and signs (OQ-93). The operator creates the key pair and a registry token (`deploy/README.md`, Signed images).
- [x] OPS-11 database: PostgreSQL 18 everywhere; PgBouncer 1.26 (transaction mode) in M and L with a connections budget checked by every release (`deploy/db/budget.sh`); `deploy.sh` and `rollback.sh` start the database of the profile; `/readyz` needs the primary only; M a streaming standby and manual failover (`deploy/db/failover.sh`); L Patroni + etcd + HAProxy with a synchronous standby and a read replica; pgBackRest to object storage in M and L; an upgrade from 16 (`deploy/README.md` "Database", OQ-92).
- [ ] OPS-11 open: the reports read the primary, not the replica, and show no "as of" time (an RPT-01 and contract change); fencing on hosts of their own, a second HAProxy and TLS for etcd come with multi-host installations; replication and failover proved by tests of the scripts, not yet on a real host (OQ-92).
- [x] Deploy follow-ups: `deploy.sh` builds the `pdfprep` image on the host and starts it with `clamd`, `init-env.sh` writes `PDFPREP_ADDRESS` (OQ-95); `smoke.sh` and `watch.sh` use the compose files of the profile, and `watch.sh` checks the database services of the topology, never a fenced node (OQ-92).
- [ ] POL-04 (reading policies with AI) is built behind AI-1, off by default, and tested against a stub provider and a stub `pdfprep` sidecar: the sidecar reads the text (poppler and tesseract), our code masks it, only text reaches the model (OQ-94). It waits only for an approved provider (OQ-47) to switch on and test live. WS-06 (the assistant turn endpoint) is built behind the AI flag, off by default, and tested against a stub provider; it waits for an approved provider to switch on and test live (OQ-85). It takes the ChloroFilOS 0.5.0 message parts: text and card mentions; attachments are refused with `422`, since no L5 is offered (OQ-91). WEB-12 (the assistant card) waits for both.
- [ ] With a tax adviser: whether a payout that is sent again may stand on a new tax invoice, as it does now.
- [x] WEB-07: the partner desk holds a Statement card (the period, the totals read last on its tile, the statement with its PDF, XLSX and CSV downloads and the commission entries behind it) and the policies a partner pins to it; the server's placement table allows both on the desk only (OQ-84).
- [x] A partner statement as XLSX, CSV and PDF; the PDF, up to 2 000 entries, is printed by the worker for the request and not kept: a file no request took is deleted a minute after the request stopped waiting (OQ-76).
- [x] No bank file: payouts move no money. The payment is made in another system and finance records its reference (COM-05).
- [x] A renewal reminder whose day passed without a worker goes out on one of the next three days, once (OQ-78).
- [x] Cut and pay: what a partner kept on a cancelled policy becomes a recoverable, unpaid TDS and clawbacks are taken off the next payouts or flagged as owed by the partner (`mis.cut_and_pay_config.offset_mode`), and booking checks the partners allowed it and their caps (`mis.cut_and_pay_partners`, empty by default). Migration 0045, OQ-72.
- [ ] Cut and pay stays switched off until counsel advises (OQ-40). Recoveries carry no commission (taxable value 0); the payout document and the statement name them ("Cut-and-pay recovery"), and the Commission card lists what cut and pay left owing, where finance records a receivable paid in another system (OQ-77).
- [ ] Inactive partners cannot sign in, so `inactive_statement_access` has no effect yet.
- [x] The published contract has no partner, policy, commission or payout operations yet. CD-01 publishes every operation the PRT-01 to PRT-03, POL-01 to POL-03, POL-05, COM-01 to COM-06 and RPT-01 handlers serve; `/extract/policy` waits for its handler.
- [x] The policy list exports as XLSX or CSV (`GET /policies/export`, RPT-01, from the Policies card): the filters of the list, the partner code, the insurer and the customer by name, a partner's own policies only, at most 50 000, audited without the search text (OQ-79).
- [x] OPS-03 findings of a contract:fuzz run, on the code: a broken upload (cut off, no boundary) answers `400`, not `500`; a zero byte in any text, or `\u0000` in a JSON document, answers `422` on `/api/v1` and `400` on the ChloroFilOS contract; `GET /quotes` refuses an unknown class, cover or a blank search (`422`), and a save whose `Idempotency-Key` is not its `client_request_id` answers `422` under `client_request_id`. The contract states the nulls of `/app-config`, a tariff document with its content, and that no JSON request takes unknown members (`contract-domain/requests.test.mjs`) (OQ-80).
- [x] The contract lists every member `GET /app-config` answers, `default_locale`, `active_locales` and `landing` included, so the closed response schema of contract:fuzz accepts it (OQ-86).
- [ ] Built, to confirm on the next `contract:fuzz` run: the Schemathesis `unsupported_method` check is on and `/api/v1` answers a method a known path does not have with `405 method_not_allowed` and an `Allow` header, not `404`. `ignored_auth` is off, since it cannot drop the bearer token the run sends and a bearer request is authenticated by the token alone; the `refusedCredentials` scenario asserts that no credential, a made-up token and a made-up cookie answer `401` (OQ-89).
- [ ] A repeated `POST /policies` or `POST /payout-batches` answers `409`, not the first record that POL-02 rule 5 promises; the contract says so (OQ-71). A client that lost the first answer reads the record back from the list.
- [x] The account card downloads the person's data and deletes their account; the workspace is archived, out of reach of its owner, shared staff and WS-04 grantees, and its links are not redeemed (migration 0051, OQ-74).
- [ ] An archived workspace is kept without an end date, and no screen lists or restores one (OQ-74).
- [x] A notification scheduled in a workspace before it was archived reaches nobody: the WS-05 delivery jobs ask whether the workspace is archived, take its pending row and settle its held channel deliveries as `skipped` (`workspace_archived`). WS-05 registers an `Anonymiser` (a deleted user's inbox, watches, user channels and Web Push subscriptions go, the preferences return to the defaults) and a `DataExporter` (notifications, preferences, watches, channels without secrets) (OQ-74, OQ-75).
- [x] Every notification AP-13 queues (not codes, sign-in links, invitations or shared quotes) also lands in the recipient's WS-05 inbox, in their book, once per delivery job (port `InAppChannel`, doc 14 §6; OQ-75). Signing out clears the browser's storage (`Clear-Site-Data`), as deleting the account does. A partner who books a policy themselves is not told of it.
- [x] WS-05 is mounted: its contract operations (people, activity, inbox, scheduled notifications, channels, preferences, push subscriptions, watches) answer on the contract surface, its two queues run in the worker, and `/capabilities` declares `notifications` with its connectors. Webhook and Web Push targets must be public `https` on port 443 or 8443, checked at registration and again at each delivery against the address connected to, no redirect followed; Web Push is offered only with the `WEB_PUSH_*` keys, and without them the server starts and push subscriptions answer `501` (OQ-82).
- [x] The WS-01 card and document writes and the WS-02 push record their WS-05 activity in the same transaction: the activity feed and card watches fill, and `/capabilities` declares `features.activity`. `GET /me/stream` (with `POST /me/stream-ticket`) streams each user's inbox and watch changes from a feed every node shares, replays after the last event received and answers any other position with `user.reset` (migration 0055, OQ-87).
- [x] The workspace stream sends `activity.appended` for each activity entry once its change feed reaches the entry's writes, cut to the cards the caller can read and replayed after a resume checkpoint, so a client no longer reads `GET /workspaces/{ws}/activity` again to see new entries (migration 0057, OQ-87).
- [ ] One PostgreSQL backend stopped during one of about ten trial backups and the database restarted. Not reproduced; the app rides over it.

## Passkeys (IAM-06)

Built on `node:crypto` without a library: registration without attestation, sign-in, confirmation of sensitive actions, rename and removal. ES256, Ed25519 and RS256.

A step-up is recorded with its method and opens only the actions that accept it; a recovery code opens the change of factors alone (migration 0038). Sessions from before the migration confirm once more.

- [x] IAM-07: Google and Microsoft accounts sign in and can be linked (`iam/oauth`). A provider is offered once its `OAUTH_<NAME>_CLIENT_ID` and `_CLIENT_SECRET` are set and `auth.oauth_providers` does not switch it off; the redirect address to register is `<origin>/api/v1/auth/oauth/<name>/callback`. Staff need `auth.staff_oauth_domains` (Google) or the tenant (Microsoft). A development machine without credentials gets a stand-in for Google. Not yet tried with the real providers.
- [ ] An outside review of `iam/passkeys/webauthn.ts` before production, or a maintained library in its place.
