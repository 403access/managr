import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/** Chrome or Edge from CHROME_PATH or the usual install places; null when none is found. */
export function findBrowser(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((value): value is string => Boolean(value));
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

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

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A headless browser page driven over the DevTools protocol, without extra dependencies. */
export class Page {
  private id = 0;
  private waiting = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>();

  private constructor(
    private readonly browser: ChildProcess,
    private readonly socket: WebSocket,
    private readonly profile: string,
  ) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (message.id && this.waiting.has(message.id)) {
        this.waiting.get(message.id)!(message);
        this.waiting.delete(message.id);
      }
    });
  }

  static async launch(executable: string): Promise<Page> {
    const port = await freePort();
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "managr-e2e-browser-"));
    const browser = spawn(
      executable,
      ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "about:blank"],
      { stdio: "ignore", windowsHide: true },
    );
    let target: { webSocketDebuggerUrl: string; type: string } | undefined;
    for (let attempt = 0; attempt < 100 && !target; attempt += 1) {
      await sleep(200);
      try {
        const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { webSocketDebuggerUrl: string; type: string }[];
        target = list.find((entry) => entry.type === "page");
      } catch {
        // Not up yet.
      }
    }
    if (!target) {
      browser.kill();
      throw new Error("The browser did not start.");
    }
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    const page = new Page(browser, socket, profile);
    await page.send("Runtime.enable");
    await page.send("Page.enable");
    return page;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.waiting.set(id, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)));
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluate an expression in the page; a navigation in progress yields undefined. */
  async evaluate<T>(expression: string): Promise<T | undefined> {
    try {
      const result = (await Promise.race([
        this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }),
        sleep(5_000).then(() => undefined),
      ])) as { result?: { value?: T } } | undefined;
      return result?.result?.value;
    } catch {
      return undefined;
    }
  }

  async waitFor<T>(expression: string, timeoutMs = 60_000, intervalMs = 100): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await this.evaluate<T>(expression);
      if (value) return value;
      await sleep(intervalMs);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  async goto(url: string): Promise<void> {
    await this.send("Page.navigate", { url });
  }

  async reload(): Promise<void> {
    await this.send("Page.reload");
  }

  async type(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
  }

  async press(key: "Enter"): Promise<void> {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: 13 });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: 13 });
  }

  async close(): Promise<void> {
    try {
      this.socket.close();
    } catch {
      // Already closed.
    }
    this.browser.kill();
    await sleep(500);
    try {
      fs.rmSync(this.profile, { recursive: true, force: true });
    } catch {
      // The browser may still hold a file.
    }
  }
}
