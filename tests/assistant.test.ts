import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { timeEntries } from "@/db/schema";
import type { ApprovalGate, ProposedChange } from "@/server/approvals";
import {
  AssistantModelNotFound,
  AssistantNotConfigured,
  assistantCatalog,
  assistantSettings,
  resolveAssistantSettings,
  runAssistant,
  streamAssistant,
  type AssistantEvent,
} from "@/server/assistant";

const repo = process.cwd();
let dir = "";

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "managr-assistant-"));
  fs.cpSync(path.join(repo, "src/db/migrations"), path.join(dir, "src/db/migrations"), { recursive: true });
  process.chdir(dir);
  getDb();
});

afterAll(() => {
  process.chdir(repo);
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  // The suite tests the environment fallback, not whichever opencode or Claude Code is installed.
  vi.stubEnv("MANAGR_OPENCODE", "0");
  vi.stubEnv("MANAGR_CLAUDE", "0");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function completion(message: unknown) {
  return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { "content-type": "application/json" } });
}

function eventStream(payload: string, slice = 17) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let index = 0; index < payload.length; index += slice) {
          controller.enqueue(encoder.encode(payload.slice(index, index + slice)));
        }
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

function chunk(delta: unknown): string {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

describe("assistant settings", () => {
  it("defaults to a local Ollama endpoint and detects a remote one", () => {
    vi.stubEnv("MANAGR_AI_MODEL", "qwen2.5:14b");
    expect(assistantSettings()).toMatchObject({ model: "qwen2.5:14b", local: true, hasKey: false });
    vi.stubEnv("MANAGR_AI_BASE_URL", "https://api.example.com/v1/");
    expect(assistantSettings()).toMatchObject({ baseUrl: "https://api.example.com/v1", local: false });
  });
});

describe("assistant model choice", () => {
  it("offers the environment model when opencode is turned off", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const catalog = await assistantCatalog();
    expect(catalog.providers).toEqual([
      expect.objectContaining({ id: "env", name: "MANAGR_AI_*", protocol: "openai" }),
    ]);
    expect(catalog.models).toEqual([
      expect.objectContaining({ providerID: "env", modelID: "test-model", name: "test-model", local: true, protocol: "openai" }),
    ]);
    expect(catalog.default).toEqual({ providerID: "env", modelID: "test-model" });
  });

  it("resolves the environment provider and refuses an opencode model while discovery is off", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    await expect(resolveAssistantSettings({ providerID: "env", modelID: "test-model" })).resolves.toMatchObject({
      model: "test-model",
      source: "env",
      local: true,
    });
    await expect(resolveAssistantSettings({ providerID: "qwen", modelID: "qwen-max" })).rejects.toBeInstanceOf(
      AssistantModelNotFound,
    );
  });
});

describe("assistant loop", () => {
  it("refuses to answer without a configured model", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "");
    await expect(runAssistant([{ role: "user", content: "Hallo" }])).rejects.toBeInstanceOf(AssistantNotConfigured);
  });

  it("answers through the Anthropic protocol when the provider speaks it", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const authHeaders: Record<string, string>[] = [];
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      authHeaders.push(init.headers as Record<string, string>);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            content: [
              { type: "text", text: "Die Bank steht im Briefing." },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const settings = {
      baseUrl: "https://token-plan.example/anthropic/v1",
      model: "deepseek-v4.1-flash",
      hasKey: true,
      local: false,
      displayName: "DeepSeek V4.1 Flash",
      source: "opencode" as const,
      providerID: "qwencloud",
      modelID: "deepseek-v4.1-flash",
      protocol: "anthropic" as const,
      maxOutput: 65_536,
      apiKey: "qwen-secret",
    };

    const events: AssistantEvent[] = [];
    for await (const event of streamAssistant([{ role: "user", content: "Wie hoch ist die Bank?" }], undefined, settings)) {
      events.push(event);
    }

    expect(events).toEqual([{ type: "reply", text: "Die Bank steht im Briefing." }]);
    expect(fetchMock.mock.calls[0][0]).toBe("https://token-plan.example/anthropic/v1/messages");
    expect(authHeaders[0]).toMatchObject({ "x-api-key": "qwen-secret", "anthropic-version": "2023-06-01" });
    expect(authHeaders[0].authorization).toBeUndefined();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.system).toContain("assistant inside managr");
    expect(body.max_tokens).toBe(65_536);
    expect(body.messages[0]).toEqual({ role: "user", content: [{ type: "text", text: "Wie hoch ist die Bank?" }] });
    expect(body.tools.some((tool: { name: string; input_schema?: unknown }) => tool.name === "read_desk" && tool.input_schema)).toBe(true);
  });

  it("replays an Anthropic tool use and its result as content blocks", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: [{ type: "tool_use", id: "toolu_1", name: "read_desk", input: {} }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ content: [{ type: "text", text: "Fertig." }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const settings = {
      baseUrl: "https://token-plan.example/anthropic/v1",
      model: "deepseek-v4.1-flash",
      hasKey: true,
      local: false,
      displayName: "DeepSeek V4.1 Flash",
      source: "opencode" as const,
      providerID: "qwencloud",
      modelID: "deepseek-v4.1-flash",
      protocol: "anthropic" as const,
      apiKey: "qwen-secret",
    };

    const events: AssistantEvent[] = [];
    for await (const event of streamAssistant([{ role: "user", content: "Wie hoch ist die Bank?" }], undefined, settings)) {
      events.push(event);
    }

    expect(events.some((event) => event.type === "tool_result" && event.name === "read_desk" && event.ok)).toBe(true);
    expect(events.at(-1)).toEqual({ type: "reply", text: "Fertig." });
    const second = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    const assistantTurn = second.messages.find((message: { role: string }) => message.role === "assistant");
    const toolTurn = second.messages.at(-1);
    expect(assistantTurn.content).toEqual([{ type: "tool_use", id: "toolu_1", name: "read_desk", input: {} }]);
    expect(toolTurn.role).toBe("user");
    expect(toolTurn.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "toolu_1" });
  });

  it("puts every Anthropic tool result of one turn into a single user message", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: [
              { type: "tool_use", id: "toolu_a", name: "read_desk", input: {} },
              { type: "tool_use", id: "toolu_b", name: "read_companies", input: {} },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ content: [{ type: "text", text: "Fertig." }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const settings = {
      baseUrl: "https://token-plan.example/anthropic/v1",
      model: "deepseek-v4.1-flash",
      hasKey: true,
      local: false,
      displayName: "DeepSeek V4.1 Flash",
      source: "opencode" as const,
      providerID: "qwencloud",
      modelID: "deepseek-v4.1-flash",
      protocol: "anthropic" as const,
      apiKey: "qwen-secret",
    };

    for await (const _event of streamAssistant([{ role: "user", content: "Lies Schreibtisch und Firmen." }], undefined, settings)) {
      // Drain the stream; the request body is the assertion.
    }

    const second = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    const last = second.messages.at(-1);
    expect(last.role).toBe("user");
    expect(last.content.map((block: { type: string }) => block.type)).toEqual(["tool_result", "tool_result"]);
    expect(last.content.map((block: { tool_use_id: string }) => block.tool_use_id)).toEqual(["toolu_a", "toolu_b"]);
  });

  it("answers through the OpenAI protocol by default", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const fetchMock = vi.fn().mockResolvedValueOnce(completion({ role: "assistant", content: "Alles klar." }));
    vi.stubGlobal("fetch", fetchMock);
    await runAssistant([{ role: "user", content: "Hallo" }]);
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:11434/v1/chat/completions");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.messages[0].role).toBe("system");
    expect(body.max_tokens).toBeUndefined();
  });

  it("skips an empty assistant turn and keeps only the recent turns", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const fetchMock = vi.fn().mockResolvedValueOnce(completion({ role: "assistant", content: "Alles klar." }));
    vi.stubGlobal("fetch", fetchMock);

    const turns = [
      ...Array.from({ length: 30 }, (_, index) => ({ role: "user" as const, content: `Frage ${index + 1}` })),
      { role: "assistant" as const, content: "   " },
    ];
    await runAssistant(turns);

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.messages[0].role).toBe("system");
    expect(body.messages.length).toBeLessThanOrEqual(25);
    expect(body.messages.some((message: { content: string }) => message.content.trim() === "")).toBe(false);
    expect(body.messages.at(-1).content).toBe("Frage 30");
  });

  it("runs a read tool and returns the answer with a trace", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        completion({
          role: "assistant",
          content: "",
          tool_calls: [{ id: "call-1", type: "function", function: { name: "read_desk", arguments: "{}" } }],
        }),
      )
      .mockResolvedValueOnce(completion({ role: "assistant", content: "Die Bank steht im Briefing." }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runAssistant([{ role: "user", content: "Wie hoch ist die Bank?" }]);

    expect(result.reply).toBe("Die Bank steht im Briefing.");
    expect(result.trace).toEqual([{ name: "read_desk", input: {}, ok: true, summary: "ok" }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(secondBody.messages.some((message: { role: string }) => message.role === "tool")).toBe(true);
    expect(secondBody.tools.some((tool: { function: { name: string } }) => tool.function.name === "create_invoice")).toBe(true);
  });

  it("tells the model when a tool refuses its input and keeps the error in the trace", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        completion({
          role: "assistant",
          content: "",
          tool_calls: [{ id: "call-2", type: "function", function: { name: "post_journal_entry", arguments: "{}" } }],
        }),
      )
      .mockResolvedValueOnce(completion({ role: "assistant", content: "Dafür fehlen die Buchungszeilen." }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runAssistant([{ role: "user", content: "Buch das mal." }]);

    expect(result.reply).toContain("Buchungszeilen");
    expect(result.trace[0].ok).toBe(false);
    expect(result.trace[0].summary).toMatch(/memo/);
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    const toolMessage = secondBody.messages.find((message: { role: string }) => message.role === "tool");
    expect(toolMessage.content).toContain("error");
  });

  it("surfaces a failing model endpoint", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 429 })));
    await expect(runAssistant([{ role: "user", content: "Hallo" }])).rejects.toThrow(/429/);
  });

  it("streams text deltas, a tool call, and the tool result in order", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const first = eventStream(
      [
        chunk({ content: "Ich schaue " }),
        chunk({ tool_calls: [{ index: 0, id: "call-9", function: { name: "read_desk", arguments: "{}" } }] }),
        "data: [DONE]\n\n",
      ].join(""),
    );
    const second = eventStream([chunk({ content: "Die Bank " }), chunk({ content: "steht im Briefing." }), "data: [DONE]\n\n"].join(""));
    const fetchMock = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    vi.stubGlobal("fetch", fetchMock);

    const events: AssistantEvent[] = [];
    for await (const event of streamAssistant([{ role: "user", content: "Wie hoch ist die Bank?" }])) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual(["delta", "reset", "tool", "tool_result", "delta", "delta", "reply"]);
    expect(events[0]).toEqual({ type: "delta", text: "Ich schaue " });
    expect(events[2]).toEqual({ type: "tool", name: "read_desk", input: {} });
    expect(events[3]).toMatchObject({ type: "tool_result", name: "read_desk", ok: true });
    expect(events[6]).toEqual({ type: "reply", text: "Die Bank steht im Briefing." });

    const firstRequest = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(firstRequest.stream).toBe(true);
    expect(firstRequest.tool_choice).toBe("auto");
  });

  it("streams a write result with the data the panel renders", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const { customers } = await import("@/db/schema");
    const customer = getDb().select().from(customers).get();
    expect(customer).toBeTruthy();
    const args = JSON.stringify({
      customerId: customer!.id,
      issueDate: "2026-11-10",
      lines: [{ description: "Streamed workshop", quantity: "1", unitNet: "100,00", vatBps: 1900 }],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        completion({ role: "assistant", content: "", tool_calls: [{ id: "call-w1", type: "function", function: { name: "create_invoice", arguments: args } }] }),
      )
      .mockResolvedValueOnce(completion({ role: "assistant", content: "Die Rechnung ist als Entwurf angelegt." }));
    vi.stubGlobal("fetch", fetchMock);

    const events: AssistantEvent[] = [];
    for await (const event of streamAssistant([{ role: "user", content: "Erstelle eine Rechnung über 100 Euro." }])) {
      events.push(event);
    }
    const result = events.find((event) => event.type === "tool_result");
    expect(result).toMatchObject({ type: "tool_result", name: "create_invoice", ok: true });
    const data = result && result.type === "tool_result" ? (result.data as { invoiceId: number; grossCents: number }) : null;
    expect(data?.invoiceId).toBeGreaterThan(0);
    expect(data?.grossCents).toBe(11_900);
    expect(events.some((event) => event.type === "reply" && event.text.includes("Entwurf"))).toBe(true);
  });

  it("emits the roadmap before the first read and does not show the planning call as a step", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        completion({
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "plan-1",
              type: "function",
              function: {
                name: "update_plan",
                arguments: JSON.stringify({ steps: [{ id: "1", title: "Zeiten lesen" }] }),
              },
            },
            { id: "read-1", type: "function", function: { name: "read_desk", arguments: "{}" } },
          ],
        }),
      )
      .mockResolvedValueOnce(completion({ role: "assistant", content: "Fertig." }));
    vi.stubGlobal("fetch", fetchMock);

    const events: AssistantEvent[] = [];
    for await (const event of streamAssistant([{ role: "user", content: "Was ist offen?" }])) events.push(event);

    expect(events[0]).toEqual({ type: "plan", steps: [{ id: "1", title: "Zeiten lesen", status: "pending" }] });
    expect(events.some((event) => event.type === "tool" && event.name === "update_plan")).toBe(false);
    expect(events.some((event) => event.type === "tool" && event.name === "read_desk")).toBe(true);
    expect(events.at(-1)?.type).toBe("reply");
  });

  it("waits for approval before a write and runs it when approved", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const { projects } = await import("@/db/schema");
    const project = getDb().select().from(projects).get();
    expect(project).toBeTruthy();
    const args = JSON.stringify({
      entryDate: "2026-10-23",
      startedAt: "09:30",
      endedAt: "10:00",
      memo: "approved-approval-test",
      projectId: project!.id,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        completion({ role: "assistant", content: "", tool_calls: [{ id: "call-a", type: "function", function: { name: "add_time", arguments: args } }] }),
      )
      .mockResolvedValueOnce(completion({ role: "assistant", content: "Die Zeit ist gebucht." }));
    vi.stubGlobal("fetch", fetchMock);

    const opened: ProposedChange[][] = [];
    const gate: ApprovalGate = {
      open: (changes) => {
        opened.push(changes);
        return { id: "proposal-1", decision: Promise.resolve(new Set(changes.map((change) => change.callId))) };
      },
    };
    const events: AssistantEvent[] = [];
    for await (const event of streamAssistant([{ role: "user", content: "Trage 09:30 bis 10:00 ein." }], undefined, undefined, gate)) {
      events.push(event);
    }

    expect(opened).toHaveLength(1);
    expect(opened[0][0]).toMatchObject({ callId: "call-a", name: "add_time", action: "add" });
    expect(opened[0][0].labels?.projectId).toBe(project!.name);
    expect(events.map((event) => event.type)).toEqual(["proposal", "tool", "tool_result", "delta", "reply"]);
    expect(events.find((event) => event.type === "tool_result")).toMatchObject({ name: "add_time", ok: true });
    const row = getDb().select().from(timeEntries).all().find((entry) => entry.memo === "approved-approval-test");
    expect(row).toBeTruthy();
    expect(row?.startedAt).toBe("09:30");
  });

  it("does not run a rejected write and tells the model what was rejected", async () => {
    vi.stubEnv("MANAGR_AI_MODEL", "test-model");
    const args = JSON.stringify({
      entryDate: "2026-10-23",
      startedAt: "10:00",
      endedAt: "10:30",
      memo: "rejected-approval-test",
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        completion({ role: "assistant", content: "", tool_calls: [{ id: "call-b", type: "function", function: { name: "add_time", arguments: args } }] }),
      )
      .mockResolvedValueOnce(completion({ role: "assistant", content: "Die Änderung wurde nicht ausgeführt." }));
    vi.stubGlobal("fetch", fetchMock);

    const gate: ApprovalGate = {
      open: () => ({ id: "proposal-2", decision: Promise.resolve(new Set()) }),
    };
    const events: AssistantEvent[] = [];
    for await (const event of streamAssistant([{ role: "user", content: "Trage 10:00 bis 10:30 ein." }], undefined, undefined, gate)) {
      events.push(event);
    }

    expect(events.find((event) => event.type === "tool_result")).toMatchObject({
      name: "add_time",
      ok: false,
      summary: "The user rejected this change.",
    });
    const row = getDb().select().from(timeEntries).all().find((entry) => entry.memo === "rejected-approval-test");
    expect(row).toBeUndefined();
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    const toolMessage = secondBody.messages.find((message: { role: string }) => message.role === "tool");
    expect(toolMessage.content).toContain("rejected");
  });
});