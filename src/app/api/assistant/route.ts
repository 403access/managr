import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AssistantModelNotFound,
  AssistantNotConfigured,
  assistantSettings,
  resolveAssistantSettings,
  streamAssistant,
  type ResolvedAssistantSettings,
} from "@/server/assistant";
import { webEnabled } from "@/server/web";
import { createApprovalGate } from "@/server/approvals";
import { startRun } from "@/server/assistant-runs";

/**
 * The Claude Code CLI reaches the desk tools through this server's own MCP
 * endpoint, on the loopback address and the port this request came in on.
 */
function mcpUrlFor(request: Request): string {
  const explicit = process.env.MANAGR_MCP_URL?.trim();
  if (explicit) return explicit;
  const url = new URL(request.url);
  const port = url.port || process.env.PORT?.trim() || "3000";
  return `http://127.0.0.1:${port}/api/mcp`;
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const messageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.string().trim().min(1).max(8000) }),
  // An assistant turn can be empty when a run stopped after a tool call, and a
  // long answer can exceed the user limit. Both are history, not new input.
  z.object({ role: z.literal("assistant"), content: z.string().max(32_000) }),
]);

const bodySchema = z.object({
  messages: z.array(messageSchema).min(1).max(200),
  selection: z
    .object({
      providerID: z.string().trim().min(1).max(200),
      modelID: z.string().trim().min(1).max(300),
    })
    .optional(),
});

/** The widget asks for the model settings without sending a message. The API key is never returned. */
export function GET() {
  const settings = assistantSettings();
  return NextResponse.json({
    configured: Boolean(settings.model),
    model: settings.model,
    baseUrl: settings.baseUrl,
    local: settings.local,
    web: webEnabled(),
  });
}

export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    // A rejected body must be diagnosable from the server log; the panel only
    // shows the translated one-liner.
    console.warn(
      "assistant request rejected:",
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; "),
    );
    return NextResponse.json({ error: "The message could not be read." }, { status: 400 });
  }
  let settings: ResolvedAssistantSettings;
  try {
    settings = await resolveAssistantSettings(parsed.data.selection);
    if (settings.protocol === "claude-cli") settings = { ...settings, mcpUrl: mcpUrlFor(request) };
  } catch (error) {
    if (error instanceof AssistantNotConfigured) {
      const env = assistantSettings();
      return NextResponse.json(
        { error: error.message, notConfigured: true, baseUrl: env.baseUrl, model: env.model },
        { status: 503 },
      );
    }
    if (error instanceof AssistantModelNotFound) {
      return NextResponse.json({ error: error.message, notConfigured: false }, { status: 400 });
    }
    console.error(error);
    return NextResponse.json({ error: "The assistant failed.", notConfigured: false }, { status: 503 });
  }

  const resolved = settings;
  const messages = parsed.data.messages;
  // The run belongs to the server, not to this request: a reload or a dropped
  // connection only stops following it. The panel stops it explicitly.
  const runId = startRun(async (emit, signal) => {
    emit({
      type: "model",
      model: resolved.displayName,
      baseUrl: resolved.baseUrl,
      local: resolved.local,
      protocol: resolved.protocol,
      providerID: resolved.providerID,
      modelID: resolved.modelID,
    });
    for await (const event of streamAssistant(messages, signal, resolved, createApprovalGate(signal))) {
      emit(event);
    }
  });

  // The panel polls GET /api/assistant/runs/{runId} for the events.
  return NextResponse.json({ runId }, { headers: { "cache-control": "no-store" } });
}