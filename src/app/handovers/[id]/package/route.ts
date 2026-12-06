import { NextResponse } from "next/server";
import { loadHandover } from "@/server/queries";
import { readSealedPackage, recordHandoverDownload } from "@/server/handover";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric < 1) return new NextResponse("Not found", { status: 404 });
  const handover = loadHandover(numeric);
  if (!handover || !handover.packageFileName) return new NextResponse("Not found", { status: 404 });
  try {
    const file = readSealedPackage(handover, "package");
    recordHandoverDownload(handover.id, "package", handover.packageSha256);
    return new NextResponse(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="${file.fileName.replace(/"/g, "")}"`,
        "Content-Length": String(file.bytes.length),
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
}
