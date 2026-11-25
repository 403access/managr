import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Page, findBrowser, sleep } from "./browser";
import { CLAUDE_CHEAPEST, baseUrl, hasModel } from "./helpers";

/**
 * The panel in a real browser. A browser is where a scanning web filter (Sophos
 * on Windows) holds a long response until it ends, which is how the answer once
 * appeared only after a reload; curl and Node never see that.
 */
const COUNT = "Zähle von 1 bis 80, jede Zahl als Wort in einer eigenen Zeile. Lies nichts aus den Büchern.";

const STATE = `(() => {
  const streaming = document.querySelector('[data-chat-role="streaming"]');
  const text = document.querySelector('[data-chat-streaming-text]');
  const answers = [...document.querySelectorAll('[data-chat-role="assistant"]')].map((node) => node.innerText);
  const questions = document.querySelectorAll('[data-chat-role="user"]').length;
  return { streaming: Boolean(streaming), length: text ? text.innerText.length : 0, answers, questions };
})()`;

type State = { streaming: boolean; length: number; answers: string[]; questions: number };

const browserPath = findBrowser();

describe.skipIf(!browserPath)("assistant panel in a browser (Claude Code, cheapest model)", () => {
  let page: Page;
  let available = false;

  beforeAll(async () => {
    available = await hasModel(CLAUDE_CHEAPEST);
    page = await Page.launch(browserPath!);
  });

  afterAll(async () => {
    await page?.close();
  });

  /** Open the assistant page with a clean chat and the cheapest Claude model chosen. */
  async function open() {
    // localhost, not 127.0.0.1: the app's scripts must load from the same origin.
    await page.goto(`${baseUrl()}/assistant`);
    await page.waitFor<boolean>("document.readyState === 'complete'");
    await page.evaluate(`(() => {
      localStorage.clear();
      localStorage.setItem("managr-assistant-model", ${JSON.stringify(JSON.stringify(CLAUDE_CHEAPEST))});
      return true;
    })()`);
    await page.reload();
    await ready();
  }

  /** The panel is hydrated and the model list is loaded. */
  async function ready() {
    await page.waitFor<boolean>(
      `document.readyState === 'complete' && Boolean(document.getElementById("assistant-input")) && !/Modelle werden geladen|Loading models/.test(document.body.innerText)`,
    );
    await sleep(300);
  }

  async function ask(text: string) {
    await page.evaluate(`(() => { document.getElementById("assistant-input").focus(); return true; })()`);
    await page.type(text);
    await page.press("Enter");
    await page.waitFor<boolean>(`Boolean(document.querySelector('[data-chat-role="streaming"]'))`, 10_000);
  }

  beforeEach(async (context) => {
    if (!available) context.skip();
  });

  it("shows the answer growing while the model writes", async () => {
    await open();
    await ask(COUNT);
    const lengths = new Set<number>();
    const deadline = Date.now() + 180_000;
    let state: State | undefined;
    while (Date.now() < deadline) {
      state = await page.evaluate<State>(STATE);
      if (state && !state.streaming) break;
      if (state && state.length > 0) lengths.add(state.length);
      await sleep(100);
    }
    expect(state?.streaming).toBe(false);
    // Several partial lengths were on screen before the answer was complete.
    expect(lengths.size, `partial lengths seen: ${[...lengths].join(", ")}`).toBeGreaterThanOrEqual(3);
    expect(state?.answers.at(-1)).toMatch(/achtzig/i);
  });

  it("reattaches to the running answer after a reload", async () => {
    await open();
    await ask(COUNT);
    // Reload as soon as some text is on screen.
    await page.waitFor<boolean>(`(${STATE}).length > 0`, 120_000);
    await page.reload();
    await ready();
    // The panel picks the run up again and finishes it, without a second question.
    const done = await page.waitFor<State>(
      `(() => { const s = ${STATE}; return !s.streaming && s.answers.length > 0 ? s : null; })()`,
      180_000,
      250,
    );
    expect(done.questions).toBe(1);
    expect(done.answers).toHaveLength(1);
    expect(done.answers[0]).toMatch(/achtzig/i);
    // And the input works again.
    expect(await page.evaluate<boolean>(`!document.getElementById("assistant-input").disabled`)).toBe(true);
  });
});
