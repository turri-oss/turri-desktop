import type { TurriApi } from "../electron/preload.ts";

declare global {
  interface Window {
    turri: TurriApi;
  }
}

export interface FunctionalSpec {
  /** Its name in its module - `# <func-id>`; outside it, `module:func-id`. */
  funcId: string;
  /** Its body, under its heading. */
  text: string;
  built: boolean;
  /** Built, and its conformance tests written and passing - as the spec has it now. */
  conformed: boolean;
  /** Its test plain file - none, and it is not tested - and the scenarios in it. */
  testPlainFile: string | null;
  scenarios: { conformance: Scenario[]; acceptance: Scenario[] };
}

export interface Spec {
  file: string;
  rel: string;
  ok: boolean;
  module: string;
  description?: string;
  requires: string[];
  error?: string;
  /** What to do about `error`, as turri says it: a module in the old ***plain syntax converted. */
  nextStep?: string;
  /** A step of adding tests it skipped, and the next step, as turri says it: its conformance tests wait on it. */
  warnings?: string[];
  /** How it stands - built, conformance tested, drifted - not read yet: it is read once the project is open, and follows. */
  unread?: boolean;
  built?: boolean;
  drifted?: boolean;
  /** How its codebase's base folder stands against what the codebase started from, when they do not agree: drift's line. */
  baseFolder?: string;
  conformanceTested?: number;
  /** Whether its functional specs are conformance tested - conformance-tests:, its own config's over the project's. Off, their scenarios are kept and not tested. */
  conformanceTests?: boolean;
  functionalSpecs: FunctionalSpec[];
}

/** A scenario of a functional spec's: its `# <scenario-id>` heading's id, its text, and the heading's line, from 1. */
export interface Scenario {
  id: string;
  text: string;
  line: number;
}

/**
 * A test plain file: the conformance and acceptance scenarios of one functional spec, bound to it by its module and
 * func-id - the module's file, and its heading's line there (from 1). One out of place, or binding to none, has `error`.
 */
export interface TestPlainFile {
  file: string;
  rel: string;
  module?: string;
  funcId?: string;
  moduleFile: string | null;
  line: number | null;
  conformance: Scenario[];
  acceptance: Scenario[];
  error?: string;
}

export interface Project {
  dir: string;
  name: string;
  turriHome: string;
  hasConfig: boolean;
  settings: Record<string, string | number | boolean | null>;
  specs: Spec[];
  testPlainFiles: TestPlainFile[];
  /** The modules' test folders, by their paths in the project. */
  testDirs: string[];
  /** What of ***plain the turri it runs gives the window: the stdlib view, what a ***plain links, its concepts, its linked resources. */
  /** What the turri running gives the window - several chats among it. */
  /** What the turri running gives the window: its standard library, the graph, concepts, several chats, a sentinel. */
  /** Whether the project's ***plain links resources, which the tree lists beside it. */
  offers: { resources: boolean };
  /**
   * What turri said of the project's config files as it started, a line each by its kind: `renamed`, a key turri renamed
   * there itself - information; `old-beside-new`, an old name beside its new one, and `unknown`, keys turri does not read
   * (a setting it no longer has, one misspelt) - each to take out.
   */
  /**
   * What turri says of the project's config files, as its banner would, each by its kind (the core's ConfigLine): one that
   * does not parse (`broken`) - none of it applies - a key it renamed, an old name beside its new one, keys it does not read.
   */
  configLines?: Array<{ kind: "broken" | "renamed" | "old-beside-new" | "unknown"; file?: string; text: string }>;
  /** A project just started: what turri said of the config it wrote for it - its models, and how to sign in. */
  setup?: string;
  /** A project just made: the base folder chosen for it, by its path from the project's folder - written once it opens. */
  startFrom?: string;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

export interface Job {
  id: string;
  kind: string;
  summary: string;
  module?: string;
  pulse?: number;
  title?: string;
  /** The spec change a pulse renders, as a diff of the .plain files. */
  diff?: string;
  /** Where the diff's lines are in the .plain files: by a line's place in the diff, its file and its line there (from 1). */
  /**
   * Where each line of the diff is written: its file and line - and, from a turri that says it, the line as the file has
   * it (`written`), its links as links, where the diff has them as turri reads them.
   */
  diffWhere?: Record<number, { file: string; line: number; section?: string; written?: string }>;
  /**
   * The functional specs a pulse covers, as planned, by what it does to each: new, changed, regenerated again with its
   * text unchanged, taken out - its module's own or a module's below it. None for a job that is not a pulse.
   */
  cases?: JobCases;
  model?: string;
  status: "queued" | "running" | "succeeded" | "failed" | "stopped";
  sequence: number;
  queuedAt: number;
  startedAt: number;
  finishedAt?: number;
  planning?: { since: number };
  waitingOn: string[];
  stage?: string;
  /** The one functional spec a conformance run of one builds now - no pulse the loop plans has one: its `cases` say what it builds. */
  building?: { spec?: { module: string; funcId: string }; label: string; text: string; since?: number };
  activity: string[];
  now?: { label: string; since: number };
  usage: Usage;
  /** Its agents, by label - which turri may leave out for one. */
  agents: Array<{ label?: string; model?: string; turns: number; compactions: number; usage: Usage }>;
  report?: string;
  announce?: string;
  error?: string;
  diagnosis?: string;
  environment?: string;
  note?: string;
  specGaps: Array<{ question: string; assumption: string }>;
  /** What failed in it that the work went on past - a healer, the model provider - each once: a mark on its card. */
  failures: Failure[];
}

/** A functional spec of a module, as turri names it outside the module: `module:func-id`. */
export interface SpecRef {
  module: string;
  funcId: string;
}

export interface JobCases {
  add: SpecRef[];
  patch: SpecRef[];
  again: SpecRef[];
  delete: SpecRef[];
}

/** A failure of a pulse's, from the ledger: `mark` is what its card says, `text` the whole of it. */
export interface Failure {
  mark: string;
  text: string;
}

/** A pulse of an earlier session, as the ledger has it: read only, nothing of it live. */
export interface PastPulse {
  id: string;
  run: string;
  kind: string;
  summary: string;
  module: string | null;
  pulse: number | null;
  title: string | null;
  /** How it ended - or that it never did, its run stopped while it ran (unended) or before it started (unstarted). */
  status: "succeeded" | "failed" | "stopped" | "unended" | "unstarted";
  landed: boolean | null;
  stoppedBy: "person" | "turri" | null;
  ms: number | null;
  usage: Usage | null;
  error: string | null;
  failures: Failure[];
  /** When it was queued, as the ledger has it - what its run's pulses are ordered by, the newest first. */
  queued?: string | null;
  /** The ***plain it regenerated, as last steered, and where its lines are - from the ledger, null for a pulse recorded before it kept them. */
  diff?: string | null;
  diffWhere?: Job["diffWhere"] | null;
  /** The functional specs it covered, as it was queued - null for one recorded without them, or not a pulse. */
  cases?: JobCases | null;
}

/** A run of turri's in the project - a session of the app's, a chat in a terminal, a headless regenerate - and its pulses. */
export interface PastRun {
  run: string;
  mode: string | null;
  started: string | null;
  version: string | null;
  pulses: PastPulse[];
}

export interface ModuleStatus {
  module: string;
  plainFile: string;
  running?: { jobId: string; title: string };
  /** Its conformance tests behind while its code is still to build (`afterCode`) name their functional specs, `module:func-id`. */
  planned: Array<{ title: string; cases?: JobCases; track: "code" | "conformance"; planning?: true; afterCode?: true; specs?: string[] }>;
  planNotes?: string[];
  why?: string;
  /** The module whose config file it is built with - config.turri.<module>.yaml - its own or one it requires; none, the project's alone. */
  configModule?: string;
  /** Pure renames turri makes once the running pulse ends - a func-id or a scenario-id, nothing else with it. */
  renames?: string[];
  /** The base folder its codebase started from - as base-folder: named it - and how many of its files the code has still. */
  base?: { folder: string; files: number };
  /** Planned by a look ahead (Preview the Plan) and held there: nothing starts until Regenerate asks for it. */
  lookedAhead?: true;
}

/** A pure rename turri made: a func-id or a scenario-id, of `spec` (`module:func-id`, as it is named now), nothing regenerated. */
export interface Renamed {
  what: "func-id" | "scenario-id";
  from: string;
  to: string;
  spec: string;
  at: number;
}

export interface Status {
  modules: ModuleStatus[];
  jobs: Job[];
  planned: Job[];
}


export type View = "spec" | "work" | "preview" | "stdlib";

/** A concept the project's ***plain can name - `:User:` - with what its definition says, and where it is defined. */
export interface Concept {
  name: string;
  about: string;
  /** The .plain that defines it, by its path in the project; a template of the standard library; or ***plain itself. */
  from: string;
}

/** A template of turri's standard library, as turri lists it, and which of the project's .plain files import it. */
export interface StdlibModule {
  /** What a ***plain imports it as: `stdlib/backend/java-springboot`. */
  name: string;
  kind: string;
  /** A stack to import - not a kind's `common`, a conformance template or a language's. */
  stack: boolean;
  /** A stack's conformance template, when it has one; a conformance template's stack. */
  conformance?: string;
  tests?: string;
  description: string;
  imports: string[];
  usedBy: Array<{ file: string; rel: string }>;
  text: string;
}
/** What the preview shows: its home - what there is to try - or what the app is tried in, a browser pane or a terminal. */
export type Pane = "home" | "browser" | "terminal";

/** How a launch stands (turri's LaunchStatus): waiting its turn, running, up, did not come up, stopped, or superseded while it waited. */
export type LaunchStatus = "waiting" | "running" | "launched" | "failed" | "stopped" | "superseded";

/**
 * A launch, as turri tells its host of it (`onLaunch`, turri's docs/launch.md): a codebase's commit put in dist/<module>
 * and started, one at a time, the newest commit winning - after a pulse (`cause.pulse`), or a chat's.
 */
/**
 * A process turri stopped for a launch, and why: one of a launch of a module below it in its requires chain, whose code
 * it holds (`below`); a server of another module's launch that held what it needs (`held`, saying what - "port 5173"); one
 * an earlier turri session left running (`left-behind`).
 */
export interface LaunchStopped {
  why: "below" | "held" | "left-behind";
  /** The module whose launch started it. */
  module: string;
  /** That launch, of this session - none for an earlier session's. */
  launch?: string;
  /** That launch's commit, short, when known. */
  commit?: string;
  name: string;
  pid: number;
  url?: string;
  held?: string;
  /** For `held`: an earlier turri session started it. */
  earlier?: true;
}

export interface Launch {
  id: string;
  /** The module whose plain_modules/<module> holds the code. */
  codebase: string;
  commit: string;
  short: string;
  status: LaunchStatus;
  cause: { pulse: string; title: string } | { chat?: string };
  /** Where it runs - or why it did not come up. */
  summary?: string;
  /** Superseded while it waited: the launch that took its place. */
  supersededBy?: string;
  /**
   * It ended with a newer launch of its codebase waiting, which stops what it started as it starts: the launch that takes
   * its place. Its own status stays what it was - launched, say - but it is not what runs.
   */
  replacedBy?: string;
  /**
   * What turri stopped for it, a process each, as it stopped them (turri's `LaunchStopped`): never in `summary`, which is
   * the launch agent's alone. None from a turri before it, whose summary begins with turri's own lines instead.
   */
  stopped?: LaunchStopped[];
  /** The whole of what it said, turri's lines for `stopped` then `summary`, as the chat reads it (turri's `launchText`). */
  text?: string;
  /** Its code was out already: nothing done, what runs left running. */
  already?: true;
  queuedAt: number;
  startedAt?: number;
  finishedAt?: number;
}
