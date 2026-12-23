// WEB-05 quoting: the `client` card's data (doc 13 §5): a person the agent quotes for. Optional
// structure, never a gate: a quote does not need a client. Pure.
import { isRecord } from "../quote";

export const CLIENT_TYPE = "client";

export interface ClientData {
  readonly name: string;
  readonly mobile?: string;
  readonly email?: string;
}

/** An Indian mobile number (quote-flow-rules §1.1). */
export const MOBILE = /^[6-9]\d{9}$/;
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isClientData(data: unknown): data is ClientData {
  return (
    isRecord(data) &&
    typeof data["name"] === "string" &&
    (data["mobile"] === undefined || typeof data["mobile"] === "string") &&
    (data["email"] === undefined || typeof data["email"] === "string")
  );
}

export const defaultClientData = (): ClientData => ({ name: "" });
