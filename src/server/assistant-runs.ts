import "server-only";
import { randomUUID } from "node:crypto";

/**
 * An assistant turn runs on the server, apart from the HTTP request that started
 * it. The panel polls the run for new events, so a reload or a lost connection
 * does not stop the model, kill a CLI process, or reject an open confirmation:
 * the panel reattaches, replays the events so far, and follows the rest.
 */
export type RunStatus = "running" | "done";

type Run = {
  id: string;
  events: unknown[];
  status: RunStatus;
  controller: AbortController;
  listeners: Set<() => void>;
  finishedAt?: number;
};

// Route handlers can be compiled as separate bundles, so the map lives on
// globalThis, like the approval gate.
type RunGlobal = typeof globalThis & { __managrAssistantRuns?: Map<string, Run> };
const runs = ((globalThis as RunGlobal).__managrAssistantRuns ??= new Map<string, Run>());

/** A finished run stays readable for a while, so a reload right after the answer still finds it. */
const KEEP_FINISHED_MS = 10 * 60_000;
/** A run nobody stops ends here at the latest; a CLI turn may wait for approvals. */
const MAX_RUN_MS = 30 * 60_000;

function prune(now = Date.now()): void {
  for (const [id, run] of runs) {
    if (run.status === "done" && run.finishedAt !== undefined && now - run.finishedAt > KEEP_FINISHED_MS) runs.delete(id);
  }
}

function notify(run: Run): void {
  for (const listener of [...run.listeners]) listener();
}

/**
 * Start a run. `produce` receives the run's own abort signal, not the request's,
 * and pushes events through `emit`. The run ends when `produce` settles.
 */
export function startRun(produce: (emit: (event: unknown) => void, signal: AbortSignal) => Promise<void>): string {
  prune();
  const run: Run = {
    id: randomUUID(),
    events: [],
    status: "running",
    controller: new AbortController(),
    listeners: new Set(),
  };
  runs.set(run.id, run);
  const timer = setTimeout(() => run.controller.abort(), MAX_RUN_MS);
  const emit = (event: unknown) => {
    if (run.status === "done") return;
    run.events.push(event);
    notify(run);
  };
  void produce(emit, run.controller.signal)
    .catch((error) => {
      if (!run.controller.signal.aborted) {
        console.error(error);
        emit({ type: "error", message: error instanceof Error ? error.message : "The assistant failed." });
      }
    })
    .finally(() => {
      clearTimeout(timer);
      if (run.controller.signal.aborted) run.events.push({ type: "stopped" });
      run.status = "done";
      run.finishedAt = Date.now();
      notify(run);
    });
  return run.id;
}

export function runExists(id: string): boolean {
  return runs.has(id);
}

/** Stop a run on the user's request. Unknown ids are ignored. */
export function stopRun(id: string): boolean {
  const run = runs.get(id);
  if (!run) return false;
  run.controller.abort();
  return true;
}

export type RunSlice = {
  /** The events after the requested position. */
  events: unknown[];
  /** The position to ask for next. */
  next: number;
  /** The run has ended; no event follows `next`. */
  done: boolean;
};

/** Default and cap for how long one poll waits for a new event. */
export const POLL_WAIT_MS = 20_000;
/** After the first new event, wait this long for more, so token deltas travel in batches. */
const COALESCE_MS = 40;

function slice(run: Run, after: number): RunSlice {
  const start = Math.max(0, Math.min(after, run.events.length));
  return { events: run.events.slice(start), next: run.events.length, done: run.status === "done" };
}

/**
 * Long poll: answer with the events after `after` as soon as there is at least
 * one, or when the run ends, or after `waitMs` with none. Each answer is a short,
 * complete response, so a scanning proxy or antivirus web filter that holds a
 * response until it ends (Sophos does, for browsers) cannot hold the stream back.
 * Returns null for an unknown run.
 */
export async function readRun(id: string, after = 0, waitMs = POLL_WAIT_MS, signal?: AbortSignal): Promise<RunSlice | null> {
  const run = runs.get(id);
  if (!run) return null;
  const ready = () => run.events.length > after || run.status === "done";
  if (!ready() && waitMs > 0 && !signal?.aborted) {
    await new Promise<void>((resolve) => {
      let coalesce: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        clearTimeout(timer);
        if (coalesce) clearTimeout(coalesce);
        run.listeners.delete(listener);
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      const listener = () => {
        if (run.status === "done") finish();
        else if (ready()) coalesce ??= setTimeout(finish, COALESCE_MS);
      };
      const timer = setTimeout(finish, Math.min(waitMs, POLL_WAIT_MS));
      run.listeners.add(listener);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }
  return slice(run, after);
}

/** For tests: forget every run. */
export function clearRuns(): void {
  for (const run of runs.values()) run.controller.abort();
  runs.clear();
}
