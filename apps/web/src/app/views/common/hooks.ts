// Shared by the first-party views: loading a resource and running an action against the domain
// API with a pending state and the failure kept for display.
import { useCallback, useEffect, useRef, useState } from "react";
import { ABORTED_CODE, isProblem } from "../../api-client";

export type Loaded<T> =
  | { readonly status: "loading" }
  | { readonly status: "ok"; readonly data: T }
  | { readonly status: "error"; readonly error: unknown };

/**
 * Runs `load` on mount and whenever `key` changes, aborting the previous run. Returns the state
 * and a `reload` function.
 */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, key: string): readonly [Loaded<T>, () => void] {
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });
  const [round, setRound] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    loadRef.current(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ status: "ok", data });
      },
      (error: unknown) => {
        if (controller.signal.aborted || isProblem(error, ABORTED_CODE)) return;
        setState({ status: "error", error });
      },
    );
    return () => controller.abort();
  }, [key, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  return [state, reload] as const;
}

export interface Action {
  readonly pending: boolean;
  readonly error: unknown;
  /** Runs `fn`; resolves to its value, or undefined when it failed (the failure is kept in `error`). */
  run<T>(fn: () => Promise<T>): Promise<T | undefined>;
  clear(): void;
}

/** One action at a time with its pending state and last failure. */
export function useAction(): Action {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setPending(true);
    setError(undefined);
    try {
      return await fn();
    } catch (failure) {
      if (mounted.current) setError(failure);
      return undefined;
    } finally {
      if (mounted.current) setPending(false);
    }
  }, []);
  const clear = useCallback(() => setError(undefined), []);
  return { pending, error, run, clear };
}

/** Whole seconds left until `until` (ms since epoch), ticking every second; 0 when passed. */
export function useCountdown(until: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === undefined) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [until]);
  return until === undefined ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}
