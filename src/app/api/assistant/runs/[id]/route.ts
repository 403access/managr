import { NextResponse } from "next/server";
import { POLL_WAIT_MS, readRun, stopRun } from "@/server/assistant-runs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

const NO_STORE = { "cache-control": "no-store" };

function numberParam(url: URL, name: string, fallback: number): number {
  const value = Number(url.searchParams.get(name) ?? fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * One poll: the events after `after`, answered as soon as there is a new one,
 * the run ends, or `wait` milliseconds pass. Starting at 0 replays the run, which
 * is how a reloaded panel reattaches.
 */
export async function GET(request: Request, context: Context) {
  const { id } = await context.params;
  const url = new URL(request.url);
  const slice = await readRun(id, numberParam(url, "after", 0), numberParam(url, "wait", POLL_WAIT_MS), request.signal);
  if (!slice) return NextResponse.json({ error: "The answer is no longer available." }, { status: 404, headers: NO_STORE });
  return NextResponse.json(slice, { headers: NO_STORE });
}

/** Stop a run. Open confirmations are rejected and the CLI process ends. */
export async function DELETE(_request: Request, context: Context) {
  const { id } = await context.params;
  if (!stopRun(id)) return NextResponse.json({ error: "The answer is no longer available." }, { status: 404, headers: NO_STORE });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
