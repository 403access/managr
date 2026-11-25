import { afterEach, describe, expect, it } from "vitest";
import { clearRuns, readRun, runExists, startRun, stopRun } from "@/server/assistant-runs";

afterEach(() => {
  clearRuns();
});

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** Poll like the panel does until the run ends, and keep every page. */
async function pollAll(id: string, waitMs = 1_000) {
  const pages: { events: unknown[]; next: number; done: boolean }[] = [];
  let after = 0;
  for (;;) {
    const page = await readRun(id, after, waitMs);
    if (!page) throw new Error("run vanished");
    pages.push(page);
    after = page.next;
    if (page.done) return pages;
  }
}

describe("assistant runs", () => {
  it("hands out events as they happen, not when the run ends", async () => {
    const step = gate();
    const id = startRun(async (emit) => {
      emit({ type: "delta", text: "Hal" });
      await step.opened;
      emit({ type: "delta", text: "lo" });
      emit({ type: "reply", text: "Hallo" });
    });

    // The first poll answers with the first delta while the run still waits.
    const first = await readRun(id, 0, 1_000);
    expect(first).toEqual({ events: [{ type: "delta", text: "Hal" }], next: 1, done: false });

    // A poll with nothing new waits for the next event instead of answering empty.
    const waiting = readRun(id, 1, 5_000);
    step.open();
    const second = await waiting;
    expect(second?.events[0]).toEqual({ type: "delta", text: "lo" });
  });

  it("replays the whole run to a panel that reattaches after a reload", async () => {
    const step = gate();
    const id = startRun(async (emit) => {
      emit({ type: "delta", text: "Hal" });
      await step.opened;
      emit({ type: "reply", text: "Hallo" });
    });
    await readRun(id, 0, 1_000);
    step.open();
    const pages = await pollAll(id);
    expect(pages.flatMap((page) => page.events)).toEqual([
      { type: "delta", text: "Hal" },
      { type: "reply", text: "Hallo" },
    ]);
    // A finished run still answers, from any position.
    expect(await readRun(id, 1, 0)).toEqual({ events: [{ type: "reply", text: "Hallo" }], next: 2, done: true });
  });

  it("answers an idle poll empty after the wait, so the request never hangs", async () => {
    const step = gate();
    const id = startRun(async () => {
      await step.opened;
    });
    expect(await readRun(id, 0, 30)).toEqual({ events: [], next: 0, done: false });
    step.open();
  });

  it("stops a run through its own signal and says so", async () => {
    let seen: AbortSignal | undefined;
    const id = startRun(
      (emit, signal) =>
        new Promise<void>((resolve) => {
          seen = signal;
          emit({ type: "proposal", id: "p1", changes: [] });
          signal.addEventListener("abort", () => resolve());
        }),
    );
    expect(stopRun(id)).toBe(true);
    const pages = await pollAll(id);
    expect(pages.flatMap((page) => page.events)).toEqual([{ type: "proposal", id: "p1", changes: [] }, { type: "stopped" }]);
    expect(seen?.aborted).toBe(true);
  });

  it("reports a failure as an error event", async () => {
    const id = startRun(async () => {
      throw new Error("Claude Code stopped before it answered.");
    });
    const pages = await pollAll(id);
    expect(pages.flatMap((page) => page.events)).toEqual([{ type: "error", message: "Claude Code stopped before it answered." }]);
    expect(runExists(id)).toBe(true);
  });

  it("does not know a run it never started", async () => {
    expect(await readRun("missing", 0, 0)).toBeNull();
    expect(stopRun("missing")).toBe(false);
  });
});
