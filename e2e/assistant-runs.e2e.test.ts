import { beforeAll, describe, expect, it } from "vitest";
import { CLAUDE_CHEAPEST, baseUrl, cheapestOpencodeModel, eventsOf, hasModel, pollRun, startRun, type Selection } from "./helpers";

// A long, tool-free answer, so the text arrives over several polls.
const COUNT = "Zähle von 1 bis 80, jede Zahl als Wort in einer eigenen Zeile. Lies nichts aus den Büchern.";

/** The answer travels in more than one poll before the run ends. */
function expectIncremental(polls: Awaited<ReturnType<typeof pollRun>>) {
  const withText = polls.filter((poll) => poll.events.some((event) => event.type === "delta"));
  expect(withText.length, `deltas arrived in ${withText.length} poll(s)`).toBeGreaterThan(1);
  const firstText = withText[0];
  const last = polls.at(-1)!;
  expect(firstText.done).toBe(false);
  expect(last.at - firstText.at, "text kept arriving after the first piece").toBeGreaterThan(200);
}

describe("assistant runs over HTTP (Claude Code, cheapest model)", () => {
  let available = false;
  beforeAll(async () => {
    available = await hasModel(CLAUDE_CHEAPEST);
  });

  it("hands out the answer piece by piece while the model writes", async (context) => {
    if (!available) return context.skip();
    const runId = await startRun(COUNT, CLAUDE_CHEAPEST);
    const polls = await pollRun(runId);
    const events = eventsOf(polls);
    expect(events[0]).toMatchObject({ type: "model", providerID: "claude-cli", protocol: "claude-cli" });
    expect(events.at(-1)).toMatchObject({ type: "reply" });
    expect(String(events.at(-1)!.text)).toMatch(/achtzig/i);
    expectIncremental(polls);
  });

  it("replays a run to a panel that reattaches after a reload", async (context) => {
    if (!available) return context.skip();
    const runId = await startRun(COUNT, CLAUDE_CHEAPEST);
    // The first page sees some text, then reloads.
    const before = await pollRun(runId, { until: (events) => events.some((event) => event.type === "delta") });
    expect(before.at(-1)!.done).toBe(false);
    // The reloaded page starts over at 0 and gets everything, including what it missed.
    const after = await pollRun(runId, { after: 0 });
    const replay = eventsOf(after);
    expect(replay.slice(0, eventsOf(before).length)).toEqual(eventsOf(before));
    expect(replay.at(-1)).toMatchObject({ type: "reply" });
  });

  it("waits for the panel before a write and does not run a rejected one", async (context) => {
    if (!available) return context.skip();
    const runId = await startRun(
      'Lege mit save_customer sofort einen neuen Kunden mit dem Namen "E2E Probe GmbH" an. Keine weiteren Fragen, keine anderen Werkzeuge außer update_plan.',
      CLAUDE_CHEAPEST,
    );
    let proposals = 0;
    const polls = await pollRun(runId, {
      onEvent: async (event) => {
        if (event.type !== "proposal") return;
        proposals += 1;
        const response = await fetch(`${baseUrl()}/api/assistant/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: event.id, approved: [] }),
        });
        expect(response.ok).toBe(true);
      },
    });
    const events = eventsOf(polls);
    expect(proposals).toBeGreaterThan(0);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool_result", name: "save_customer", ok: false, summary: "The user rejected this change." }),
    );
    expect(events).not.toContainEqual(expect.objectContaining({ type: "tool_result", name: "save_customer", ok: true }));
  });

  it("stops a run on request", async (context) => {
    if (!available) return context.skip();
    const runId = await startRun(COUNT, CLAUDE_CHEAPEST);
    const polls = await pollRun(runId, {
      onEvent: async (event) => {
        if (event.type !== "model") return;
        const response = await fetch(`${baseUrl()}/api/assistant/runs/${runId}`, { method: "DELETE" });
        expect(response.ok).toBe(true);
      },
    });
    const events = eventsOf(polls);
    expect(events.at(-1)).toEqual({ type: "stopped" });
    expect(events).not.toContainEqual(expect.objectContaining({ type: "reply" }));
  });

  it("forgets nothing it does not know: an unknown run is a 404", async () => {
    const response = await fetch(`${baseUrl()}/api/assistant/runs/does-not-exist`);
    expect(response.status).toBe(404);
  });
});

describe("assistant runs over HTTP (opencode, free model)", () => {
  let model: Selection | null = null;
  beforeAll(async () => {
    model = await cheapestOpencodeModel();
  });

  it("hands out the answer piece by piece", async (context) => {
    if (!model) return context.skip();
    const runId = await startRun(COUNT, model);
    const polls = await pollRun(runId);
    const events = eventsOf(polls);
    const failure = events.find((event) => event.type === "error");
    // A free model can be rate limited or offline; that is not a desk failure.
    if (failure) return context.skip(`${model.providerID}/${model.modelID}: ${String(failure.message)}`);
    expect(events.at(-1)).toMatchObject({ type: "reply" });
    expectIncremental(polls);
  });
});
