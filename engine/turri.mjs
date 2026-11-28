// turri's core, through its five entries and nothing else (its docs/core.md): `core` the session, its events and turri's
// words for its data; `plain` the ***plain language; `project` a project on disk, with no session; `models` the models
// and signing in; `system` the machine. The published package's - or, for working on the core and the app together, a
// clone's own sources, which Node runs as they are: TURRI_DEV=<the clone>, relative to where the app is started. Each
// entry is the clone's as its export map names it under `turri-source`, so nothing is built or published for it: a
// change to the core is in the app at the next project opened, as each starts an engine of its own.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The core's package. */
export const CORE = "@turri-dev/core";
const ENTRIES = { core: ".", plain: "./plain", project: "./project", models: "./models", system: "./system" };

// TURRI_DEV=npm - npm run dev:npm - is the package, as no TURRI_DEV is.
const clone = process.env.TURRI_DEV === "npm" ? undefined : process.env.TURRI_DEV;
// Where it is, whatever folder the engine is in by then: its threads (describe-worker.mjs) import it too.
if (clone) process.env.TURRI_DEV = resolve(clone);

/** An entry of the clone's, by its export map's `turri-source` condition - its TypeScript, which Node runs as it is. */
function sourceOf(dir, exports, entry) {
  const file = exports?.[entry]?.["turri-source"];
  if (typeof file !== "string") throw new Error(`TURRI_DEV=${dir} is not a clone of turri's core: its package.json names no turri-source for ${entry}.`);
  return pathToFileURL(resolve(dir, file)).href;
}

async function load() {
  if (!clone) {
    return {
      core: await import("@turri-dev/core"),
      plain: await import("@turri-dev/core/plain"),
      project: await import("@turri-dev/core/project"),
      models: await import("@turri-dev/core/models"),
      system: await import("@turri-dev/core/system"),
    };
  }
  const dir = resolve(clone);
  const manifest = resolve(dir, "package.json");
  const pkg = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : undefined;
  if (pkg?.name !== CORE) throw new Error(`TURRI_DEV=${clone} is not a clone of turri's core: ${existsSync(manifest) ? `its package.json is ${pkg?.name ?? "unnamed"}'s` : "it has no package.json"}.`);
  const loaded = {};
  for (const [name, entry] of Object.entries(ENTRIES)) loaded[name] = await import(sourceOf(dir, pkg.exports, entry));
  return loaded;
}

/** Where the core comes from: the clone's sources, or the package installed from npm. */
export const turriFrom = clone ? resolve(clone) : CORE;

export const { core, plain, project, models, system } = await load();
