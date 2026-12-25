/** Who is looking and what is switched on, read once and shared by the operation cards opened close together. */
import { api } from "../../api-client";
import { getMe, type Me } from "../../auth-ui";

export interface Session {
  readonly me: Me;
  readonly modules: readonly string[];
  readonly canConvert: boolean;
  readonly has: (...roles: string[]) => boolean;
}

/** How long one read serves: a card opened later reads again, so a role or module changed elsewhere shows within this. */
export const SESSION_TTL_MS = 30_000;

let held: { readonly at: number; readonly value: Promise<Session> } | undefined;

/**
 * The session, from one `/me` and one `/me/capabilities` read shared by every card that asks within {@link SESSION_TTL_MS}
 * (each card used to read both again). A read that fails is not kept. The read is not tied to the card that started it,
 * so closing that card does not cancel it for the others.
 */
export function loadSession(now: () => number = Date.now): Promise<Session> {
  const at = now();
  if (held !== undefined && at - held.at < SESSION_TTL_MS) return held.value;
  const value = Promise.all([getMe(), api.get("/me/capabilities")]).then(([me, { data }]): Session => ({
    me,
    modules: data.modules,
    canConvert: data.quote_conversion,
    has: (...roles) => me.roles.some((role) => roles.includes(role)),
  }));
  held = { at, value };
  value.catch(() => {
    if (held?.value === value) held = undefined;
  });
  return value;
}

/** Drops the shared read, so the next card reads again: after a module is switched here. */
export function forgetSession(): void {
  held = undefined;
}
