// The turri engine: a Node process - Electron's own, run as Node - that holds turri's session for one project, from
// turri's core (@turri-dev/core, through its five entries: turri.mjs): its chats, each pi's agent session with turri in
// it, and the window as the session's front end. It talks to the Electron main process over IPC. The session's job
// registry and work loop are the project's one: the window's buttons go through the chat shown's slash commands, and
// what its jobs do is sent to the window as the session's events tell it. The app never shells out to `turri`.
import { core, plain, project, models, system, turriFrom } from "./turri.mjs";
import { startSession } from "./chat.mjs";
import { ACTION_KINDS, APP_CHANGES } from "./entries.mjs";
import { checkpoints, COMMIT } from "./checkpoints.mjs";
import { CLAUDE_CODE, createAuth, viaClaudeCode } from "./auth.mjs";
import { conformanceTestsOn as conformanceOf, said, standingOf } from "./describe.mjs";
import { Worker } from "node:worker_threads";
import { existsSync, readdirSync, readFileSync, statSync, watch, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

// The person's NODE_OPTIONS, kept from Electron's Node (electron/main.ts): back for the programs turri runs.
if (process.env.TURRI_NODE_OPTIONS !== undefined) {
  process.env.NODE_OPTIONS = process.env.TURRI_NODE_OPTIONS;
  delete process.env.TURRI_NODE_OPTIONS;
}

// turri writes progress to the console as it would to a terminal; here it is only a log line for the app.
for (const level of ["log", "info", "warn", "error"]) {
  console[level] = (...args) => emit("log", { level, text: args.map(String).join(" ") });
}

function emit(event, data) {
  process.send?.({ event, data });
}

let projectDir;
/** turri's session as the engine follows it (chat.mjs): its chats, and its one job registry and work loop - `session.session`, the core's own. */
let session;
/** The core's session, once it is open. */
const turriNow = () => session?.session;
/** A chat by its id - the one shown, when none is named: so is a message sent before the window has read its chats. */
function chatOf(id) {
  const chat = id === undefined || id === null ? session.shown() : session.chat(id);
  if (chat === undefined) throw new Error("That chat is closed.");
  return chat;
}
/** turri's questions waiting for the person, by their id: each with its chat, to put it again in a window drawn again. */
const questions = new Map();
let nextQuestion = 0;
/** turri's browser and terminal tools' requests of the preview, waiting for the main process to answer. */
const paneCalls = new Map();
let nextPaneCall = 0;
/** What the person has open in the window - its view, and the file in it - for turri to know (engine/app.mjs). */
let looking = { view: "spec", file: null, pane: null };

/** What turri's session tells its front end - the window - of its work, as events (the core's TurriEventMap). */
const ENDED = new Set(["succeeded", "failed", "stopped"]);
const announced = new Set();
/** How many process groups a killed turri left running were stopped as the session opened: said as the project opens. */
let orphans = 0;
function heardEvent(event) {
  switch (event.type) {
    case "job": {
      const { job } = event;
      const ended = ENDED.has(job.status);
      jobChanged(job, ended);
      spendingChanged();
      if (!ended || announced.has(job.id)) return;
      announced.add(job.id);
      if (job.replacedBy === undefined) emit("finished", { id: job.id, status: job.status, title: job.title ?? job.summary, module: job.module, kind: job.kind });
      emit("status", statusNow());
      readEarlier();
      return;
    }
    case "plan":
      return emit("status", statusNow());
    // A launch asked for, started or ended (turri's docs/launch.md): the window shows what runs, and how each went.
    case "launch": {
      const view = launchView(event.launch);
      launches.set(view.id, view);
      return emit("launch", view);
    }
    // A pulse's provider failing and waited out, or a turn turri ended itself, in turri's words.
    case "incident":
      return emit("incident", { job: event.event.job, text: event.text });
    // A pure rename turri made - a func-id or a scenario-id, nothing else with it: its records and its tests' labels
    // rewritten, nothing regenerated. Said as a rename, never a functional spec taken out and another added.
    case "renamed":
      return emit("renamed", { what: event.what, from: event.from, to: event.to, spec: event.spec, at: Date.now() });
    case "failure":
      return failed(event);
    case "spending":
      return spendingChanged();
    case "orphansStopped":
      orphans = event.count;
      return;
    // The files that make the project changed - one added, removed or written (`shows.files`): turri's graph and how the
    // modules stand read again, and the window told once they are; a config file among them, the settings read again
    // too - turri puts the chats on harness-model itself - and whether a chat is on a model the app leaves out.
    case "files":
      forgetGraph();
      if (event.config) {
        emit("config", null);
        session?.reachAgain();
      }
      readStanding();
      return;
  }
}

/** This session's launches, by id, as the window shows them: turri stops what they started as the session ends. */
const launches = new Map();

/**
 * A launch as the window shows it: its codebase and commit, how it stands, why it was asked for, and what it said - where
 * it runs, or why it did not come up. Copied: turri changes its own as the launch goes on.
 */
function launchView(launch) {
  const { id, codebase, commit, short, status, cause, summary, stopped, supersededBy, replacedBy, already, queuedAt, startedAt, finishedAt } = launch;
  // The whole of what it said, as the chat reads it - turri's lines for what it stopped, then the agent's.
  const text = core.launchText(launch);
  return {
    id,
    codebase,
    commit,
    short,
    status,
    cause: "pulse" in (cause ?? {}) ? { pulse: cause.pulse, title: cause.title } : { ...(cause?.chat !== undefined ? { chat: cause.chat } : {}) },
    ...(summary !== undefined ? { summary } : {}),
    ...(stopped !== undefined && stopped.length > 0 ? { stopped: stopped.map((each) => ({ ...each })) } : {}),
    ...(text !== undefined && text !== "" ? { text } : {}),
    ...(supersededBy !== undefined ? { supersededBy } : {}),
    ...(replacedBy !== undefined ? { replacedBy } : {}),
    ...(already === true ? { already: true } : {}),
    queuedAt,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(finishedAt !== undefined ? { finishedAt } : {}),
  };
}

/** This session's launches, the oldest first: for a window drawn again. */
const launchesNow = () => [...launches.values()];

// ---------- what the project has spent since it opened ----------

/**
 * What the project has spent since it opened, every model's call counted once, as turri counts it: the chats' own -
 * every one, closed ones too - the pulses' (regenerating and conformance testing), the sentinel's, and turri's other
 * agents', each by its role (null for a skill, which has none).
 */
function spending() {
  return turriNow()?.spending() ?? { chat: 0, regeneration: 0, sentinel: 0, other: [] };
}

let spendingTimer;
/** Something spent: the window told, at most three times a second. */
function spendingChanged() {
  if (spendingTimer !== undefined) return;
  spendingTimer = setTimeout(() => {
    spendingTimer = undefined;
    emit("spending", spending());
  }, 300);
}

// ---------- signing in to the model providers ----------

/**
 * pi's model runtime of the engine's own, for signing in - and its catalogue - before a project's chat has one: the
 * providers of pi and of the person's installed pi extensions, as turri's agents have them with no conversation.
 */
let ownRuntime;
const modelRuntime = async () => session?.shown()?.session.modelRuntime ?? (await (ownRuntime ??= models.installedModelRuntime()));
/**
 * Sign-ins go through the chat shown's runtime, so the conversation has a credential as soon as it is stored - and the
 * chats that could not start on harness-model for want of one are put on it. With no chat, through the engine's own.
 */
const auth = createAuth({
  emit,
  runtime: modelRuntime,
  projectDir: () => projectDir,
  signedIn: () => onHarnessModel(),
});

/** harness-model as the project's config has it now - what the person's chats run on. */
function harnessModel() {
  try {
    return models.modelSpec(models.projectModels(project.readProjectConfig(projectDir)).harness);
  } catch {
    return undefined;
  }
}

/** The person's chats put on harness-model - each one not on it yet, as turri does it. Never the sentinel's, whose model is models.sentinel. */
async function onHarnessModel() {
  await session?.onHarnessModel();
}

// ---------- the project ----------

async function open({ dir }) {
  projectDir = resolve(dir);
  process.chdir(projectDir);
  openedAt = new Date();
  store = checkpoints({ projectDir, root: process.env.TURRI_APP_CHECKPOINTS, modulesDir: project.MODULES_DIR });
  void pruneStore();
  // turri stops what a killed turri left running as its session opens, and says how many (`orphansStopped`).
  await startChats();
  watchSpecs();
  readEarlier();
  // What the modules say and how they stand is read apart, and follows: the window has the files at once.
  readStanding();
  return { ...summary(), orphans };
}

// ---------- the ledger: what turri did, as facts ----------

// turri records what it does in the project's ledger (.turri/ledger/, turri's docs/core.md) on its own. The window
// shows it - the pulses of earlier sessions, and a failure the work goes on past - and never decides anything from it:
// what is running and planned is the session's work.

/** When the project opened: this session's history failures are the ledger's since then. */
let openedAt;
/** The failures said of each pulse, by its id: each said once, however often it happens - and a mark on its card. */
const failures = new Map();
/** The kinds of the ledger's events a failure the person hears of is one of. */
const FAILURE_KINDS = ["healer.failed", "provider.error", "history.failed"];

/**
 * turri said something failed (`failure`): said in the window - once a pulse - and marked on that pulse's card, as the
 * event says where it happened. A provider's error turri waited out is said already, as an incident; a planner's failing
 * is the plan's, said where the plan is. A history failure is said only when it cost the pulse its landing - which the
 * event does not say, so its ledger line, written before turri tells of it, is read for it.
 * core-gap: the `failure` event of a history failure should say whether it cost the pulse its landing (the ledger entry's
 * `landing`), as it says a provider's `transient`.
 */
function failed(event) {
  if (event.what === "history") {
    let landing = false;
    try {
      const entries = project.readLedger(projectDir, { run: event.run, kinds: ["history.failed"], since: openedAt, ...(event.job !== undefined ? { job: event.job } : {}) });
      landing = entries.at(-1)?.landing === true;
    } catch {
      /* not read: not said */
    }
    if (!landing) return;
    return sayFailure(event, { mark: "not committed", text: `the pulse's work could not be committed, so it does not land: ${event.text}` });
  }
  if (event.what === "healer") return sayFailure(event, { mark: "a healer failed", text: `turri's healer failed - ${event.text}` });
  if (event.what === "provider" && !event.transient) return sayFailure(event, { mark: "the model provider failed", text: `the model provider failed: ${event.text}` });
}

/** A failure said in the window - once for its pulse, or its run - and marked on the pulse's card. */
function sayFailure(place, failure) {
  const key = place.job ?? `run ${place.run}`;
  const said = failures.get(key) ?? [];
  if (said.some((one) => one.mark === failure.mark)) return;
  failures.set(key, [...said, failure]);
  const job = place.job !== undefined ? turriNow()?.work.job(place.job) : undefined;
  const name = job !== undefined ? core.pulseName(job) : undefined;
  emit("incident", { job: place.job, text: name !== undefined ? `${name}: ${failure.text}` : failure.text });
  if (job !== undefined) jobChanged(job, true);
}

/** The project's earlier pulses, as the ledger has them: read as it opens and as each pulse ends, never on each event. */
let earlier = [];
/** Runs sent to the window: it shows the last few, and more on asking. */
const EARLIER_RUNS = 40;

/** A failure of an earlier session's pulse, as its card marks it: a healer failing, the model provider for good, landed work not committed. */
function failureOf(entry) {
  if (entry.kind === "healer.failed") return { mark: `the ${entry.healer} failed`, text: `the ${entry.healer} failed: ${entry.error}` };
  if (entry.kind === "provider.error" && !entry.transient) return { mark: "the model provider failed", text: `the model provider failed: ${entry.error}` };
  if (entry.kind === "history.failed" && entry.landing) return { mark: "not committed", text: `the pulse's work could not be committed, so it does not land: ${entry.said}` };
  return undefined;
}

/**
 * The project's runs and their pulses, the most recent first - but for this session's, which the window has live - each
 * a plain object, as the window is sent it.
 */
function readEarlier() {
  const live = new Set((turriNow()?.work.jobs() ?? []).map((job) => job.id));
  let runs;
  let recorded;
  try {
    runs = project.runViews(projectDir);
    recorded = project.readLedger(projectDir, { kinds: FAILURE_KINDS });
  } catch (error) {
    emit("log", { level: "error", text: `the ledger could not be read: ${error instanceof Error ? error.message : String(error)}` });
    return;
  }
  const marks = new Map();
  for (const entry of recorded) {
    const failure = entry.job !== undefined ? failureOf(entry) : undefined;
    if (failure === undefined) continue;
    const own = marks.get(entry.job) ?? [];
    if (!own.some((one) => one.mark === failure.mark)) marks.set(entry.job, [...own, failure]);
  }
  earlier = runs
    .map((view) => ({
      run: view.run,
      mode: view.started?.mode ?? null,
      started: view.started?.ts ?? view.pulses[0]?.queued?.ts ?? null,
      version: view.started?.version ?? null,
      pulses: view.pulses.filter((pulse) => !live.has(pulse.id)).map((pulse) => pastPulse(pulse, marks.get(pulse.id) ?? [])),
    }))
    .filter((run) => run.pulses.length > 0)
    .slice(0, EARLIER_RUNS);
  emit("earlier", earlier);
}

/** A pulse of an earlier session, as its card says it: what it was, how it ended, how long it ran, what it cost, and the ***plain it worked on. */
function pastPulse(view, failed) {
  const { queued, started, finished } = view;
  return {
    id: view.id,
    run: view.run,
    kind: queued?.jobKind ?? "regenerate",
    summary: queued?.summary ?? view.id,
    module: queued?.module ?? null,
    pulse: queued?.pulse ?? null,
    title: queued?.title ?? null,
    // Never ended: its run stopped - quit, killed - while it ran, or before it started.
    status: finished?.status ?? (started !== undefined ? "unended" : "unstarted"),
    landed: finished?.landed ?? null,
    stoppedBy: finished?.stoppedBy ?? null,
    ms: finished?.ms ?? null,
    usage: finished?.usage ?? null,
    error: finished?.error ?? null,
    failures: failed,
    queued: queued?.ts ?? null,
    // The ***plain it regenerated, as last steered, from the ledger's job.diff - none for a pulse recorded before it.
    diff: view.diff?.diff ?? null,
    diffWhere: view.diff?.where ?? null,
    // The functional specs it covered, by what it did to each, as it was queued - none for a pulse that is not one.
    cases: queued?.cases ?? null,
  };
}

function earlierPulses() {
  return earlier;
}

/**
 * The project's files change under the window too - turri edits the specs from the chat, a pulse writes code - and the
 * window is told. A .plain file comes with its text and what it now says; a save of the window's own comes back the
 * same way, and is known by its text. Any other change is only where it was, for the tree to list that folder again.
 * A module's history moving - a pulse landing, its code deleted to regenerate it from scratch - changes what each spec
 * has built and conformance tested, though no spec changed: every spec is sent again, with what it has now.
 */
function watchSpecs() {
  const pending = new Map();
  const changed = new Set();
  let filesTimer;
  let historyTimer;
  watch(projectDir, { recursive: true }, (_type, name) => {
    if (name === null) return;
    const parts = name.split(sep);
    if (shapesGraph(parts)) forgetGraph();
    if (parts[0] === project.MODULES_DIR && parts.includes(".plaingit") && (parts.at(-1) === "HEAD" || parts.includes("refs"))) {
      clearTimeout(historyTimer);
      historyTimer = setTimeout(readStanding, 300);
    }
    if (!parts.some((part) => UNLISTED.has(part))) {
      changed.add(join(projectDir, name));
      clearTimeout(filesTimer);
      filesTimer = setTimeout(() => {
        emit("files", { paths: [...changed] });
        changed.clear();
      }, 250);
    }
    if (!name.endsWith(".plain")) return;
    const file = join(projectDir, name);
    // An editor writes a file in more than one step: it is read once they have settled - and only one of the project's
    // modules and test plain files, as turri reads them. One new is known once turri says the files changed (`files`).
    clearTimeout(pending.get(file));
    pending.set(
      file,
      setTimeout(() => {
        pending.delete(file);
        if (!existsSync(file) || !isProjectPlain(file)) return;
        emit("spec", { file, text: readFileSync(file, "utf8"), spec: describePlain(file) });
        // What it changed of how the modules stand - its own, and every module above it - follows.
        readStanding();
      }, 150),
    );
  });
}

// ---------- the project's files ----------

/** What the tree leaves out: version control's own, installed packages and caches nobody reads. */
const UNLISTED = new Set([".git", ".plaingit", "node_modules", ".venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".DS_Store"]);
/** A file larger than this is offered to open elsewhere, not read into the window. */
const READABLE_SIZE = 1024 * 1024;

/** A path the window names, held to the project: nothing outside it is listed, read or written. */
function inProject(path) {
  const full = resolve(projectDir, path);
  if (full !== projectDir && !full.startsWith(projectDir + sep)) throw new Error(`Not in the project: ${path}`);
  return full;
}

/**
 * What the tree shows: the project's ***plain - its .plain files and the templates of its own they import - and the
 * resources they link, as turri's graph has them, and nothing else: no config, no test scripts, nothing turri keeps
 * for itself. On a turri without the graph, the .plain files alone; without linked resources in it, no resources. In
 * debug mode, every file of the project instead (listFiles). By the graph as last read, unless one is given.
 */
function shownInTree(graph = graphSoon()) {
  const known = filesNow();
  const files = new Set([...known.modules, ...known.imports, ...known.testPlainFiles.map((each) => each.path)]);
  const ours = (file) => file !== null && file !== undefined && file.startsWith(projectDir + sep) && !relative(projectDir, file).split(sep).includes(project.MODULES_DIR);
  if (graph !== undefined) {
    for (const module of graph.modules) if (ours(module.file) && existsSync(module.file)) files.add(module.file);
    for (const item of graph.items) for (const resource of item.resources ?? []) if (ours(resource.file) && existsSync(resource.file)) files.add(resource.file);
  }
  return files;
}

/**
 * Whether turri keeps what it writes for debugging the project - debug:, or TURRI_DEBUG over it: the tree then shows
 * every file, the code turri built and what it keeps for itself with them. A turri without a debug mode never does.
 */
const debugging = () => project.debugMode(projectDir);

/**
 * One folder of the project, folders first: the tree lists a folder when it is opened - only what it shows of it, and
 * the folders on the way to that, or, debugging, all of it but what UNLISTED names. Null for one not there (any more).
 */
function listFiles({ dir }) {
  const at = inProject(dir ?? projectDir);
  if (!existsSync(at) || !statSync(at).isDirectory()) return null;
  const shown = debugging() ? undefined : [...shownInTree()];
  const wanted = (path, isDir) => shown === undefined || (isDir ? shown.some((file) => file.startsWith(path + sep)) : shown.includes(path));
  const entries = readdirSync(at, { withFileTypes: true })
    .filter((entry) => !UNLISTED.has(entry.name) && (entry.isDirectory() || entry.isFile()) && wanted(join(at, entry.name), entry.isDirectory()))
    .map((entry) => ({ name: entry.name, path: join(at, entry.name), dir: entry.isDirectory() }));
  return entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

/** Every file the tree shows, relative to the project and sorted: what tab completes in the chat. */
function treeFiles() {
  return [...shownInTree()].map((file) => relative(projectDir, file).split(sep).join("/")).sort((a, b) => a.localeCompare(b));
}

/** A file's text - or, for one that is not text or too large to read here, why not. */
function readFile({ file }) {
  const full = inProject(file);
  const { size } = statSync(full);
  if (size > READABLE_SIZE) return { file: full, text: null, reason: "large", size };
  const bytes = readFileSync(full);
  if (bytes.subarray(0, 8000).includes(0)) return { file: full, text: null, reason: "binary", size };
  return { file: full, text: bytes.toString("utf8"), size };
}

function writeFile({ file, text }) {
  writeFileSync(inProject(file), text);
  return true;
}

// ---------- the standard library, and what the ***plain links ----------

// What of the ***plain the window has from turri's graph: whether the project's ***plain links resources the tree lists
// beside it - known from any item, and a project with none links none.
const offers = () => ({ resources: graphSoon()?.items[0]?.resources !== undefined });

/** The standard library's import names, to tell a link to one of its templates from a module of the project's. */
const stdlibNames = () => new Set(plain.stdlibTemplates().map((template) => template.name));

/**
 * What a .plain file of the project builds on, and what builds on it, as saved, for the window to go between them: the
 * modules it imports and requires - each with its file, and whether it is the standard library's - and the project's
 * .plain files that require it or import it, by their paths in the project. All of it from turri's graph.
 */
function plainLinks({ file }) {
  const full = inProject(file);
  // The graph still being read: none yet - the window asks again once it is there.
  const graph = graphSoon();
  const node = graph?.modules.find((module) => module.file === full);
  if (node === undefined) return { imports: [], requires: [], requiredBy: [], importedBy: [] };
  const stdlib = stdlibNames();
  const down = (link) => ({ ...link, stdlib: stdlib.has(link.name) });
  const up = (link) => ({ name: relative(projectDir, link.file), file: link.file });
  return { imports: node.imports.map(down), requires: node.requires.map(down), requiredBy: node.requiredBy.map(up), importedBy: node.importedBy.map(up) };
}

/**
 * Every concept the project's ***plain can name, for the chat to offer as it is typed and colour where it is said - as
 * turri reads them (conceptsOf), for each .plain of the project, each once. None on a turri without them.
 */
function concepts() {
  if (derived.concepts !== undefined) return derived.concepts;
  const seen = new Map();
  for (const file of plainFiles())
    for (const { concept, definition, module } of plain.conceptsOf(file)) if (!seen.has(concept)) seen.set(concept, { name: concept, about: definition, from: module ?? "***plain" });
  return (derived.concepts = [...seen.values()]);
}

/** The item of a .plain file a line of it is in, from turri's graph - the last to start at or before it - or undefined. */
function itemAt(graph, file, line) {
  let found;
  for (const item of graph.items) if (item.file === file && item.line <= line && (found === undefined || item.line > found.line)) found = item;
  return found;
}

/** An item's first line, in parts - each concept in it one of its own, as turri finds them - for the window to colour. */
function excerpt(text) {
  const line = text.split("\n")[0].trim();
  const parts = [];
  let at = 0;
  for (const { concept, start, end } of plain.findConcepts(line)) {
    if (start > at) parts.push({ text: line.slice(at, start) });
    parts.push({ text: concept, concept: true });
    at = end;
  }
  if (at < line.length) parts.push({ text: line.slice(at) });
  return parts;
}

/**
 * Where a concept is defined, for the window to open it there, from turri's graph: the .plain file and the line its
 * definition starts on, and the module - the standard library's or the project's. Said on a line of a .plain - ⌘-clicked
 * there - the definition that item names, as its module sees it, or, where it defines it, the item and every item that
 * uses it (`uses`), by its file's path in the project or its template's name. Said in the
 * chat, of several, the one in the file open now, then the project's own. `{ plain: true }` for one of ***plain's own;
 * null for one defined nowhere.
 */
function conceptDefinition({ concept, file, line }) {
  const graph = graphNow();
  const nodes = graph.concepts.filter((node) => node.concept === concept);
  const items = new Map(graph.items.map((item) => [item.id, item]));
  const stdlib = stdlibNames();
  const where = (item) => ({ file: item.file, line: item.line, module: item.module, stdlib: stdlib.has(item.module) });
  if (file !== undefined && line !== undefined) {
    const item = itemAt(graph, inProject(file), line);
    // ⌘-clicked where it is defined: where it is used, each with its first line.
    if (item?.defines.includes(concept)) {
      const usedBy = graph.concepts.find((node) => node.concept === concept && node.definition === item.id)?.usedBy ?? [];
      const uses = usedBy.filter((id) => id !== item.id && items.has(id)).map((id) => items.get(id));
      return { ...where(item), uses: uses.map((use) => ({ ...where(use), name: stdlib.has(use.module) ? use.module : relative(projectDir, use.file), text: excerpt(use.text) })) };
    }
    const definition = item?.uses.find((use) => use.concept === concept)?.definition;
    if (definition != null && items.has(definition)) return where(items.get(definition));
  }
  const defined = nodes.flatMap((node) => (node.definition !== null && items.has(node.definition) ? [items.get(node.definition)] : []));
  if (defined.length === 0) return nodes.length > 0 ? { plain: true } : null;
  // Said in a test plain file: its scenarios name the concepts of the module they are of, as that module sees them.
  const tests = file !== undefined ? graph.testPlainFiles.find((each) => each.file === inProject(file)) : undefined;
  const from = tests?.item !== undefined && tests.item !== null ? plain.conceptsOf(tests.item.slice(0, tests.item.lastIndexOf(":"))).find((each) => each.concept === concept) : undefined;
  if (from !== undefined) return from.module === null ? { plain: true } : where(defined.find((each) => each.module === from.module) ?? defined[0]);
  const open = looking.file !== null ? resolve(projectDir, looking.file) : null;
  return where(defined.find((each) => each.file === open) ?? defined.find((each) => !stdlib.has(each.module)) ?? defined[0]);
}

/**
 * The file a linked resource of a .plain names - the `index`th link on its `line`, ⌘-clicked there - as turri's graph
 * resolves it: `{ file }`, or `{ missing }` with its target when it is not there. Null on a turri whose graph does not
 * give an item's resources.
 */
function linkedResource({ file, line, index }) {
  const graph = graphNow();
  const item = itemAt(graph, inProject(file), line);
  if (item?.resources === undefined) return null;
  const resource = item.resources.filter((each) => each.line === line)[index];
  if (resource === undefined) return null;
  return resource.file !== null ? { file: resource.file } : { missing: resource.target };
}

/** The concept being typed at the end of what is before the caret - `:Us` - and where it starts, as turri reads it; or null. */
function conceptBeingTyped({ text }) {
  const typing = plain.conceptBeingTyped(text);
  return typing === undefined ? null : { typed: typing.typed, from: typing.start };
}

/**
 * turri's standard library, to read in the stdlib view: every template as turri lists it - its import name, kind, what
 * it is, what it imports, its conformance template or its stack, and its text - and which of the project's .plain files
 * import each, from turri's graph.
 */
function stdlib() {
  const graph = graphNow();
  const ours = graph.modules.filter((module) => !relative(projectDir, module.file).startsWith(".."));
  return plain.stdlibTemplates().map(({ name, kind, description, imports, conformance, text, tests }) => ({
    name,
    kind,
    description,
    imports,
    stack: plain.isStack({ name }),
    ...(conformance !== undefined ? { conformance } : {}),
    ...(tests !== undefined ? { tests } : {}),
    usedBy: ours.filter((module) => module.imports.some((link) => link.name === name)).map((module) => ({ file: module.file, rel: relative(projectDir, module.file) })),
    text,
  }));
}

/** The standard library's kinds, in turri's order, each titled as the window shows it. */
const stdlibKinds = () => plain.STDLIB_KINDS.map(({ kind, title }) => ({ kind, title: title.toLowerCase() }));

// ---------- a new project ----------

// ---------- Amazon Bedrock's models ----------

// On Bedrock a new project can run on any pair of pi's catalogue: whose models, where they run, and which two. turri says
// each - the makers and their geographies, each geography's models, the pair to offer, the AWS region it needs - and
// writes the config with the pair given.

let catalogue;
const catalogueNow = async () => (catalogue ??= await models.piModelCatalogue());

/**
 * Bedrock as the window offers it: each maker - Anthropic's and OpenAI's first - with the geographies its chat models run
 * in, and in each its models, the strongest first, the pair offered, and the AWS region to call it in when it needs one.
 */
async function bedrockOffer() {
  const known = await catalogueNow();
  return models.bedrockMakers(known).map(({ maker, label, regions }) => ({
    maker,
    label,
    regions: regions.map((region) => ({
      region,
      inRegion: region === models.BEDROCK_IN_REGION,
      awsRegion: models.bedrockNeedsAwsRegion(region) ? models.bedrockAwsRegion(region) : null,
      models: strongestFirst(models.bedrockModelsIn(known, { maker, region }).map((model) => modelView(model.id, model))),
      pair: models.bedrockDefaultModels(known, { maker, region }) ?? null,
    })),
  }));
}

/** A model as the window lists it: "Grok 4.7 (Global)" without where it runs, which the geography chosen says. */
function modelView(id, model) {
  return { id: `amazon-bedrock/${id}`, name: model.name.replace(/\s*\([^)]*\)$/, ""), reasoning: model.reasoning === true, cost: (model.cost?.input ?? 0) + (model.cost?.output ?? 0) };
}

/** The strongest - the dearest, and of one price the newest - first. */
const strongestFirst = (offered) => offered.sort((a, b) => b.cost - a.cost || b.id.localeCompare(a.id, undefined, { numeric: true }));

/**
 * turri's vendors and the two models each gives - and Bedrock's offer - for the window to choose from. Not its Claude
 * subscription, which the app leaves out (auth.mjs).
 */
async function vendors() {
  return {
    vendors: Object.entries(models.VENDORS).filter(([id]) => id !== CLAUDE_CODE).map(([id, preset]) => ({ id, label: preset.label, harness: preset.harness, coding: preset.coding })),
    bedrockDefault: models.BEDROCK_DEFAULT,
    bedrock: await bedrockOffer(),
  };
}

/**
 * A new project's config.turri.yaml, as `turri init-config` writes it, with the chosen vendor's models - on Bedrock, the
 * maker, the geography and the two models picked there. A model turri refuses writes nothing, and says why. What turri
 * says of it is kept up to its terminal advice - how to sign in (keys to export, /login) and the commands to run next -
 * which a window has no use for: it signs in in its own sheet.
 */
async function initConfig({ dir, vendor, bedrock, models: pair }) {
  if (vendor === CLAUDE_CODE) throw new Error("A Claude subscription is not offered here: choose Anthropic, with an API key.");
  const onBedrock = vendor === "amazon-bedrock";
  const done = await project.initConfig(dir, { vendor, ...(onBedrock ? { bedrock, ...(pair !== undefined ? { models: pair } : {}) } : {}), catalogue: await catalogueNow() });
  if (!done.written) throw new Error(done.message.trim());
  const lines = done.message.split("\n");
  const advice = lines.findIndex((line) => /^Sign in to /.test(line.trim()) || line.trim() === "Then");
  return { message: (advice === -1 ? lines : lines.slice(0, advice)).join("\n").trim() };
}

/**
 * A chat's question for the person, put in the window; answered through `answer`. `turri`: one of turri's own - ask_user,
 * a skill's interview, a review gate's - which ctrl+c declines; the rest are pi's dialogs, which ctrl+c dismisses. Its
 * `signal` says it is over unanswered - declined, its turn stopped, pi done with it: put away in the window.
 */
function ask(chat, question, { turri: ofTurri = false, signal } = {}) {
  const id = ++nextQuestion;
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(undefined);
    const asked = { id, ...question };
    questions.set(id, { chat, asked, resolve, turri: ofTurri });
    emit("chat:ask", { chat, data: asked });
    signal?.addEventListener("abort", () => putAway(id), { once: true });
  });
}

/** A question over unanswered: its promise settled, and its card taken from the window. */
function putAway(id) {
  const question = questions.get(id);
  if (question === undefined) return;
  questions.delete(id);
  question.resolve(undefined);
  emit("chat:unask", { chat: question.chat, data: { id } });
}

/**
 * ctrl+c at a question, as turri's terminal has it: one of turri's declined - however many in a row, the turn going on;
 * one of pi's dialogs dismissed, as pi's terminal closes it.
 */
async function declineQuestion({ id }) {
  const question = questions.get(id);
  if (question === undefined) return "missing";
  if (!question.turri) {
    putAway(id);
    return "dismissed";
  }
  await session.decline(question.chat);
  // Over, whether or not turri's signal has said so yet.
  putAway(id);
  return "declined";
}

/**
 * One of turri's browser or terminal tools, asked of the window's preview - the main process drives its browser pane
 * and its terminal - and its answer.
 */
const askPane = (pane) => (action, params) => {
  const id = ++nextPaneCall;
  return new Promise((resolve, reject) => {
    paneCalls.set(id, { resolve, reject });
    process.send?.({ [pane]: action, id, params });
  });
};
const browser = askPane("browser");
const terminal = askPane("terminal");

function answer({ id, value }) {
  questions.get(id)?.resolve(value ?? undefined);
  questions.delete(id);
  return true;
}

function summary() {
  const config = project.readProjectConfig(projectDir);
  const chosen = models.projectModels(config);
  return {
    dir: projectDir,
    name: basename(projectDir),
    hasConfig: project.hasProjectConfig(projectDir),
    settings: {
      "harness-model": models.modelSpec(chosen.harness) ?? null,
      "coding-model": models.modelSpec(chosen.coding) ?? null,
      review: config.review === true,
      "parallel-jobs": config.parallelJobs ?? project.defaultParallelJobs(),
      // What a codebase that requires no other module starts from: none, and it starts empty.
      "base-folder": config.baseFolder ?? null,
      // As turri has it - TURRI_DEBUG over the file's.
      debug: project.debugMode(projectDir),
    },
    offers: offers(),
    // Each module as last read - or, not read yet, only its file: what it says follows, and how it stands.
    specs: inBuildOrder(plainFiles()).map((file) => known.get(file) ?? unread(file)),
    testPlainFiles: graphSoon() !== undefined ? testPlainFiles() : [],
    configLines: configLines(),
    // The modules' test folders, by their paths in the project: a pulse's ***plain diff tells a test plain file by them.
    testDirs: testDirsOf(plainFiles()).map((dir) => relative(projectDir, dir)),
  };
}

/** The files that make the project, as turri reads them (`/project`'s projectFiles): modules, import modules, test plain files, config files. */
const filesNow = () => project.projectFiles(projectDir);

/**
 * Every module of the project, as turri reads them: the .plain files in its folder, the one config.turri.yaml's module:
 * names, and every module their requires chains reach - what standing, the build order and the sentinel read.
 */
const plainFiles = () => filesNow().modules;

/** Modules in the order they are built - each after every module it requires, as turri orders them - or, when it cannot, as found. */
function inBuildOrder(files) {
  try {
    return plain.requiresOrder(projectDir, { files });
  } catch {
    return files;
  }
}

/** The test folders of these modules, as turri has them (testDirOf) - each module's, its own config's or the project's. */
const testDirsOf = (modules) => [...new Set(modules.map((file) => project.testDirOf(file)))];

/** Whether a .plain file of the project is a test plain file, as turri reads them, and not a module. */
const isTestPlainFile = (file) => filesNow().testPlainFiles.some((each) => each.path === file);

/** Whether a .plain file is one of the project's own - a module or a test plain file - as turri reads them. */
const isProjectPlain = (file) => {
  const known = filesNow();
  return known.modules.includes(file) || known.testPlainFiles.some((each) => each.path === file);
};

/**
 * The project's test plain files, as turri's graph binds them: each the scenarios of one functional spec - its module,
 * func-id and the module's file, with the line of its # <func-id> heading there - or, one out of place or binding to
 * none, what is wrong with it.
 */
function testPlainFiles() {
  const graph = graphNow();
  const fileOf = new Map(graph.modules.map((module) => [module.module, module.file]));
  return (graph.testPlainFiles ?? []).map(({ file, module, funcId, item, conformance, acceptance, error }) => {
    const at = item?.lastIndexOf(":") ?? -1;
    return {
      file,
      rel: relative(projectDir, file),
      module,
      funcId,
      moduleFile: at > 0 ? item.slice(0, at) : (fileOf.get(module) ?? null),
      line: at > 0 ? Number(item.slice(at + 1)) : null,
      conformance: conformance ?? [],
      acceptance: acceptance ?? [],
      ...(error !== undefined ? { error } : {}),
    };
  });
}

/** A test plain file as the window's ***plain view takes a .plain: whether turri reads it, and what is wrong if not. */
function describeTestPlainFile(file) {
  const found = testPlainFiles().find((each) => each.file === file);
  const error = found === undefined ? "turri reads no test plain file here" : found.error;
  return { file, rel: relative(projectDir, file), ok: error === undefined, module: found?.module ?? "", requires: [], functionalSpecs: [], ...(error !== undefined ? { error } : {}) };
}

/** A .plain file of the project as the window takes it: a module, or a test plain file. */
const describePlain = (file) => (isTestPlainFile(file) ? describeTestPlainFile(file) : describeSpec(file));

/**
 * A module as the window shows it: what it says, read now, with how it stands - built, conformance tested, drifted - as
 * last read (knownAs). Kept as the module last read.
 */
function describeSpec(file) {
  return remember(knownAs(said(projectDir, file, graphNow())));
}

/**
 * What a module says, with how it stood when last read: the same functional specs as they were, one new not built -
 * and, nothing read yet of how it stands, none built and `unread`: that follows, as `standing` events.
 */
function knownAs(spec) {
  const was = known.get(spec.file);
  if (!spec.ok) return spec;
  if (was === undefined || !was.ok || was.unread) return { ...spec, unread: true };
  const before = new Map(was.functionalSpecs.map((entry) => [entry.funcId, entry]));
  return {
    ...spec,
    built: was.built,
    drifted: was.drifted,
    conformanceTested: was.conformanceTested,
    ...(was.baseFolder !== undefined ? { baseFolder: was.baseFolder } : {}),
    functionalSpecs: spec.functionalSpecs.map((entry) => ({ ...entry, built: before.get(entry.funcId)?.built === true, conformed: before.get(entry.funcId)?.conformed === true })),
  };
}

/** A module before anything of it is read: its file alone, nothing of what it says or how it stands. */
const unread = (file) => ({ file, rel: relative(projectDir, file), ok: true, module: basename(file, ".plain"), requires: [], functionalSpecs: [], unread: true });

// ---------- reading the modules ----------

/** Each module as last read, by its file: what the window is sent of it, until it is read again. */
const known = new Map();
const remember = (spec) => (known.set(spec.file, spec), spec);
let reader;
/** The read under way, and whether another is wanted once it is done: a change while one runs is read after it. */
let reading = null;
let readAgain = false;
let reads = 0;

/**
 * Every module read again - turri's graph of the project, what each module says, how each stands: built, conformance
 * tested, drifted - in a thread of its own (describe-worker.mjs), and each sent to the window as it is known: the
 * graph, which the engine keeps; what a module says, with how it stood (`standing`), then how it stands (`standing`).
 * A module changed changes how every module above it stands, and a pulse that lands changes them all. One read at a
 * time; asked meanwhile, it reads once more after.
 */
function readStanding() {
  if (reading !== null) return void (readAgain = true);
  reading = ++reads;
  const files = plainFiles();
  if (reader === undefined) {
    try {
      reader = new Worker(new URL("./describe-worker.mjs", import.meta.url), { workerData: { projectDir } });
      reader.unref();
      reader.on("message", heardStanding);
      reader.on("error", (error) => {
        emit("log", { level: "error", text: `Reading the modules: ${error instanceof Error ? error.message : String(error)}` });
        reader = null;
        graphComing = false;
        if (reading !== null) (reading = null, readStanding());
      });
    } catch (error) {
      emit("log", { level: "error", text: `Reading the modules: ${error instanceof Error ? error.message : String(error)}` });
      reader = null;
    }
  }
  if (reader !== null) {
    // Its graph taken as the engine's own, unless a file changes meanwhile.
    graphComing = derived.graph === undefined;
    askedOf = graphs;
    return reader.postMessage({ run: reading, files });
  }
  // No thread for it: read here, a module at a time, the window's calls answered between them.
  const run = reading;
  const left = [...files];
  const next = () => {
    const file = left.shift();
    if (file === undefined) return heardStanding({ run, done: true });
    heardStanding({ run, spec: standingOf(projectDir, file, graphNow()) });
    setImmediate(next);
  };
  setImmediate(next);
}

function heardStanding({ run, graph, said: told, spec, done, error, log }) {
  if (log !== undefined) return emit("log", log);
  if (graph !== undefined && graphComing && askedOf === graphs) {
    derived.graph = graph;
    graphComing = false;
    emit("graph", null);
  }
  if (told !== undefined) emit("standing", remember(knownAs(told)));
  if (spec !== undefined) emit("standing", remember(spec));
  if (done && run === reading) {
    if (error !== undefined) emit("log", { level: "error", text: `Reading the modules: ${error}` });
    reading = null;
    graphComing = false;
    if (readAgain) (readAgain = false, readStanding());
  }
}

// ---------- turri's graph of the project ----------

/** What is read of the whole project's ***plain - turri's graph, the concepts - kept until a file it could read changes. */
let derived = {};
/** How many times it has been let go: a graph read before the last time is of files as they were. */
let graphs = 0;
let askedOf = -1;
/** Whether the read under way is to bring the graph: until it does, what wants it does without (graphSoon). */
let graphComing = false;
const forgetGraph = () => ((derived = {}), graphs++, (graphComing = false));
const graphNow = () => (derived.graph ??= plain.plainGraph(projectDir));
/** The graph, or - while the read under way brings it - none yet: what shows it is told once it is there (`graph`). */
const graphSoon = () => derived.graph ?? (graphComing ? undefined : graphNow());

/**
 * Whether a change could change the graph: anything of the project's but version control's own, installed packages,
 * what turri keeps for itself, and the code turri builds - a .plain file anywhere does.
 */
function shapesGraph(parts) {
  if (parts.at(-1)?.endsWith(".plain")) return true;
  if (parts[0] === ".turri" || parts[0] === project.MODULES_DIR) return false;
  return !parts.some((part) => UNLISTED.has(part));
}

function readSpec({ file }) {
  return { file, text: readFileSync(file, "utf8") };
}

function writeSpec({ file, text }) {
  writeFileSync(file, text);
  forgetGraph();
  // Saved, it is not asked for: turri's loop sees the change at its next look - a pulse ending, Regenerate - as it sees
  // one written anywhere, a person's halt and a look ahead's plan held through it. Regenerate What Changed asks for it.
  return describePlain(file);
}

/**
 * The spec's lines as turri's own ***plain grammar colours them - the same roles the TUI uses. In the front matter,
 * what has no role of its own reads as `meta` and its fences as `bullet`: its modules - imported, required, or a test
 * plain file's - and its concepts keep theirs, and a test plain file's func-id is a `func-ref`, a link to it.
 */
function highlightSpec({ text }) {
  return plain.highlightLines(text.split("\n")).map((tokens) => tokens.map((token) => ({ text: token.text, role: roleOf(token) })));
}

function roleOf({ text, scopes }) {
  const role = plain.roleOf(scopes) ?? null;
  if (!scopes.includes("meta.frontmatter.plain")) return role;
  if (text === "---") return "bullet";
  // A test plain file's: the module its scenarios are of, and the functional spec's func-id - each a link, ⌘-clicked.
  if (role === "id") return "func-ref";
  return role === "keyword" || role === "concept" || role === "module" ? role : "meta";
}

// ---------- the work ----------

/**
 * The work as the pulses view shows it, as turri's session has it: each codebase - a module looked ahead at marked so,
 * waiting for Regenerate to start its plan (`lookedAhead`) - this session's pulses, and those planned.
 */
function statusNow() {
  const work = turriNow()?.work.status();
  return { modules: work?.modules ?? [], jobs: (work?.jobs ?? []).map(jobView), planned: (work?.planned ?? []).map(jobView) };
}

/** A job as the app shows it: everything but its agents' transcript, which the window does not show. */
function jobView(job) {
  const { transcript, tail, details, ...rest } = job;
  return { ...rest, specGaps: details?.specGaps ?? [], failures: failures.get(job.id) ?? [] };
}

const lastSent = new Map();
function jobChanged(job, now = false) {
  // A job reports many times a second while its agent streams: the window gets it at most five times a second.
  const at = Date.now();
  if (!now && at - (lastSent.get(job.id) ?? 0) < 200) return;
  lastSent.set(job.id, at);
  emit("job", jobView(job));
}

// The buttons ask the session's work (work.regenerate, work.conform), on its one loop - as the chat's own tools do - in
// the chat shown: its box there, the chat told as the run ends, a start over asked there.

/**
 * A run of work a button asked for, started in the background - planning takes the planner's time, and the window goes
 * on meanwhile: the chat shown has the button's box, says turri is at work until the plan is made, then the plan in
 * turri's words, or why nothing was started. A refusal is told the window too, with its code - a config that does not
 * parse (`config-invalid`) brings that problem up. `onSteps`: what to do instead when conform finds a step of adding tests
 * still to take (`testing-steps`).
 */
function startWork(kind, request, box, onSteps) {
  const chat = chatOf();
  chat.box(box);
  const work = turriNow().work;
  const asked = kind === "regenerate" ? work.regenerate({ ...request, chat: chat.id, startOver: "ask" }) : work.conform({ ...request, chat: chat.id, startOver: "ask" });
  asked.then(
    ({ planned, done }) => {
      chat.worked({ text: project.describeModules(planned), level: "info" });
      emit("status", statusNow());
      // How it ends is the session's to tell: the chat named, and each pulse's end.
      done.catch(() => {});
    },
    (error) => {
      const text = error instanceof Error ? error.message : String(error);
      if (core.isTurriError(error, "testing-steps") && onSteps !== undefined) return (chat.worked({}), onSteps(chat, error));
      chat.worked({ text, level: "error" });
      emit("refused", { kind, code: core.isTurriError(error) ? error.code : null, text });
    },
  );
}

/**
 * Regenerate, as the window chose it: what changed, named functional specs again, or from scratch - its whole chain too -
 * on the session's work (`work.regenerate`).
 */
function regenerate({ file, funcIds, scratch, chain }) {
  const plainFile = inProject(file);
  const module = basename(plainFile, ".plain");
  const named = (funcIds ?? []).map((funcId) => `${module}:${funcId}`);
  startWork(
    "regenerate",
    { plainFile, ...(scratch ? { fromScratch: chain ? "chain" : "module" } : named.length > 0 ? { funcIds: named } : {}) },
    scratch
      ? {
          kind: "regenerate",
          title: chain ? `${module} and its whole chain, from scratch` : `${module}, from scratch`,
          detail: chain ? "the code of every module in its chain deleted, and all of it regenerated from the bottom" : "its code deleted, and all of it regenerated",
          working: chain ? "deleting the chain's code, then planning its regeneration" : "deleting the code, then planning its regeneration",
        }
      : { kind: "regenerate", title: named.length > 0 ? named.join(", ") : `${module}, what changed`, working: "planning the regeneration" },
  );
  return true;
}

/** Whether turri reads a config file of the project's as one that does not parse - none of it applies. */
const configBroken = () => configLines().some((line) => line.kind === "broken");

/**
 * Conformance tests written and run: the functional specs named, or the module's - or, from scratch, the tests folder
 * where the module's code lives taken out and written again, its whole chain's too, the code untouched - on the session's
 * work (`work.conform`). Off for the module, they are turned on first - asking for them is the person's yes - but never
 * in a config turri cannot parse, which it refuses anyway. Functional specs named and from scratch together turri
 * refuses: never sent.
 */
function conform({ file, funcIds, scratch, chain }) {
  const plainFile = inProject(file);
  const module = basename(plainFile, ".plain");
  if (scratch && funcIds?.length) throw new Error("Name functional specs or write the tests again from scratch, not both: from scratch writes every one of them again.");
  const turningOn = conformanceTestsOn(plainFile) || configBroken() ? undefined : "conformance tests are off: turned on first";
  if (turningOn !== undefined) turriNow().settings.turnOnConformanceTests(plainFile);
  const named = (funcIds ?? []).map((funcId) => `${module}:${funcId}`);
  const box = scratch
    ? {
        kind: "conform",
        title: chain ? `${module} and its whole chain, from scratch` : `${module}, from scratch`,
        detail: [turningOn, chain ? "the conformance tests of every module in its chain written again from nothing - the code untouched" : "its conformance tests deleted and written again - the code untouched"].filter(Boolean).join(" - "),
        working: chain ? "deleting the chain's conformance tests, then planning them again" : "deleting the conformance tests, then planning them again",
      }
    : { kind: "conform", title: named.length > 0 ? named.join(", ") : module, ...(turningOn !== undefined ? { detail: turningOn } : {}), working: "starting the conformance tests" };
  // A step of adding tests still to take - the test reqs, the conformance testing script, the scenarios: not an error, and
  // not the person's to take. Asking for the tests is their yes, so the chat is asked to take the steps, as /conform has it
  // take them - in turri's words of what is missing - and to write and run the tests once it has.
  const takeSteps = (chat, error) => {
    const { module: of, steps } = error.testingSteps;
    chat.act({
      kind: "conform",
      title: `${of}: ${steps.join(", then ")}`,
      detail: "what its conformance tests need first",
      prompt: `${error.message}\n\nTake these steps now, in that order and only what is missing - ${steps.join(", then ")} - asking nothing: my asking for the conformance tests is my yes. Then have them written and run.`,
    });
  };
  startWork("conform", { plainFile, ...(scratch ? { fromScratch: chain ? "chain" : "module" } : named.length > 0 ? { funcIds: named } : {}) }, box, takeSteps);
  return true;
}

/**
 * A failed pulse investigated, from its card: a chat of its own - beside the others, shown - asked to find out why it
 * failed, explain it and fix what needs fixing, with what the pulse said of it.
 */
async function investigate({ id, module, pulse, kind, why }) {
  const chat = await openChat();
  const which = [module, pulse !== undefined && pulse !== null ? `pulse ${pulse}` : null, kind, id].filter(Boolean).join(" · ");
  const said = typeof why === "string" && why.trim() !== "" ? `\n\nWhy it failed, as the pulse reported it:\n\n${why.trim()}` : "";
  chatOf(chat).act({ kind: "investigate", title: which, prompt: `Investigate the pulse that failed (${which}): find out why it failed, explain it to me, and fix what needs fixing so it can succeed.${said}` });
  return true;
}

/**
 * Functional specs checked by the sentinel in what is launched of a module - it launches nothing: with nothing of the
 * module launched, the check ends unchecked - as it checks a pulse: what it finds comes as notices and a conclusion. Each
 * by its module:func-id, of that module or one it is built on. `{ check }` once it is queued, or `{ refused }` and why.
 */
function sentinelCheck({ module, funcIds }) {
  return turriNow().sentinel.check({ module, funcIds });
}

/**
 * The window's view and the file open in it - or, in the preview, its browser or terminal - as the person moves about:
 * told to turri at its next turn.
 */
function look({ view, file, pane }) {
  // A file of the project by its path in it; a module of the standard library by its name, as it is.
  looking = { view, file: file ? (isAbsolute(file) ? relative(projectDir, file) || file : file) : null, pane: pane ?? null };
  return true;
}

/**
 * Something said in a chat. /new - pi's terminal's, which would go to the model as words here - opens a chat beside it,
 * as it does in turri's terminal.
 */
/** The images a message can carry, as the model takes them. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * A message said in a chat - with what is attached to it: its images, for the model to see, and other files by their
 * paths, below what was typed, for turri to read with its tools.
 */
async function sendChat({ chat, text, images = [], files = [] }) {
  if (/^\/new\s*$/.test(text.trim())) return (await openChat(), true);
  const seen = images.filter((image) => IMAGE_TYPES.has(image?.mimeType) && typeof image.data === "string").map(({ mimeType, data }) => ({ type: "image", mimeType, data }));
  const named = files.filter((file) => typeof file === "string" && isAbsolute(file));
  const said = named.length === 0 ? text : [text, named.map((file) => `Attached file: ${file}`).join("\n")].filter(Boolean).join("\n\n");
  chatOf(chat).send(said, seen);
  return true;
}

/**
 * What a button of the window's asks turri, in the person's place - its kind, what the chat shows of it, and the prompt
 * turri hears: in the chat shown, or the one named.
 */
function sendAction({ chat, action }) {
  const { kind, title, detail, prompt } = action ?? {};
  if (!ACTION_KINDS.has(kind) || typeof title !== "string" || title === "" || typeof prompt !== "string" || prompt === "" || (detail !== undefined && typeof detail !== "string")) throw new Error("Not a button's action.");
  chatOf(chat).act({ kind, title, detail, prompt });
  return true;
}

/** The stop button: what the chat is doing stopped, as ctrl+c and escape stop it (`interruptChat`). */
function abortChat({ chat }) {
  void session.stop(chatOf(chat).id);
  return true;
}

function commands() {
  return chatOf().commands();
}

/** Whether a module's functional specs are conformance tested: its own config's conformance-tests: over the project's, as turri reads it. */
const conformanceTestsOn = (file) => conformanceOf(file);

/**
 * Conformance tests turned on from the window - beside a module, or the settings' switch: written where the module's
 * value comes from, the chats' conform no longer refused (turri's turnOnConformanceTests). What it turns on is tested at once - turning them on is the
 * person's yes: each module that was off, its functional specs with scenarios whose code is built and not tested yet
 * sent to the chat as conform's words - unless `test` is false: a functional spec's conform turning them on, which tests
 * its own. Says the file written and what is being tested.
 */
async function turnOnConformance({ file, test = true } = {}) {
  const plainFile = typeof file === "string" && file !== "" ? inProject(file) : undefined;
  const modules = plainFiles();
  const before = new Set(modules.filter(conformanceTestsOn));
  const written = turriNow().settings.turnOnConformanceTests(plainFile);
  const testing = [];
  for (const module of test === false ? [] : modules) {
    if (before.has(module) || !conformanceTestsOn(module)) continue;
    // Which are built and not tested, read now.
    const spec = standingOf(projectDir, module, graphNow());
    const funcIds = spec.functionalSpecs.filter((each) => each.built && !each.conformed && each.scenarios.conformance.length + each.scenarios.acceptance.length > 0).map((each) => each.funcId);
    if (funcIds.length === 0) continue;
    conform({ file: module, funcIds });
    testing.push(...funcIds.map((funcId) => `${spec.module}:${funcId}`));
  }
  return { file: written, testing };
}

/**
 * What turri says of the project's config files now, a line each with its kind and file (the core's ConfigLine) - as its
 * banner says them, read again whenever the window asks, so a config set right is no longer said: `broken`, a file that
 * does not parse, none of which applies; `renamed`, a key turri renamed there itself - information; `old-beside-new`, an
 * old name left beside its new one; `unknown`, keys it does not read - a setting it no longer has, or one misspelt - in
 * turri's words. The app draws no banner: the window says them, by their kind.
 */
function configLines() {
  try {
    return project.configLines(projectDir).map(({ kind, file, text }) => ({ kind, file, text }));
  } catch (error) {
    emit("log", { level: "error", text: `the config could not be read: ${error instanceof Error ? error.message : String(error)}` });
    return [];
  }
}

/** A setting's value as the window shows it and /settings takes it back: a list by commas, the rest as written. */
const typedValue = (value) => (Array.isArray(value) ? value.join(", ") : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value));

/** A setting's value as config.turri.yaml has it, of its type - undefined for unset, or for one its kind cannot take. */
function settingNow(key) {
  try {
    return project.readSetting(projectDir, key);
  } catch {
    return undefined;
  }
}

/**
 * Every setting of the project's config.turri.yaml, as /settings knows it - what it does and takes, what it is
 * unset, when a change takes effect, what wins over it - with what the file has now, null for unset.
 */
function projectSettings() {
  const text = project.readConfigText(projectDir);
  const config = project.readProjectConfig(projectDir);
  return project.configSettings().map((setting) => {
    const value = settingNow(setting.key);
    return {
      // A model's setting as turri reads it - the model, and how hard it thinks - for the window never to take one apart
      // itself: a Bedrock model's id ends in its version, `:0`, which is no thinking level.
      ...(setting.kind === "model" ? { choice: modelChoiceOf(config, setting.key) } : {}),
      key: setting.key,
      about: setting.about,
      kind: setting.kind,
      unset: setting.unset,
      effect: project.EFFECT_TEXT[setting.effect],
      options: setting.options ?? [],
      value: value === undefined || value === null ? null : typedValue(value),
      over: project.overriddenBy(projectDir, text, setting),
    };
  });
}

/** A model setting's choice as turri read the config: harness-model's, coding-model's, judge-model's, or a role's under models. */
function modelChoiceOf(config, key) {
  const role = /^models\.([^.]+)$/.exec(key)?.[1];
  const choice = role !== undefined ? config.models?.[role] : config[key.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())];
  return choice?.model === undefined && choice?.thinking === undefined ? null : { model: choice.model ?? null, thinking: choice.thinking ?? null };
}

/**
 * What /settings offers for a setting's value, as typing it in the chat would - turri's own choices, never the
 * window's: `harness-model ` the models reachable here, `harness-model <model>:` how hard it can think, `review ` true or
 * false. Unset is left out: the window offers it in its own way.
 */
async function configChoices({ typed }) {
  if (session === undefined) return [];
  // A setting's values, whole - every model signed in to, not the forty a terminal's autocomplete shows; the settings
  // themselves as /settings completes them.
  const space = typed.indexOf(" ");
  // Never Claude Code's models: the app leaves the Claude subscription out (auth.mjs).
  if (space !== -1) return turriNow().settings.choices(typed.slice(0, space), typed.slice(space + 1)).filter((value) => !viaClaudeCode(value));
  const items = await chatOf().completions("settings", typed);
  return items.map((item) => item.value.slice(item.value.indexOf(" ") + 1)).filter((value) => value !== "unset" && !viaClaudeCode(value));
}

/**
 * A chat as the window draws it: what was said in it and what waits to be heard, its model, how full it is, what it asks
 * now, and the sentinel's notices open in it.
 */
function chatHistory({ chat }) {
  const shown = chatOf(chat);
  const asking = [...questions.values()].filter((question) => question.chat === shown.id).map((question) => question.asked);
  const open = turriNow().notices.list().filter((notice) => notice.chat === shown.id);
  return { messages: shown.history(), queued: shown.queued(), model: shown.model(), unreachable: shown.unreachable(), stats: shown.stats(), questions: asking, notices: open };
}

/** The sentinel's notices open now, each in the chat it names. */
function notices() {
  return turriNow().notices.list();
}

/**
 * A notice answered from its card: one of its actions (`{ action }`, by its index), the person's own words (`{ steer }`)
 * - the chat it is in started on it - or dismissed. turri's `done`, `dismissed`, `over` or `missing`.
 */
async function answerNotice({ id, answer }) {
  return session.answerNotice(id, answer);
}

// ---------- what each reply changed of the ***plain ----------

/** The project's checkpoints (engine/checkpoints.mjs): none without git, or with no place for them. */
let store = null;
/** Said once in the log: a checkpoint could not be taken - no git, say - and the reply shows no changes. */
let storeFailed = false;

/**
 * A chat's replies, as each begins and ends - from its first word to the chat settling: a checkpoint of the project at
 * each, and the files of its ***plain - the .plain files, the templates they import, the resources they link, as the
 * tree has them at either end - that changed between the two. Whatever else changed meanwhile - the code a pulse wrote, a
 * test script - is left out; a reply that changed none of it has none.
 */
const replies = {
  /**
   * The project now, as a reply begins or ends: taken in the order asked for, one after another - a reply's end before
   * the next one's beginning, however long each takes.
   */
  checkpoint: async () => {
    if (store === null) return null;
    try {
      return { commit: await store.take(), plain: plainNow() };
    } catch (error) {
      return lostStore(error);
    }
  },
  /** What changed of the ***plain from one checkpoint to another: null for nothing. */
  changes: async (from, to) => {
    if (store === null || from === null || to === null) return null;
    try {
      const ours = new Set([...from.plain, ...to.plain]);
      const files = (await store.changed(from.commit, to.commit)).filter((file) => ours.has(file.path) || (file.path.endsWith(".plain") && file.path.split("/")[0] !== project.MODULES_DIR));
      return files.length === 0 ? null : { from: from.commit, to: to.commit, files };
    } catch (error) {
      return lostStore(error);
    }
  },
};

/**
 * The checkpoints no chat's card names any more let go, as the project opens - the replies that changed nothing, and
 * those of conversations since deleted: the cards are read from the project's conversations, as pi keeps them. Nothing is
 * let go when they cannot all be read.
 */
async function pruneStore() {
  if (store === null) return;
  try {
    const kept = new Set();
    // turri's chats are in pi's sessions for the project's folder, as the engine works in it.
    for (const path of await project.savedChatFiles(process.cwd())) {
      for (const line of readFileSync(path, "utf8").split("\n")) {
        if (!line.includes(APP_CHANGES)) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (entry?.type !== "custom" || entry.customType !== APP_CHANGES) continue;
        for (const commit of [entry.data?.from, entry.data?.to]) if (typeof commit === "string") kept.add(commit);
      }
    }
    await store.prune(kept);
  } catch (error) {
    emit("log", { level: "warn", text: `old checkpoints were not let go: ${error instanceof Error ? error.message : String(error)}` });
  }
}

function lostStore(error) {
  if (!storeFailed) emit("log", { level: "warn", text: `what each reply changed is not kept: ${error instanceof Error ? error.message : String(error)}` });
  storeFailed = true;
  return null;
}

/**
 * The ***plain's files now, by their paths in the project, as git names them: the graph read again - a reply may have
 * linked a resource the last one read does not have yet.
 */
function plainNow() {
  let graph;
  try {
    graph = plain.plainGraph(projectDir);
  } catch {
    // Not read now - a .plain file half written, say: as last read.
  }
  return new Set([...shownInTree(graph ?? graphSoon())].map((file) => relative(projectDir, file).split(sep).join("/")));
}

/** One file's change in a reply, as a unified diff - null when the checkpoints are no longer kept. */
async function replyDiff({ from, to, path }) {
  if (!COMMIT.test(String(from)) || !COMMIT.test(String(to))) throw new Error("Not a reply's checkpoints.");
  if (typeof path !== "string" || path === "" || isAbsolute(path)) throw new Error("Which file?");
  inProject(path);
  return store === null ? null : store.patch(from, to, path);
}

/** The chats, in their order: each its id, title, what it is doing and whether it is the one shown. */
function chats() {
  return session.chats();
}

/** The app, as turri's banner says who runs it and its ledger records each run: `host`, a run in the app. */
const CLIENT = { name: "turri desktop", version: JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")).version, mode: "host" };

/** What turri asks the window to show (Frontend.reveal): its pulses - /pulses - in the regen view, which it does. */
function reveal(target) {
  if (target.kind !== "pulses") return false;
  emit("regen:open", null);
  return true;
}

/**
 * turri's session, started with its first chat. The work loop's plan can change with no word of it - planned again while
 * a pulse runs, on a ***plain edited from a chat - so the window is sent it again as each chat's tools end, and as it
 * settles: regenerate, say, ends once the plan is made.
 */
async function startChats() {
  session = await startSession({
    client: CLIENT,
    harnessModel,
    onEvent: heardEvent,
    reveal,
    // A chat's cost read again - after each reply - is what the project has spent changing too.
    emit: (event, data) => {
      emit(event, data);
      if (event === "chat:stats") spendingChanged();
    },
    ask,
    browser,
    terminal,
    replies,
    whereNow: () => looking,
    onStep: () => emit("status", statusNow()),
    onChats: (now) => {
      // A chat closed: what it was asking is put away.
      for (const [id, question] of questions) {
        if (now.some((chat) => chat.id === question.chat)) continue;
        question.resolve(undefined);
        questions.delete(id);
      }
      emit("chats", now);
      spendingChanged();
    },
  });
}

/** A fresh chat beside the others, shown - as /chat new is in turri's terminal: its id. */
async function openChat() {
  return session.open();
}

/**
 * A chat closed: its turn stopped and its conversation deleted - its pulses run on. The person's last one is kept; the
 * sentinel's closes whenever, and opens again with the next pulse that finishes.
 */
async function closeChat({ chat }) {
  // The person's chats: those with no role - the sentinel's is `sentinel`.
  const theirs = session.chats().filter((each) => each.role === undefined);
  if (theirs.length <= 1 && theirs.some((each) => each.id === chat)) throw new Error("This is the only chat.");
  await session.close(chat);
  return true;
}

/**
 * ctrl+c or escape in a chat: what that chat is doing stopped - `stopped`, or `idle` when it was doing nothing - the
 * others left as they are, its draft kept. Never the session: it lives as long as the project's window.
 */
async function interruptChat({ chat }) {
  return session.stop(chatOf(chat).id);
}

/** The chat the person looks at now: a pulse a closed chat asked for is told there when it ends. */
function focusChat({ chat }) {
  session.focus(chat);
  return true;
}

/**
 * What Regenerate would do, before anything starts - turri's look ahead (`turri regenerate --dry-run`, the session's
 * `work.lookAhead`): the module planned on the session's own loop as Regenerate would plan it, and held there, nothing
 * started, until Regenerate, conform or /regenerate asks for it - which then runs this plan as it is, unless the ***plain
 * or the steering changed since. With each codebase's next pulse as turri tells it: the whole prompt its coding agent
 * will get, or why none is shown.
 */
async function lookAhead({ file }) {
  const { statuses, next } = await turriNow().work.lookAhead(inProject(file));
  const firsts = next.map((pulse) => ({ module: pulse.module, title: pulse.title, track: pulse.track, cases: pulse.cases, prompt: pulse.task ?? null, why: pulse.why ?? null }));
  emit("status", statusNow());
  return { statuses, firsts };
}

/**
 * Whether this machine - and the project open, or the one named (`dir`: one just made that would not open) - is ready
 * for turri: `turri doctor`'s checks, printing nothing. They look in this engine's own environment, the PATH turri runs
 * with here, which is not always the person's shell's. Asking the project's models costs money, so only when asked.
 */
async function doctor({ models: asking = false, dir = projectDir }) {
  return system.doctor({ dir, models: asking === true && dir !== undefined, env: process.env });
}

// ---------- the wire ----------

const methods = { ...auth, spending, chats, openChat, closeChat, focusChat, interruptChat, declineQuestion, notices, answerNotice, look, open, vendors, initConfig, summary, projectSettings, configChoices, listFiles, treeFiles, readFile, writeFile, replyDiff, stdlib, stdlibKinds, plainLinks, concepts, conceptDefinition, linkedResource, conceptBeingTyped, readSpec, writeSpec, highlightSpec, status: statusNow, regenerate, conform, turnOnConformance, investigate, sentinelCheck, launches: launchesNow, lookAhead, earlierPulses, sendChat, sendAction, abortChat, chatHistory, commands, answer, doctor };

// What the window may ask before a project is open: to open one, to start a new one, whether the machine is ready, or to
// sign in to the model providers.
const BEFORE_A_PROJECT = new Set(["open", "vendors", "initConfig", "doctor", ...Object.keys(auth)]);

// The app gone - quit, crashed, killed - the engine goes with it: never a chat left running with no window.
process.on("disconnect", () => {
  // What turri started - a launch's servers - stopped with it (its dispose), as long as that takes a moment.
  const gone = setTimeout(() => process.exit(0), 2000);
  Promise.resolve(session?.dispose())
    .catch(() => {})
    .finally(() => {
      clearTimeout(gone);
      process.exit(0);
    });
});

process.on("message", async ({ id, method, params, reply, result, error }) => {
  if (reply !== undefined) {
    const call = paneCalls.get(reply);
    paneCalls.delete(reply);
    if (error !== undefined) call?.reject(new Error(error));
    else call?.resolve(result);
    return;
  }
  try {
    const handler = methods[method];
    if (handler === undefined) throw new Error(`No such engine method: ${method}`);
    if (!BEFORE_A_PROJECT.has(method) && projectDir === undefined) throw new Error("No project is open.");
    const result = await handler(params ?? {});
    process.send?.({ id, result });
  } catch (error) {
    process.send?.({ id, error: error instanceof Error ? error.message : String(error) });
  }
});

emit("ready", { node: process.version, turri: turriFrom });
