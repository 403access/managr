import { inject } from "vitest";

export type Selection = { providerID: string; modelID: string };
export type RunEvent = { type: string; [key: string]: unknown };
export type Poll = { at: number; events: RunEvent[]; done: boolean };

export const baseUrl = () => inject("baseUrl");

/** The cheapest Claude Code model. Override with MANAGR_E2E_CLAUDE_MODEL. */
export const CLAUDE_CHEAPEST: Selection = {
  providerID: "claude-cli",
  modelID: process.env.MANAGR_E2E_CLAUDE_MODEL?.trim() || "haiku",
};

type Catalog = { models: { providerID: string; modelID: string }[] };

export async function catalog(): Promise<Catalog> {
  const response = await fetch(`${baseUrl()}/api/assistant/models`);
  return (await response.json()) as Catalog;
}

export async function hasModel(selection: Selection): Promise<boolean> {
  const { models } = await catalog();
  return models.some((model) => model.providerID === selection.providerID && model.modelID === selection.modelID);
}

/**
 * The cheapest opencode model: MANAGR_E2E_OPENCODE_MODEL (`provider/model`), or
 * else the first free one the catalog offers. Never a paid model.
 */
export async function cheapestOpencodeModel(): Promise<Selection | null> {
  const { models } = await catalog();
  const wanted = process.env.MANAGR_E2E_OPENCODE_MODEL?.trim();
  if (wanted) {
    const [providerID, ...rest] = wanted.split("/");
    const modelID = rest.join("/");
    return models.some((model) => model.providerID === providerID && model.modelID === modelID) ? { providerID, modelID } : null;
  }
  const free = models.find((model) => model.providerID.startsWith("opencode") && /(^|-)free$/.test(model.modelID));
  return free ? { providerID: free.providerID, modelID: free.modelID } : null;
}

export async function startRun(content: string, selection: Selection): Promise<string> {
  const response = await fetch(`${baseUrl()}/api/assistant`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content }], selection }),
  });
  const data = (await response.json()) as { runId?: string; error?: string };
  if (!response.ok || !data.runId) throw new Error(`The run did not start: ${response.status} ${data.error ?? ""}`);
  return data.runId;
}

/**
 * Poll a run the way the panel does. `onEvent` may act on an event (approve,
 * stop) before the next poll. Returns every poll with the time it answered.
 */
export async function pollRun(
  runId: string,
  options: { after?: number; until?: (events: RunEvent[]) => boolean; onEvent?: (event: RunEvent) => Promise<void> | void } = {},
): Promise<Poll[]> {
  const polls: Poll[] = [];
  const all: RunEvent[] = [];
  const started = Date.now();
  let after = options.after ?? 0;
  for (;;) {
    const response = await fetch(`${baseUrl()}/api/assistant/runs/${encodeURIComponent(runId)}?after=${after}`);
    if (!response.ok) throw new Error(`Poll failed: ${response.status} ${await response.text()}`);
    const page = (await response.json()) as { events: RunEvent[]; next: number; done: boolean };
    polls.push({ at: Date.now() - started, events: page.events, done: page.done });
    all.push(...page.events);
    for (const event of page.events) await options.onEvent?.(event);
    after = page.next;
    if (page.done || options.until?.(all)) return polls;
  }
}

export const eventsOf = (polls: Poll[]) => polls.flatMap((poll) => poll.events);
