import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    baseUrl: string;
  }
}

const repo = path.resolve(__dirname, "..");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function waitFor(url: string, child: ChildProcess, log: () => string): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The desk exited early:\n${log()}`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The desk did not answer at ${url}:\n${log()}`);
}

/**
 * Use MANAGR_E2E_URL when a desk is already running. Otherwise start the
 * production build (`next build` first) with a throwaway working directory, so
 * the tests get their own empty database instead of the books in data/.
 */
export default async function setup(project: TestProject) {
  const given = process.env.MANAGR_E2E_URL?.trim();
  if (given) {
    project.provide("baseUrl", given.replace(/\/+$/, ""));
    return;
  }
  if (!fs.existsSync(path.join(repo, ".next", "BUILD_ID"))) {
    throw new Error("No production build. Run `bun run test:e2e`, which builds first, or set MANAGR_E2E_URL.");
  }

  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "managr-e2e-"));
  fs.cpSync(path.join(repo, "src/db/migrations"), path.join(workdir, "src/db/migrations"), { recursive: true });
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(repo, "node_modules/next/dist/bin/next"), "start", repo, "-p", String(port)], {
    cwd: workdir,
    env: { ...process.env, PORT: String(port), NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  const collect = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-8_000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);

  const baseUrl = `http://localhost:${port}`;
  await waitFor(`${baseUrl}/api/assistant/models`, child, () => output);
  // The home page opens the database; it must land in the throwaway directory.
  await fetch(`${baseUrl}/`).catch(() => undefined);
  if (!fs.existsSync(path.join(workdir, "data", "managr.db"))) {
    child.kill();
    throw new Error(`The desk did not use the throwaway database in ${workdir}; refusing to run against data/.`);
  }
  project.provide("baseUrl", baseUrl);

  return async () => {
    child.kill();
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      fs.rmSync(workdir, { recursive: true, force: true });
    } catch {
      // Windows may still hold the SQLite file for a moment.
    }
  };
}
