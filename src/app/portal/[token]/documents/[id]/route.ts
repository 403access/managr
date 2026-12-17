import { readFileSync } from "fs";
import { NextResponse } from "next/server";
import { portalAccess } from "@/server/portal";
import { portalView } from "@/server/views";
import { storedFilePath } from "@/server/files";
import { withBasePath } from "@/lib/base-path";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ token: string; id: string }> }) {
  const { token, id } = await context.params;
  const access = await portalAccess(token);
  if (access.kind === "missing") return new NextResponse("Not found", { status: 404 });
  if (access.kind === "locked") return NextResponse.redirect(new URL(withBasePath(`/portal/${token}`), request.url));
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric < 1) return new NextResponse("Not found", { status: 404 });
  const data = portalView(token);
  const document = data?.documents.find((row) => row.id === numeric);
  if (!document) return new NextResponse("Not found", { status: 404 });
  try {
    const bytes = new Uint8Array(readFileSync(storedFilePath(document.storedName)));
    const download = new URL(request.url).searchParams.get("download") === "1";
    const filename = document.fileName.replace(/"/g, "");
    return new NextResponse(bytes, {
      headers: {
        "Content-Type": document.mimeType || "application/octet-stream",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"`,
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
}
