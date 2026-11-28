import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** turri's core, the package the app runs turri from. */
const CORE = "@turri-dev/core";

/**
 * Which of turri's core the app runs, said in the window: the package from npm, the version package.json pins - or a
 * clone's own sources (TURRI_DEV, which `npm run dev` sets to ../turri-core when there is one; never as installed), at
 * whatever commit it is on. A clone without the commit the pinned version was published from is behind what this app
 * is built against; a package that is not the pinned version wants npm install. Either is said, not refused: working on
 * another core on purpose goes on working.
 */
export interface TurriVersion {
  from: "npm" | "clone";
  /** What the window says: `0.1.1-next.ad4aa8f`, or `main @ ad4aa8f`. */
  label: string;
  /** More, on hover: where it is, what is pinned, what is not committed. */
  detail: string;
  /** Something to do about it, if anything. */
  warning?: string;
}

const git = (dir: string, ...args: string[]): string | undefined => {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
};

/** A package.json, or undefined where there is none to read. */
const manifest = (dir: string): { name?: string; version?: string; dependencies?: Record<string, string>; exports?: Record<string, unknown> } | undefined => {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
};

/** Whether a folder is a clone of turri's core: its package, with its sources under the `turri-source` condition. */
const isCoreClone = (dir: string) => {
  const own = manifest(dir);
  const project = own?.exports?.["./project"] as Record<string, unknown> | undefined;
  return own?.name === CORE && typeof project?.["turri-source"] === "string" && existsSync(join(dir, "src"));
};

export function turriVersion(root: string, clone: string | undefined): TurriVersion {
  const pinned = manifest(root)?.dependencies?.[CORE] ?? "";
  // A prerelease is versioned from the commit it was published from: 0.1.1-next.ad4aa8f.
  const pinnedCommit = /-next\.([0-9a-f]{7,})$/.exec(pinned)?.[1];

  if (clone === undefined || clone === "" || clone === "npm") {
    const installed = manifest(join(root, "node_modules", "@turri-dev", "core"))?.version;
    return {
      from: "npm",
      label: installed ?? "not installed",
      detail: `${CORE} ${installed ?? "-"} from npm - package.json pins ${pinned}`,
      ...(installed === undefined
        ? { warning: "turri's core is not installed: run npm install" }
        : installed !== pinned
          ? { warning: `npm installed ${installed}, but package.json pins ${pinned}: run npm install` }
          : {}),
    };
  }

  const dir = resolve(clone);
  if (!isCoreClone(dir)) return { from: "clone", label: "not a clone of turri's core", detail: dir, warning: `TURRI_DEV=${clone} is not a clone of turri's core (${CORE})` };
  const commit = git(dir, "rev-parse", "--short=7", "HEAD");
  const branch = git(dir, "branch", "--show-current") || "detached";
  const changed = git(dir, "status", "--porcelain")?.split("\n").filter(Boolean).length ?? 0;
  // Has the clone the commit the pinned version was published from? 0 yes, 1 no; anything else - a commit it has never
  // fetched - is no as well.
  let behind = false;
  if (pinnedCommit !== undefined && commit !== undefined) {
    try {
      execFileSync("git", ["-C", dir, "merge-base", "--is-ancestor", pinnedCommit, "HEAD"], { timeout: 3000, stdio: "ignore" });
    } catch {
      behind = true;
    }
  }
  return {
    from: "clone",
    label: `${branch} @ ${commit ?? "?"}${changed > 0 ? ` · ${changed} uncommitted` : ""}`,
    detail: `the clone of turri's core at ${dir} - its sources, as they are on disk${pinned ? `; package.json pins ${CORE} ${pinned}` : ""}`,
    ...(behind ? { warning: `your clone of turri's core is behind what this app pins (${pinnedCommit}): git pull and npm install in it, or npm run dev:npm` } : {}),
  };
}
