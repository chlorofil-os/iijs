// WS-03 stream: public interface (specs/19 "## WS-03"). The L3 SSE stream of workspace changes
// over the WS-02 change feed and the stream-ticket route for bearer clients; AP-00 builds the
// service (`createStreamService`), registers the routes on the contract scope
// (`registerStreamRoutes`), declares L3 with feature `streamTicket` and `streamMaxSeconds` in
// /capabilities, and ends the open streams on stop (`closeAll`).
// The stream tickets live in `workspace.stream_tickets` (migration 0048), so a ticket issued on
// one web node opens a stream on any other (`createStreamTickets(db)`); AP-00 hands the store in.
// (confirm: the HLD gives `openStream(principal, ws, fromCheckpoint, reply)`; it also takes how
// the request authenticated (`StreamSession`), `fromCheckpoint` is null for "from the head"
// (contract: a stream without Last-Event-ID starts at the head), and `canStream` /
// `redeemStreamTicket` are the 404 and ticket checks the routes make before a stream is opened.)
export {
  HEARTBEAT_SECONDS,
  POLL_MILLISECONDS,
  REVALIDATE_SECONDS,
  STREAM_MAX_SECONDS,
  UNKNOWN_CHECKPOINT,
  createStreamService,
} from "./sse.js";
export type { StreamActivity, StreamOptions, StreamService, StreamSession, StreamTimings } from "./sse.js";
// The SSE framing and the admission check, shared with the WS-05 user stream (`GET /me/stream`).
export { admitted, frame } from "./sse.js";
export { STREAM_TICKET_SECONDS, createInMemoryStreamTickets, createStreamTickets } from "./ticket.js";
export type { StreamTickets, TicketGrant } from "./ticket.js";
export { registerStreamRoutes, revalidateWith } from "./routes.js";
export type { StreamRouteOptions } from "./routes.js";
