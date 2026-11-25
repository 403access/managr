import "server-only";
import { execFile, spawn } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import type { PlanStep } from "@/domain/assistant-plan";
import { changeAction, type ApprovalGate, type ProposedChange } from "./approvals";
import { changeLabels } from "./change-labels";
import type { AssistantModel, AssistantProvider, AssistantSelection } from "./opencode";
import { findTool, needsApproval } from "./tools";

const run = promisify(execFile);

/**
 * The Claude Code CLI as a provider. managr runs `claude -p` with the user's own
 * Claude login, gives it no built-in tools and only the desk's MCP endpoint, and
 * answers every tool permission request itself. A write therefore waits for the
 * panel's confirmation exactly as it does on the HTTP providers.
 */
export const CLAUDE_CLI_PROVIDER = "claude-cli";

/** The MCP server name the CLI sees; its tools arrive as `mcp__managr__<tool>`. */
const MCP_SERVER = "managr";
const TOOL_PREFIX = `mcp__${MCP_SERVER}__`;
const MAX_UI_CHARS = 4_000;
/** A run may wait for an approval, so the cap is long. The panel can stop it sooner. */
const RUN_TIMEOUT_MS = 20 * 60_000;
const REJECTED = "The user rejected this change.";

const DEFAULT_MODELS: { id: string; name: string }[] = [
  { id: "opus", name: "Claude Opus" },
  { id: "sonnet", name: "Claude Sonnet" },
  { id: "haiku", name: "Claude Haiku" },
];

export function claudeCliEnabled(): boolean {
  const flag = process.env.MANAGR_CLAUDE?.trim().toLowerCase();
  return flag !== "0" && flag !== "off" && flag !== "false";
}

export function claudeCliBinary(): string {
  return process.env.MANAGR_CLAUDE_BIN?.trim() || "claude";
}

/** `MANAGR_CLAUDE_MODELS=opus,sonnet` narrows the list; any `--model` value works. */
export function claudeCliModels(): { id: string; name: string }[] {
  const configured = (process.env.MANAGR_CLAUDE_MODELS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (configured.length === 0) return DEFAULT_MODELS;
  return [...new Set(configured)].map((id) => DEFAULT_MODELS.find((model) => model.id === id) ?? { id, name: id });
}

export type ClaudeCliCatalog = {
  available: boolean;
  version?: string;
  error?: string;
  providers: AssistantProvider[];
  models: AssistantModel[];
  default: AssistantSelection | null;
};

export function buildClaudeCliCatalog(version: string | undefined): ClaudeCliCatalog {
  const models: AssistantModel[] = claudeCliModels().map((model) => ({
    id: `${CLAUDE_CLI_PROVIDER}/${model.id}`,
    providerID: CLAUDE_CLI_PROVIDER,
    modelID: model.id,
    name: model.name,
    providerName: "Claude Code",
    protocol: "claude-cli",
    local: false,
  }));
  return {
    available: true,
    version,
    providers: [{ id: CLAUDE_CLI_PROVIDER, name: "Claude Code", protocol: "claude-cli", local: false, modelCount: models.length }],
    models,
    default: models[0] ? { providerID: CLAUDE_CLI_PROVIDER, modelID: models[0].modelID } : null,
  };
}

type Snapshot = ClaudeCliCatalog & { at: number };

let snapshot: Snapshot | null = null;
let inflight: Promise<Snapshot> | null = null;
const SUCCESS_TTL = 5 * 60_000;
const FAILURE_TTL = 30_000;

function unavailable(error: string): Snapshot {
  return { at: Date.now(), available: false, error, providers: [], models: [], default: null };
}

async function readClaudeCli(): Promise<Snapshot> {
  if (!claudeCliEnabled()) return unavailable("Claude Code is turned off. Remove MANAGR_CLAUDE=0 to use it.");
  try {
    const { stdout } = await run(claudeCliBinary(), ["--version"], { timeout: 10_000, windowsHide: true });
    return { at: Date.now(), ...buildClaudeCliCatalog(stdout.trim() || undefined) };
  } catch (error) {
    return unavailable(error instanceof Error ? error.message.split("\n")[0].slice(0, 200) : "claude could not be started.");
  }
}

/** Whether the `claude` binary answers. Cached, so the picker does not start a process per request. */
export async function claudeCliSnapshot(): Promise<ClaudeCliCatalog> {
  const age = snapshot ? Date.now() - snapshot.at : Number.POSITIVE_INFINITY;
  if (snapshot && age < (snapshot.available ? SUCCESS_TTL : FAILURE_TTL)) return snapshot;
  if (inflight) return inflight;
  inflight = readClaudeCli()
    .then((next) => {
      snapshot = next;
      return next;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** The desk's own MCP endpoint, which the CLI calls for every tool. */
export function defaultMcpUrl(): string {
  const explicit = process.env.MANAGR_MCP_URL?.trim();
  if (explicit) return explicit;
  return `http://127.0.0.1:${process.env.PORT?.trim() || "3000"}/api/mcp`;
}

export function claudeCliArgs(options: { model: string; system: string; mcpUrl: string }): string[] {
  const mcpConfig = JSON.stringify({ mcpServers: { [MCP_SERVER]: { type: "http", url: options.mcpUrl } } });
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--model",
    options.model,
    // No shell, file, or web tool of the CLI: the desk tools are the only tools.
    "--tools",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfig,
    // Every tool call becomes a control request on stdin/stdout that managr answers.
    "--permission-prompt-tool",
    "stdio",
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--system-prompt",
    options.system,
  ];
}

export type ClaudeCliTurn = { role: "user" | "assistant"; content: string };

/**
 * The CLI takes one user message per run, so earlier turns travel as a quoted
 * transcript ahead of the current message.
 */
export function claudeCliPrompt(turns: ClaudeCliTurn[]): string {
  const last = turns.at(-1);
  if (!last || last.role !== "user") throw new Error("The conversation has no new message.");
  const earlier = turns.slice(0, -1).filter((turn) => turn.content.trim().length > 0);
  if (earlier.length === 0) return last.content;
  const transcript = earlier
    .map((turn) => `<${turn.role}>\n${turn.content.trim()}\n</${turn.role}>`)
    .join("\n");
  return [
    "Earlier messages in this conversation, for context:",
    "<conversation>",
    transcript,
    "</conversation>",
    "",
    "The user's new message:",
    last.content,
  ].join("\n");
}

export type ClaudeCliEvent =
  | { type: "delta"; text: string }
  | { type: "reset" }
  | { type: "tool"; name: string; input: unknown }
  | { type: "tool_result"; name: string; input: unknown; ok: boolean; summary: string; data?: unknown }
  | { type: "proposal"; id: string; changes: ProposedChange[] }
  | { type: "plan"; steps: PlanStep[] }
  | { type: "reply"; text: string };

/** The parts of a child process the runner uses, so a test can pass a fake one. */
export type ClaudeCliProcess = {
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  kill: () => void;
  on(event: "exit", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

export type ClaudeCliRun = {
  model: string;
  system: string;
  turns: ClaudeCliTurn[];
  mcpUrl?: string;
  signal?: AbortSignal;
  gate?: ApprovalGate;
  spawnProcess?: (binary: string, args: string[]) => ClaudeCliProcess;
};

type Message = Record<string, unknown> & { type?: string };

function localToolName(name: string): string | null {
  return name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : null;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (block && typeof block === "object" && typeof (block as { text?: unknown }).text === "string" ? (block as { text: string }).text : ""))
    .join("");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function uiData(text: string): unknown {
  const data = parseJson(text);
  if (data === undefined) return undefined;
  return text.length <= MAX_UI_CHARS ? data : { truncated: true };
}

/** A small queue that turns stdout lines and the exit into one ordered stream. */
function lineQueue() {
  const items: (Message | { type: "__exit"; code: number | null; error?: Error })[] = [];
  let wake: (() => void) | null = null;
  const push = (item: (typeof items)[number]) => {
    items.push(item);
    wake?.();
    wake = null;
  };
  const next = async () => {
    while (items.length === 0) await new Promise<void>((resolve) => (wake = resolve));
    return items.shift()!;
  };
  return { push, next };
}

function defaultSpawn(binary: string, args: string[]): ClaudeCliProcess {
  // A neutral working directory keeps the project's CLAUDE.md and settings out of the run.
  return spawn(binary, args, { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
}

/**
 * Runs one turn through the CLI and yields the same events as the HTTP tool loop:
 * text deltas, tool starts and results, plans, proposals, and the final reply.
 */
export async function* streamClaudeCli(options: ClaudeCliRun): AsyncGenerator<ClaudeCliEvent> {
  const args = claudeCliArgs({ model: options.model, system: options.system, mcpUrl: options.mcpUrl ?? defaultMcpUrl() });
  const child = (options.spawnProcess ?? defaultSpawn)(claudeCliBinary(), args);
  const queue = lineQueue();
  let stderr = "";
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;
      const message = parseJson(line);
      if (message && typeof message === "object") queue.push(message as Message);
    }
  });
  child.stderr.on("data", (chunk: Buffer | string) => {
    stderr = (stderr + chunk.toString()).slice(-2_000);
  });
  child.on("exit", (code) => queue.push({ type: "__exit", code }));
  child.on("error", (error) => queue.push({ type: "__exit", code: null, error }));

  const stop = () => child.kill();
  const timer = setTimeout(stop, RUN_TIMEOUT_MS);
  options.signal?.addEventListener("abort", stop, { once: true });

  const write = (message: unknown) => {
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      // The process already ended; its exit is reported through the queue.
    }
  };
  const answer = (requestId: unknown, response: Record<string, unknown>) =>
    write({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });

  write({ type: "user", message: { role: "user", content: claudeCliPrompt(options.turns) } });

  // tool_use id → the desk tool it called, for the result that follows.
  const calls = new Map<string, { name: string; input: unknown }>();
  const settled = new Set<string>();
  let streamed = false;
  let lastText = "";

  try {
    for (;;) {
      const message = await queue.next();
      if (message.type === "__exit") {
        const exit = message as { code: number | null; error?: Error };
        if (options.signal?.aborted) return;
        const detail = exit.error?.message ?? stderr.trim().split("\n").at(-1) ?? "";
        throw new Error(`Claude Code stopped before it answered${exit.code !== null ? ` (exit ${exit.code})` : ""}. ${detail}`.trim());
      }

      if (message.type === "stream_event") {
        const event = message.event as { type?: string; content_block?: { type?: string }; delta?: { type?: string; text?: string } } | undefined;
        if (event?.type === "content_block_start" && event.content_block?.type === "tool_use" && streamed) {
          // Text before a tool call is a preamble, not the answer.
          streamed = false;
          yield { type: "reset" };
        } else if (event?.type === "content_block_delta" && event.delta?.type === "text_delta" && event.delta.text) {
          streamed = true;
          yield { type: "delta", text: event.delta.text };
        }
        continue;
      }

      if (message.type === "assistant") {
        const content = (message.message as { content?: { type?: string; id?: string; name?: string; input?: unknown; text?: string }[] })?.content ?? [];
        for (const block of content) {
          if (block.type === "tool_use" && block.id && block.name) {
            const name = localToolName(block.name);
            if (name) calls.set(block.id, { name, input: block.input ?? {} });
          }
          if (block.type === "text" && block.text) lastText = block.text;
        }
        continue;
      }

      if (message.type === "control_request") {
        const request = message.request as { subtype?: string; tool_name?: string; input?: unknown; tool_use_id?: string } | undefined;
        if (request?.subtype !== "can_use_tool") {
          write({
            type: "control_response",
            response: { subtype: "error", request_id: message.request_id, error: "managr does not handle this request." },
          });
          continue;
        }
        const name = localToolName(request.tool_name ?? "");
        const input = request.input ?? {};
        const callId = request.tool_use_id ?? String(message.request_id);
        const found = name ? findTool(name) : undefined;
        if (!name || !found) {
          answer(message.request_id, { behavior: "deny", message: "Only the desk tools are available." });
          continue;
        }
        calls.set(callId, { name, input });
        // Invalid input cannot change anything, so it goes straight to the tool
        // and returns its validation error instead of asking first.
        const isWrite = needsApproval(name) && found.schema.safeParse(input).success;
        if (!isWrite || !options.gate) {
          if (name !== "update_plan") yield { type: "tool", name, input };
          answer(message.request_id, { behavior: "allow", updatedInput: input });
          continue;
        }
        const change: ProposedChange = {
          callId,
          name,
          action: changeAction(name, input),
          input,
          labels: changeLabels(name, input),
        };
        const approval = options.gate.open([change]);
        yield { type: "proposal", id: approval.id, changes: [change] };
        const approved = await approval.decision;
        yield { type: "tool", name, input };
        if (approved.has(callId)) {
          answer(message.request_id, { behavior: "allow", updatedInput: input });
        } else {
          settled.add(callId);
          yield { type: "tool_result", name, input, ok: false, summary: REJECTED };
          answer(message.request_id, { behavior: "deny", message: `${REJECTED} Do not retry it.` });
        }
        continue;
      }

      if (message.type === "user") {
        const content = (message.message as { content?: unknown })?.content;
        if (!Array.isArray(content)) continue;
        for (const block of content as { type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }[]) {
          if (block.type !== "tool_result" || !block.tool_use_id) continue;
          const call = calls.get(block.tool_use_id);
          if (!call || settled.has(block.tool_use_id)) continue;
          settled.add(block.tool_use_id);
          const text = resultText(block.content);
          const ok = block.is_error !== true;
          if (call.name === "update_plan") {
            const steps = ok ? (parseJson(text) as { steps?: PlanStep[] } | undefined)?.steps : undefined;
            if (Array.isArray(steps)) yield { type: "plan", steps };
            continue;
          }
          yield {
            type: "tool_result",
            name: call.name,
            input: call.input,
            ok,
            summary: ok ? "ok" : text.slice(0, 400) || "The tool failed.",
            ...(ok ? { data: uiData(text) } : {}),
          };
        }
        continue;
      }

      if (message.type === "result") {
        if (message.is_error === true || (typeof message.subtype === "string" && message.subtype !== "success")) {
          const detail = typeof message.result === "string" && message.result ? message.result : String(message.subtype ?? "error");
          throw new Error(`Claude Code failed: ${detail}`.slice(0, 600));
        }
        const reply = (typeof message.result === "string" && message.result.trim()) || lastText.trim();
        if (!reply) throw new Error("The model returned no message.");
        yield { type: "reply", text: reply };
        return;
      }
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
    try {
      child.stdin.end();
    } catch {
      // Already closed.
    }
    child.kill();
  }
}
