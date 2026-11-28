import { readFileSync } from "node:fs";
import type { ElectronApplication } from "@playwright/test";
import { progressView } from "../engine/progress.mjs";
import { expect, test } from "./app.ts";

// The app on turri's core (@turri-dev/core): which core it runs, and a skill's progress as turri's data - as the window
// shows it.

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
