import "server-only";
import fs from "fs";
import path from "path";
import { uploadsDir } from "@/db/paths";

const MAX_BYTES = 12 * 1024 * 1024;

export function storedFilePath(storedName: string): string {
  if (!/^[\w.-]+$/.test(storedName)) throw new Error("Bad file name.");
  const root = path.resolve(uploadsDir());
  const full = path.resolve(root, storedName);
  if (full !== path.join(root, storedName)) throw new Error("Bad file name.");
  return full;
}

/** Stores bytes that did not come from a browser upload, such as an imported handover. */
export function saveBytes(bytes: Buffer, fileName: string, mimeType: string): { storedName: string; fileName: string; mimeType: string; sizeBytes: number } {
  if (bytes.length <= 0) throw new Error("The file is empty.");
  if (bytes.length > MAX_BYTES) throw new Error("Files must be 12 MB or smaller.");
  const safeName = fileName.replace(/[^\w.\- ]+/g, "").trim().slice(0, 120) || "upload";
  const storedName = `${crypto.randomUUID()}-${safeName.replace(/\s+/g, "_")}`;
  const target = storedFilePath(storedName);
  fs.mkdirSync(uploadsDir(), { recursive: true });
  fs.writeFileSync(target, bytes);
  return { storedName, fileName: safeName, mimeType: mimeType || "application/octet-stream", sizeBytes: bytes.length };
}

export async function saveUpload(file: File): Promise<{ storedName: string; fileName: string; mimeType: string; sizeBytes: number }> {
  if (!(file instanceof File) || file.size <= 0) throw new Error("Choose a file.");
  if (file.size > MAX_BYTES) throw new Error("Files must be 12 MB or smaller.");
  return saveBytes(Buffer.from(await file.arrayBuffer()), file.name, file.type || "application/octet-stream");
}

export function removeUpload(storedName: string): void {
  const target = storedFilePath(storedName);
  if (fs.existsSync(target)) fs.unlinkSync(target);
}
