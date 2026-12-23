// AP-16 events: public interface (specs/16 "## AP-16"). Lets a lower unit cause work in a higher
// one without importing it (doc 14 §2 rule 3, §5).
//
//  - publish(trx, event) enqueues one AP-08 job per subscriber through the caller's transaction:
//    the event exists only if the publisher commits (behaviour 1, doc 14 §2 rule 5);
//  - each subscriber has its own queue `events.<EventName>.<handlerName>`, so one failing handler
//    is retried and dead-lettered on its own and never re-runs the others;
//  - delivery is at least once: a handler is idempotent on `eventId` or a business key
//    (behaviour 4); it runs as the `system` actor (ctx.withTransaction);
//  - the audit row of the change (behaviour 6) is written by the publisher through AP-07 in the
//    same transaction; this unit does not depend on AP-07;
//  - a job reaches one worker only: cache-drop events (`*Published`) are a hint, TAR-04 also
//    checks the published checksums itself (behaviour 5).
//
// Like AP-08, the unit is built by AP-00 (createEvents) and handed to the units that list AP-16.
// (confirm: factory shape) Every subscribe happens while the units are built, before jobs.start().
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { DEFAULT_RETRY, deadLetterOf } from "../jobs/index.js";
import type { JobContext, Jobs, QueueDef } from "../jobs/index.js";
import { DOMAIN_EVENT_NAMES, EVENT_SCHEMAS } from "./catalogue.js";
import type { DomainEvent, DomainEventName, EventOf } from "./catalogue.js";

export { DOMAIN_EVENT_NAMES, EVENT_SCHEMAS } from "./catalogue.js";
export type { DomainEvent, DomainEventName, EventOf } from "./catalogue.js";

/** What one subscriber queue carries. */
interface Envelope<N extends DomainEventName> {
  eventId: string;
  event: EventOf<N>;
}

export type EventHandler<N extends DomainEventName> = (event: EventOf<N>, eventId: string, ctx: JobContext) => Promise<void>;

export interface SubscribeOptions {
  /** (confirm: the specs give no retry counts per handler; AP-08 DEFAULT_RETRY) */
  retryLimit?: number;
}

export interface Events {
  /** Enqueues the event for every subscriber in the caller's transaction. Resolves to the event id. */
  publish(trx: Db, event: DomainEvent): Promise<string>;
  /**
   * Registers `fn` as the handler `handlerName` of the event. A handler name is unique per event
   * and becomes part of a queue name: letters, digits, `_`, `-`, `.`; conventionally
   * `<unit>.<purpose>` (`COM-04.accrue`).
   */
  subscribe<N extends DomainEventName>(name: N, handlerName: string, fn: EventHandler<N>, opts?: SubscribeOptions): void;
}

export class EventsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventsError";
  }
}

const HANDLER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/;

function queueName(event: DomainEventName, handlerName: string): string {
  return `events.${event}.${handlerName}`;
}

export function createEvents(jobs: Jobs): Events {
  // event name → its subscriber queues
  const subscribers = new Map<DomainEventName, QueueDef<Envelope<DomainEventName>>[]>();

  return {
    async publish(trx, event) {
      const schema = EVENT_SCHEMAS[event.name] as z.ZodType;
      if (schema === undefined) throw new EventsError(`unknown event ${String((event as { name: unknown }).name)}`);
      // Validated even without subscribers: the payload rules hold for every event (behaviour 3).
      const parsed = schema.safeParse(event);
      if (!parsed.success) {
        throw new EventsError(`event ${event.name} is invalid at ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
      }
      const eventId = randomUUID();
      for (const queue of subscribers.get(event.name) ?? []) {
        await jobs.enqueue(trx, queue, { eventId, event });
      }
      return eventId;
    },

    subscribe(name, handlerName, fn, opts = {}) {
      if (!DOMAIN_EVENT_NAMES.includes(name)) throw new EventsError(`unknown event ${String(name)}`);
      if (!HANDLER_NAME.test(handlerName)) throw new EventsError(`invalid handler name ${JSON.stringify(handlerName)}`);
      const list = subscribers.get(name) ?? [];
      const queue = queueName(name, handlerName);
      if (list.some((existing) => existing.name === queue)) throw new EventsError(`handler ${handlerName} of ${name} is registered twice`);

      const envelope = z.object({ eventId: z.uuid(), event: EVENT_SCHEMAS[name] }) as unknown as z.ZodType<Envelope<typeof name>>;
      const def = jobs.defineQueue<Envelope<typeof name>>({
        name: queue,
        schema: envelope,
        retryLimit: opts.retryLimit ?? DEFAULT_RETRY.retryLimit,
        retryBackoff: true,
        deadLetter: deadLetterOf(queue),
        handler: (payload, ctx) => fn(payload.event, payload.eventId, ctx),
      });
      list.push(def as unknown as QueueDef<Envelope<DomainEventName>>);
      subscribers.set(name, list);
    },
  };
}
