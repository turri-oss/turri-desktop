import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ElectronApplication } from "@playwright/test";
import { progressView } from "../engine/progress.mjs";
import { expect, showRegen, test } from "./app.ts";

// The app on turri's core (@turri-dev/core): what the core says since turri 0.4.0 - a config that does not parse, a
// module waiting on its chain, the run modes of the ledger, a skill's progress as data - as the window shows it.

/**
 * The engine's calls of these methods answered by the test - the rest go to the real engine - with what the window asked
 * kept, to read back.
 */
async function answering(app: ElectronApplication, answers: Record<string, unknown>): Promise<() => Promise<Array<{ method: string; params: unknown }>>> {
  await app.evaluate(({ ipcMain }, answers) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get("engine:call")!;
    const taken: Array<{ method: string; params: unknown }> = [];
    (globalThis as unknown as { taken: unknown[] }).taken = taken;
    handlers.set("engine:call", (event, method, params) => {
      if (!((method as string) in answers)) return real(event, method, params);
      taken.push({ method: method as string, params });
      return answers[method as string];
    });
  }, answers);
  return () => app.evaluate(() => (globalThis as unknown as { taken: Array<{ method: string; params: unknown }> }).taken);
}

const send = (app: ElectronApplication, channel: string, data: unknown) => app.evaluate(({ BrowserWindow }, [channel, data]) => BrowserWindow.getAllWindows()[0]!.webContents.send(channel as string, data), [channel, data] as const);

test.describe("which turri the app runs", () => {
  test("is turri's core, as package.json pins it - or a clone of it, at its commit - said in About", async ({ launched: { app, window: page } }) => {
    await expect(page.locator(".chat-model")).toBeVisible();
    const pinned = (JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> }).dependencies["@turri-dev/core"]!;
    const info = await page.evaluate(() => window.turri.about.info());
    // Started on a clone (TURRI_DEV, as npm run dev starts it), its branch and commit; else the package, as pinned.
    const clone = process.env.TURRI_DEV !== undefined && process.env.TURRI_DEV !== "npm";
    expect(info.turri).toEqual(clone ? expect.objectContaining({ from: "clone", label: expect.stringMatching(/ @ [0-9a-f]{7}/), detail: expect.stringContaining(`pins @turri-dev/core ${pinned}`) }) : expect.objectContaining({ from: "npm", label: pinned }));
    expect(info.turri.warning).toBeUndefined();
    await send(app, "menu", "about");
    await expect(page.getByRole("dialog", { name: "about turri" })).toContainText(clone ? `a clone of its core, ${info.turri.label}` : `${pinned} (@turri-dev/core)`);
  });
});

test.describe("a config that does not parse", () => {
  // conformance-tests set twice: the fixture's own, and this.
  test.use({ configLines: ["conformance-tests: true"] });

  test("is an error of the project's config, offering to make it parse - each key set once - never to take keys out", async ({ launched: { app, window, project } }) => {
    await expect(window.locator(".chat-model")).toBeVisible();
    // Said as turri says it, as a problem of the project's - not a warning about keys it does not read.
    await window.locator(".status-problems").click();
    const problem = window.locator(".status-list.problems li", { hasText: "the project's config does not parse" });
    await expect(problem).toContainText("config.turri.yaml, line 7: conformance-tests is set twice");
    await expect(problem).toContainText("so none of config.turri.yaml applies");
    await expect(window.getByRole("button", { name: "take it out" })).toHaveCount(0);
    const taken = await answering(app, { sendAction: true });
    await problem.getByRole("button", { name: "make it parse" }).click();
    const [asked] = await taken();
    expect(asked).toEqual({ method: "sendAction", params: { action: expect.objectContaining({ kind: "config", title: "config.turri.yaml" }) } });
    const prompt = (asked!.params as { action: { prompt: string } }).action.prompt;
    expect(prompt).toContain("Set each key once");
    expect(prompt).toContain("conformance-tests is set twice");
    expect(prompt).toContain("take no other key out");
    // Set right, it is no longer said.
    const file = join(project, "config.turri.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace(/\nconformance-tests: true\n$/, "\n"));
    await expect(problem).toHaveCount(0);
  });

  test("refuses Regenerate and Conform in turri's words - the config the reason - and brings the config's problem up", async ({ launched: { app, window, project } }) => {
    await expect(window.locator(".chat-model")).toBeVisible();
    // The problems panel shut: Regenerate - the session's work - is refused by turri with its code, config-invalid, said
    // under the button's box in the chat, and the panel opens on the config's problem. No model called.
    await expect(window.locator(".status-list.problems")).toHaveCount(0);
    await send(app, "menu", "regenerate");
    await expect(window.locator(".msg.action[data-kind=regenerate] .action-title")).toHaveText("hello, what changed");
    await expect(window.locator(".status-list.problems li", { hasText: "the project's config does not parse" })).toBeVisible();
    const refused = window.locator(".msg.note", { hasText: "Nothing was started" });
    await expect(refused).toContainText("config.turri.yaml, line 7: conformance-tests is set twice");
    await expect(refused).toHaveClass(/\berror\b/);
    // Conform, too: refused the same way - and conformance tests, off as turri reads the config, not turned on in it.
    const file = join(project, "config.turri.yaml");
    const before = readFileSync(file, "utf8");
    await window.getByRole("button", { name: "hide the panel" }).click();
    await expect(window.locator(".status-list.problems")).toHaveCount(0);
    await send(app, "menu", "conform");
    await expect(window.locator(".msg.action[data-kind=conform] .action-title")).toHaveText("hello");
    await expect(window.locator(".status-list.problems li", { hasText: "the project's config does not parse" })).toBeVisible();
    await expect(refused).toHaveCount(2);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("is the doctor's config check, read as the project's config, with make it parse", async ({ launched: { app, window } }) => {
    await expect(window.locator(".chat-model")).toBeVisible();
    await send(app, "menu", "doctor");
    const sheet = window.locator(".sheet.doctor");
    const check = sheet.locator("li", { has: window.locator("strong", { hasText: "the project's config" }) });
    await expect(check).toContainText("config.turri.yaml, line 7: conformance-tests is set twice");
    await expect(check).toContainText("set each key once in the project's config - or have turri make it parse - then check again.");
    await expect(check).not.toContainText("turri doctor again");
    const taken = await answering(app, { sendAction: true });
    await check.getByRole("button", { name: "make it parse" }).click();
    await expect(sheet).toHaveCount(0);
    expect(await taken()).toEqual([{ method: "sendAction", params: { action: expect.objectContaining({ kind: "config", title: "the project's config" }) } }]);
  });
});

test.describe("a config that does not parse, naming no model for certain", () => {
  // harness-model set twice: the file names none for certain, so the chat is out of reach - nothing sent.
  test.use({ configLines: ["harness-model: anthropic/claude-sonnet-5-5"] });

  test("leaves the chat sending nothing - said above its message box - and the file to set right by hand", async ({ launched: { window } }) => {
    const card = window.locator(".out-of-reach-card");
    await expect(card).toContainText("the project's config does not parse, and names no model for certain");
    await expect(card).toContainText("harness-model is set twice");
    await expect(window.locator(".chat-model.out-of-reach")).toHaveText("nothing is sent");
    // Its problem offers no make it parse: the chat could send nothing of it.
    await card.getByRole("button", { name: "show the problem" }).click();
    const problem = window.locator(".status-list.problems li", { hasText: "the project's config does not parse" });
    await expect(problem).toBeVisible();
    await expect(problem.getByRole("button", { name: "make it parse" })).toHaveCount(0);
    // A button's turn reaches no model either: turri ends it at once, saying why - nothing sent anywhere.
    await window.locator(".editor-colours .mark").first().click();
    await window.getByRole("menuitem", { name: "write testing scenarios" }).click();
    await expect(window.locator(".chat-body .msg.action[data-kind=scenarios]")).toBeVisible();
    await expect(window.locator(".chat-body")).toContainText("Nothing was sent: config.turri.yaml, line 7: harness-model is set twice", { timeout: 15_000 });
    await expect(window.locator(".composer-bar button", { hasText: "stop" })).toHaveCount(0);
  });
});

test.describe("the project's files", () => {
  test("are turri's: a .plain file in a folder nothing names is not listed - named as config.turri.yaml's module, it is", async ({ launched: { window: page, project } }) => {
    await expect(page.locator(".chat-model")).toBeVisible();
    mkdirSync(join(project, "extra"));
    writeFileSync(join(project, "extra", "stray.plain"), readFileSync(join(project, "hello.plain"), "utf8"));
    const modules = () => page.evaluate(() => window.turri.call<{ specs: Array<{ rel: string }> }>("summary").then((summary) => summary.specs.map((spec) => spec.rel)));
    // Given turri a moment to look: it is not the project's.
    await page.waitForTimeout(2500);
    expect(await modules()).toEqual(["hello.plain"]);
    await expect(page.locator(".tree-row", { hasText: "extra" })).toHaveCount(0);
    // Named as the module, it is - turri telling of the change, the config among it.
    appendFileSync(join(project, "config.turri.yaml"), "module: extra/stray.plain\n");
    await expect.poll(modules, { timeout: 15_000 }).toContain("extra/stray.plain");
    await expect(page.locator(".tree-row", { hasText: "extra" })).toBeVisible();
  });
});

test.describe("conformance tests asked for with a step of adding them still to take", () => {
  // The chat's turn on the stub's model, which takes each request and never answers.
  test.use({ stubModel: "silent" });

  test("have the chat take the steps, as turri's /conform does - asked as the person's yes, never said as an error", async ({ launched: { app, window } }) => {
    await expect(window.locator(".chat-model")).toBeVisible();
    await send(app, "menu", "conform");
    await expect(window.locator(".msg.action[data-kind=conform]").first().locator(".action-title")).toHaveText("hello");
    const steps = window.locator(".msg.action[data-kind=conform]").nth(1);
    await expect(steps.locator(".action-title")).toContainText("hello: ");
    await expect(steps.locator(".action-detail")).toHaveText("what its conformance tests need first");
    await steps.getByRole("button", { name: "what turri was asked" }).click();
    await expect(steps.locator(".action-prompt")).toContainText("Take these steps now, in that order and only what is missing");
    await expect(window.locator(".chat-body .msg.note.error")).toHaveCount(0);
  });
});

test.describe("a module waiting on its chain", () => {
  // The planner is a chat-side agent, on harness-model: the stub's takes each request and never answers.
  test.use({ stubModel: "silent" });

  test("reads as waiting from the moment it is asked for - no spinner - while the module below is planned", async ({ launched: { window, project } }) => {
    await expect(window.locator(".chat-model")).toBeVisible();
    const plain = (name: string, requires?: string) => `---\ndescription: ${name}, for a chain.\n${requires ? `requires:\n- ${requires}\n` : ""}---\n\n***definitions***\n\n- :${name}: is a command-line program.\n\n***implementation reqs***\n\n- :Implementation: is written in Python 3.12, with no dependencies.\n\n***functional specs***\n\n# say-${name.toLowerCase()}\n:${name}: prints its name and exits with 0.\n`;
    writeFileSync(join(project, "bottom.plain"), plain("Bottom"));
    writeFileSync(join(project, "top.plain"), plain("Top", "bottom"));
    await expect(window.locator(".tree").getByText("top.plain")).toBeVisible();
    const box = window.getByPlaceholder("talk to turri - or / for a command");
    await box.fill("/regenerate top.plain");
    await box.press("Enter");
    await showRegen(window);
    const top = window.locator(".module-plan", { has: window.locator("strong", { hasText: /^top$/ }) });
    // turri's words of it: what it waits for, and why - nothing of it being planned.
    await expect(top).toContainText("waiting for bottom: the code it is built on is not built yet");
    await expect(top.locator(".spinner")).toHaveCount(0);
    // The module below is the one being planned.
    const bottom = window.locator(".module-plan", { has: window.locator("strong", { hasText: /^bottom$/ }) });
    await expect(bottom.locator(".planned li .spinner")).toBeVisible();
  });
});

test.describe("the buttons", () => {
  // The planner is a chat-side agent, on harness-model: the stub's takes each request and never answers.
  test.use({ stubModel: "silent" });

  test("ask the session's work - their box in the chat shown, turri at work until it has planned, the plan in regen", async ({ launched: { app, window } }) => {
    await expect(window.locator(".chat-model")).toBeVisible();
    await send(app, "menu", "regenerate");
    await expect(window.locator(".msg.action[data-kind=regenerate] .action-title")).toHaveText("hello, what changed");
    // Not the person's words, nor a command typed: no "what turri was asked", no /regenerate in the chat.
    await expect(window.locator(".msg.action[data-kind=regenerate]").getByRole("button", { name: "what turri was asked" })).toHaveCount(0);
    await expect(window.locator(".chat-body")).not.toContainText("/regenerate");
    await expect(window.locator(".chat-working")).toContainText("planning the regeneration");
    await showRegen(window);
    await expect(window.locator(".module-plan", { has: window.locator("strong", { hasText: /^hello$/ }) }).locator(".planned li .spinner")).toBeVisible();
  });
});

test.describe("earlier sessions", () => {
  test.use({ open: false, recent: true });

  test("read the app's runs as the app's, the terminal's as the terminal's, turri regenerate's as headless - one naming no mode as no one's", async ({ launched: { window, project } }) => {
    const dir = join(project, ".turri", "ledger");
    mkdirSync(dir, { recursive: true });
    const day = Date.parse("2026-11-20T09:00:00Z");
    const run = (id: string, at: number, mode: string | undefined) => {
      const ts = (minutes: number) => new Date(at + minutes * 60_000).toISOString();
      const lines = [
        { v: 1, ts: ts(0), seq: 1, run: id, kind: "run.started", ...(mode !== undefined ? { mode } : {}), version: "0.1.1", commit: null, dirty: null, pid: 1, platform: "darwin", node: "24" },
        { v: 1, ts: ts(1), seq: 2, run: id, job: `${id}-p1`, module: "hello", kind: "job.queued", jobKind: "regenerate", summary: `the ${id} pulse`, pulse: 1, title: `the ${id} pulse`, waitingOn: [] },
        { v: 1, ts: ts(2), seq: 3, run: id, job: `${id}-p1`, module: "hello", kind: "job.started", waitedMs: 0 },
      ];
      writeFileSync(join(dir, `${ts(0).replace(/[:.]/g, "-")}-${id}-p1.jsonl`), lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    };
    run("app", day, "host");
    run("terminal", day + 3_600_000, "chat");
    run("headless", day + 7_200_000, "regenerate");
    run("nobody", day + 10_800_000, undefined);
    run("frontend", day + 14_400_000, "frontend");
    run("unattended", day + 18_000_000, "unattended");
    await window.locator(".recents button", { hasText: "hello" }).click();
    await expect(window.locator(".chat-model")).toBeVisible();
    await showRegen(window);
    // The last three, and the rest on asking.
    await window.getByRole("button", { name: /show earlier runs/ }).click();
    const label = (id: string) => window.locator(".past-run", { hasText: `the ${id} pulse` }).locator(".muted").first();
    await expect(label("app")).toContainText("in the app");
    await expect(label("terminal")).toContainText("in the terminal");
    await expect(label("headless")).toContainText("turri regenerate, headless");
    await expect(label("unattended")).toContainText("unattended");
    for (const id of ["nobody", "frontend"]) {
      await expect(label(id)).toContainText("run");
      await expect(label(id)).not.toContainText(/in the app|in the terminal|headless/);
    }
    // This session's own run, as the app records it: in the app (host), by turri desktop.
    const started = readdirSync(dir)
      .flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean))
      .map((line) => JSON.parse(line) as { kind: string; mode?: string; client?: string; pid: number })
      .filter((entry) => entry.kind === "run.started" && entry.pid !== 1);
    expect(started).toEqual([expect.objectContaining({ mode: "host", client: "turri desktop" })]);
  });
});

test.describe("a skill's progress", () => {
  test("is turri's data, drawn as the window has it: its phases, where it is in them, and what that phase does", () => {
    expect(progressView({ skill: "cultivate", phases: ["check", "build", "publish"], current: 1, attempt: 1, about: "the code written" })).toEqual({
      skill: "cultivate",
      phases: [
        { name: "check", state: "done" },
        { name: "build", state: "now" },
        { name: "publish", state: "todo" },
      ],
      where: "phase 2 of 3",
      about: "the code written",
    });
    expect(progressView({ skill: "cultivate", phases: ["check", "build"], current: 0, attempt: 2 })).toEqual(expect.objectContaining({ where: "phase 1 of 2, attempt 2", about: null }));
    expect(progressView({ skill: "cultivate", phases: ["check", "build"], current: -1, attempt: 1 })).toEqual(expect.objectContaining({ where: "starting", phases: [{ name: "check", state: "todo" }, { name: "build", state: "todo" }] }));
    // One phase, or none: nothing to be partway through - its name, and the attempt.
    expect(progressView({ skill: "explain", phases: ["explain"], current: 0, attempt: 3, about: "reading" })).toEqual({ skill: "explain", phases: [], where: "attempt 3", about: null });
    expect(progressView(null)).toBeNull();
  });

  test("shows above the chat's message box as it moves, and goes once the skill ends", async ({ launched: { app, window: page } }) => {
    await expect(page.locator(".chat-model")).toBeVisible();
    const [chat] = await page.evaluate(() => window.turri.call<Array<{ id: string }>>("chats"));
    const at = (current: number) => progressView({ skill: "cultivate", phases: ["check", "build", "publish"], current, attempt: 1, about: current === 1 ? "the code written" : undefined });
    await send(app, "engine:chat:progress", { chat: chat!.id, data: at(0) });
    const bar = page.getByRole("status", { name: "cultivate, phase 1 of 3" });
    await expect(bar.locator(".skill-phases li")).toHaveText(["check", "build", "publish"]);
    await expect(bar.locator(".skill-phases li.now")).toHaveText("check");
    await send(app, "engine:chat:progress", { chat: chat!.id, data: at(1) });
    const moved = page.getByRole("status", { name: "cultivate, phase 2 of 3" });
    await expect(moved.locator(".skill-phases li.done")).toHaveText("check");
    await expect(moved.locator(".skill-phases li.now")).toHaveText("build");
    await expect(moved.locator(".skill-about")).toHaveText("build the code written");
    await send(app, "engine:chat:progress", { chat: chat!.id, data: progressView(null) });
    await expect(page.locator(".skill-progress")).toHaveCount(0);
  });
});
