// WEB-05 quoting: the `book` card's data (doc 13 §5): the agent's book, the root of a quoting
// workspace. Pure.
import { isRecord } from "../quote";

export interface BookData {
  readonly agentName?: string;
  readonly defaultInsurer?: string;
}

export function isBookData(data: unknown): data is BookData {
  return (
    isRecord(data) &&
    (data["agentName"] === undefined || typeof data["agentName"] === "string") &&
    (data["defaultInsurer"] === undefined || typeof data["defaultInsurer"] === "string")
  );
}

export const defaultBookData = (): BookData => ({});
