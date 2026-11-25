import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApprovalGate, ProposedChange } from "@/server/approvals";
import {
  buildClaudeCliCatalog,
  claudeCliArgs,
  claudeCliModels,
  claudeCliPrompt,
  streamClaudeCli,
  type ClaudeCliEvent,
  type ClaudeCliProcess,
} from "@/server/claude-cli";

afterEach(() => {
  vi.unstubAllEnvs();
});

type Line = Record<string, unknown>;

/**
 * A stand-in for `claude -p --input-format stream-json`: it reads the user
 * message, then plays a script. A function step waits for managr's next
 * control response and decides what to print from it.
 */
function fakeClaude(script: (Line | ((response: Line) => Line[]))[]) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const events = new EventEmitter();
  const received: Line[] = [];
  let step = 0;
  let killed = false;

  const play = () => {
    while (step < script.length && typeof script[step] !== "function") {
      stdout.write(`${JSON.stringify(script[step])}\n`);
      step += 1;
    }
  };

  let buffer = "";
  stdin.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const message = JSON.parse(buffer.slice(0, newline)) as Line;
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      received.push(message);
      if (message.type === "user") play();
      if (message.type === "control_response") {
        const next = script[step];
        if (typeof next === "function") {
          step += 1;
          for (const line of next(message)) stdout.write(`${JSON.stringify(line)}\n`);
          play();
        }
      }
    }
  });

  const process: ClaudeCliProcess = {
    stdin,
    stdout,
    stderr,
    kill: () => {
      if (killed) return;
      killed = true;
      setImmediate(() => events.emit("exit", null));
    },
    on: (event: string, listener: (...args: any[]) => void) => events.on(event, listener),
  } as unknown as ClaudeCliProcess;
  return { process, received };
}

function decision(response: Line): { behavior?: string; message?: string } {
  return ((response.response as Line).response ?? {}) as { behavior?: string; message?: string };
}

function textDelta(text: string): Line {
  return { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } };
}

function toolUse(id: string, name: string, input: unknown): Line[] {
  return [
    { type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id, name, input: {} } } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } },
    { type: "control_request", request_id: `req-${id}`, request: { subtype: "can_use_tool", tool_name: name, input, tool_use_id: id } },
  ];
}

function toolResult(id: string, text: string, isError = false): Line {
  return {
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }], is_error: isError }] },
  };
}

async function collect(generator: AsyncGenerator<ClaudeCliEvent>): Promise<ClaudeCliEvent[]> {
  const events: ClaudeCliEvent[] = [];
  for await (const event of generator) events.push(event);
  return events;
}

function gateWith(approve: boolean, opened: ProposedChange[][]): ApprovalGate {
  return {
    open: (changes) => {
      opened.push(changes);
      return { id: "proposal-1", decision: Promise.resolve(new Set(approve ? changes.map((change) => change.callId) : [])) };
    },
  };
}

describe("claude cli provider", () => {
  it("offers the model aliases, or the ones MANAGR_CLAUDE_MODELS names", () => {
    expect(claudeCliModels().map((model) => model.id)).toEqual(["opus", "sonnet", "haiku"]);
    vi.stubEnv("MANAGR_CLAUDE_MODELS", "sonnet, claude-opus-5-5,sonnet");
    expect(claudeCliModels()).toEqual([
      { id: "sonnet", name: "Claude Sonnet" },
      { id: "claude-opus-5-5", name: "claude-opus-5-5" },
    ]);
    const catalog = buildClaudeCliCatalog("2.1.0 (Claude Code)");
    expect(catalog.providers).toEqual([
      { id: "claude-cli", name: "Claude Code", protocol: "claude-cli", local: false, modelCount: 2 },
    ]);
    expect(catalog.default).toEqual({ providerID: "claude-cli", modelID: "sonnet" });
  });

  it("gives the CLI only the desk's MCP server and keeps permission prompts with managr", () => {
    const args = claudeCliArgs({ model: "sonnet", system: "Rules", mcpUrl: "http://127.0.0.1:3000/api/mcp" });
    expect(args).toEqual(expect.arrayContaining(["-p", "--strict-mcp-config", "--no-session-persistence"]));
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--permission-prompt-tool") + 1]).toBe("stdio");
    expect(args[args.indexOf("--system-prompt") + 1]).toBe("Rules");
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1])).toEqual({
      mcpServers: { managr: { type: "http", url: "http://127.0.0.1:3000/api/mcp" } },
    });
  });

  it("sends earlier turns as a transcript ahead of the new message", () => {
    expect(claudeCliPrompt([{ role: "user", content: "Hallo" }])).toBe("Hallo");
    const prompt = claudeCliPrompt([
      { role: "user", content: "Welche Rechnungen sind offen?" },
      { role: "assistant", content: "Zwei." },
      { role: "user", content: "Und welche ist älter?" },
    ]);
    expect(prompt).toContain("<user>\nWelche Rechnungen sind offen?\n</user>");
    expect(prompt).toContain("<assistant>\nZwei.\n</assistant>");
    expect(prompt.trim().endsWith("Und welche ist älter?")).toBe(true);
    expect(() => claudeCliPrompt([{ role: "assistant", content: "Hi" }])).toThrow();
  });

  it("runs reads at once, shows the plan, and streams the answer", async () => {
    const plan = { steps: [{ id: "a", title: "Firma lesen", status: "doing" }] };
    const { process, received } = fakeClaude([
      textDelta("Ich schaue nach."),
      ...toolUse("t1", "mcp__managr__update_plan", plan),
      () => [toolResult("t1", JSON.stringify(plan))],
      ...toolUse("t2", "mcp__managr__read_org", {}),
      () => [toolResult("t2", JSON.stringify({ people: 1 }))],
      textDelta("Eine Person."),
      { type: "result", subtype: "success", is_error: false, result: "Eine Person." },
    ]);
    const opened: ProposedChange[][] = [];
    const events = await collect(
      streamClaudeCli({
        model: "sonnet",
        system: "Rules",
        turns: [{ role: "user", content: "Wer arbeitet hier?" }],
        gate: gateWith(true, opened),
        spawnProcess: () => process,
      }),
    );

    expect(opened).toEqual([]);
    expect(events).toEqual([
      { type: "delta", text: "Ich schaue nach." },
      { type: "reset" },
      { type: "plan", steps: plan.steps },
      { type: "tool", name: "read_org", input: {} },
      { type: "tool_result", name: "read_org", input: {}, ok: true, summary: "ok", data: { people: 1 } },
      { type: "delta", text: "Eine Person." },
      { type: "reply", text: "Eine Person." },
    ]);
    const answers = received.filter((message) => message.type === "control_response").map(decision);
    expect(answers.map((answer) => answer.behavior)).toEqual(["allow", "allow"]);
  });

  it("asks the panel before a write and tells the CLI when it was rejected", async () => {
    const input = { name: "Probe GmbH" };
    const { process, received } = fakeClaude([
      ...toolUse("w1", "mcp__managr__save_customer", input),
      (response) => [toolResult("w1", decision(response).message ?? "", true)],
      { type: "result", subtype: "success", is_error: false, result: "Nicht angelegt." },
    ]);
    const opened: ProposedChange[][] = [];
    const events = await collect(
      streamClaudeCli({
        model: "sonnet",
        system: "Rules",
        turns: [{ role: "user", content: "Lege Probe GmbH an." }],
        gate: gateWith(false, opened),
        spawnProcess: () => process,
      }),
    );

    expect(opened).toEqual([[expect.objectContaining({ callId: "w1", name: "save_customer", input })]]);
    expect(events).toEqual([
      { type: "proposal", id: "proposal-1", changes: opened[0] },
      { type: "tool", name: "save_customer", input },
      { type: "tool_result", name: "save_customer", input, ok: false, summary: "The user rejected this change." },
      { type: "reply", text: "Nicht angelegt." },
    ]);
    const answer = decision(received.find((message) => message.type === "control_response")!);
    expect(answer.behavior).toBe("deny");
  });

  it("refuses a tool that is not a desk tool", async () => {
    const { process, received } = fakeClaude([
      { type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "b1" } },
      () => [{ type: "result", subtype: "success", is_error: false, result: "Kein Zugriff." }],
    ]);
    const events = await collect(
      streamClaudeCli({ model: "sonnet", system: "", turns: [{ role: "user", content: "ls" }], spawnProcess: () => process }),
    );
    expect(events).toEqual([{ type: "reply", text: "Kein Zugriff." }]);
    expect(decision(received.find((message) => message.type === "control_response")!).behavior).toBe("deny");
  });

  it("reports a failed run instead of an empty answer", async () => {
    const { process } = fakeClaude([{ type: "result", subtype: "error_during_execution", is_error: true, result: "Not logged in" }]);
    await expect(
      collect(streamClaudeCli({ model: "sonnet", system: "", turns: [{ role: "user", content: "Hallo" }], spawnProcess: () => process })),
    ).rejects.toThrow(/Not logged in/);
  });
});
