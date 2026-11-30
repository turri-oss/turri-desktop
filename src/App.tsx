import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./types.ts";
import type { Concept, Job, Launch, Pane, PastRun, Project, Renamed, Spec, Status, StdlibModule, View } from "./types.ts";
import { Welcome } from "./Welcome.tsx";
import { buildingIn, SpecView } from "./SpecView.tsx";
import { newestJobs, newestRuns, sentinelByPulse, WorkView } from "./WorkView.tsx";
import { PlanSheet, type Plan } from "./PlanSheet.tsx";
import { type Point, type PulseLines, pulseLinesOf } from "./PulseSpec.tsx";
import { DoctorSheet, problems, toSeeTo } from "./DoctorSheet.tsx";
import { AuthSheet } from "./AuthSheet.tsx";
import { NewRelease } from "./NewRelease.tsx";
import { AboutSheet, type AboutTab } from "./AboutSheet.tsx";
import { SettingsSheet } from "./SettingsSheet.tsx";
import { ChooseFolder, ProjectSettingsSheet } from "./ProjectSettings.tsx";
import { GettingStartedSheet } from "./GettingStarted.tsx";
import type { Check } from "../electron/preload.ts";
import { RegenerateSheet, type Regeneration } from "./RegenerateSheet.tsx";
import { ConformSheet } from "./ConformSheet.tsx";
import { NewProject } from "./NewProject.tsx";
import { ProjectSwitcher } from "./ProjectSwitcher.tsx";
import { FileTree } from "./FileTree.tsx";
import { FileView } from "./FileView.tsx";
import { PreviewView } from "./PreviewView.tsx";
import { StdlibView } from "./StdlibView.tsx";
import { DiveScreen } from "./DiveScreen.tsx";
import { ConceptUses, type Followed, type Link, type Place, type Use } from "./PlainLinks.tsx";
import { Empty, Icon, Jellyfish, PlainName, Spinner, TurriVersionLine, withPlain } from "./ui.tsx";
import { Chat, type Conclusion, pulseLine, type Spending } from "./Chat.tsx";
import { StatusPanel, type Notification, type Problem } from "./StatusPanel.tsx";
import { type Tone, useChats } from "./chats.ts";
import { keys, withMod } from "./platform.ts";
import type { Action } from "./actions.ts";
import { launching, pulseLaunchPending } from "./launches.tsx";

/** The views, as the toolbar has them, left to right: ctrl+tab goes along them. regen is the dive's. */
const VIEWS: View[] = ["spec", "preview"];

const EMPTY_STATUS: Status = { modules: [], jobs: [], planned: [] };
const NO_TOOLS = new Map<string, boolean>();

/** The chat's width: dragged by its edge, kept between launches, never so wide the spec has no room. */
const CHAT_WIDTH = 400;
const CHAT_MIN = 300;
const CHAT_KEY = "turri-app.chat-width";
/** The files' width: dragged by their edge as the chat's is, kept between launches. */
const FILES_WIDTH = 260;
const FILES_MIN = 180;
const FILES_KEY = "turri-app.files-width";
/** The room the ***plain keeps between the files and the chat, however wide either is dragged. */
const SPEC_MIN = 480;
/** The chat's width, beside files `files` wide - 0 when they are hidden. */
function clampChat(width: number, files: number) {
  return Math.round(Math.max(CHAT_MIN, Math.min(width, window.innerWidth - files - SPEC_MIN)));
}
/** The files' width, beside a chat `chat` wide - 0 when it is hidden. */
function clampFiles(width: number, chat: number) {
  return Math.round(Math.max(FILES_MIN, Math.min(width, window.innerWidth - chat - SPEC_MIN)));
}
function savedFilesWidth() {
  try {
    const saved = Number(localStorage.getItem(FILES_KEY));
    return saved > 0 ? saved : FILES_WIDTH;
  } catch {
    return FILES_WIDTH;
  }
}
const SIDEBAR_KEY = "turri-app.sidebar";
/** Whether the files' sidebar is shown: hidden with ⌘B, and kept hidden next time. */
function savedSidebar() {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "hidden";
  } catch {
    return true;
  }
}
function savedChatWidth() {
  try {
    const saved = Number(localStorage.getItem(CHAT_KEY));
    return saved > 0 ? saved : CHAT_WIDTH;
  } catch {
    return CHAT_WIDTH;
  }
}

export function App() {
  const [project, setProject] = useState<Project | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<View>("spec");
  // What the preview shows - its home as a project opens, or its browser or terminal.
  const [pane, setPane] = useState<Pane>("home");
  // Asked from the home to try something: the preview goes with turri to the browser or terminal it opens.
  const following = useRef(false);
  // The preview in view: its home stays as turri uses the browser or terminal - out of view, the preview goes to that one.
  const inPreview = useRef(false);
  const openPane = useCallback((name: Pane) => {
    following.current = false;
    setPane(name);
  }, []);
  /** turri at work in the preview, with its browser or terminal tools: the pane edged in blue, and said in its bar. */
  const [testing, setTesting] = useState(false);
  // Which of the two turri works in: the preview glows for it - the window never comes to it on its own - and the person,
  // coming to watch, is shown that one.
  const [testingIn, setTestingIn] = useState<Pane | null>(null);
  const usedBy = useCallback((name: Pane) => {
    if (following.current || !inPreview.current) (following.current = false), setPane(name);
    setTestingIn(name);
  }, []);
  /** Come to watch turri test: the preview, on what it works in. */
  const watch = useCallback(() => {
    setDive(false);
    setView("preview");
    if (testingIn !== null) setPane(testingIn);
  }, [testingIn]);
  /** The standard library's template open in the stdlib view: kept as the person goes to another view and back. */
  const [template, setTemplate] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(EMPTY_STATUS);
  const [jobs, setJobs] = useState<Map<string, Job>>(new Map());
  // What turri launched this session, by id, as it told of each - asked for, started, ended: what runs, in the preview.
  const [launches, setLaunches] = useState<Map<string, Launch>>(new Map());
  const launchList = useMemo(() => [...launches.values()], [launches]);
  // The checks asked of the sentinel that it concluded, by id: one paused for a launch is not, until then.
  const [checksDone, setChecksDone] = useState<ReadonlySet<string>>(new Set());
  /** Earlier sessions' pulses, from the ledger: read when the project opens and again as each pulse ends. */
  const [earlier, setEarlier] = useState<PastRun[]>([]);
  // What the window was told or found, this project's, for the status panel: kept until dismissed.
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const noticed = useRef(0);
  // A pulse opened from its notification - the current render's way to it, for the engine's events to reach.
  const openPulse = useRef<(id: string) => void>(() => {});
  const showSentinel = useRef<(id: string) => void>(() => {});
  // turri's notices that have ended, put away from the status panel.
  const [putAway, setPutAway] = useState<Set<string>>(new Set());
  // A notice asked for from its pulse in regen: the status panel opens on it.
  const [focusNotice, setFocusNotice] = useState<{ id: string; at: number } | undefined>(undefined);
  // The engine stopped under the window - crashed, say: said until it is started again, with the button that does it.
  const [stopped, setStopped] = useState<"stopped" | "starting" | null>(null);
  const [plan, setPlan] = useState<Plan | "loading" | null>(null);
  // Whether this machine is ready for turri: the sheet of turri doctor's checks, and what they found as the project opened.
  // Open, and whether it asks the models from the start: a project just started does, to see that its models answer -
  // checked out of sight, and opened on what it found only when something wants seeing to.
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [doctorModels, setDoctorModels] = useState(false);
  const [doctorFound, setDoctorFound] = useState<Check[] | undefined>(undefined);
  const [machine, setMachine] = useState<Check[] | null>(null);
  // Signing in to the model providers: the sheet, open on a provider when one was named - /login anthropic.
  const [signIn, setSignIn] = useState<{ provider: string | null } | null>(null);
  // The app's settings (⌘,), About on one of its tabs - privacy, the third-party notices - and Help > Getting Started.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false);
  const [about, setAbout] = useState<AboutTab | null>(null);
  const [guide, setGuide] = useState(false);
  // Regenerate, chosen how - open with the functional specs it starts on, if any.
  const [choosing, setChoosing] = useState(false);
  /** Conform… open: the module's conformance tests from scratch, or its whole chain's, to choose. */
  const [conformingAgain, setConformingAgain] = useState(false);
  // The dive, in the whole window's place - regen: the dive button in the toolbar, ⌘2, /pulses, a pulse clicked
  // in the chat. Left by its ‹, or by anything that shows the window again - a view, the chat, a ***plain to open.
  const [dive, setDive] = useState(false);
  const diveNow = useRef(false);
  diveNow.current = dive;
  // Lines of a spec to bring into view and light: a pulse's part of it, shown from the work.
  /** The pure renames turri made this session - a func-id or a scenario-id, nothing regenerated - for regen to say. */
  const [renamed, setRenamed] = useState<Renamed[]>([]);
  const [reveal, setReveal] = useState<{ file: string; lines: number[]; texts?: string[]; point?: Point; at: number } | null>(null);
  // Lit once, where it was asked for: gone as the person looks elsewhere - another view, file or template, the dive - so
  // coming back
  // lights nothing again.
  useEffect(() => {
    if (reveal === null) return;
    const there = !dive && (view === "stdlib" ? template === reveal.file : view === "spec" && selected === reveal.file);
    if (!there) setReveal(null);
  }, [view, selected, template, reveal, dive]);
  // A pulse to open in the work view: one the chat says ended, clicked there.
  // The pulse last asked for - marked in regen, and, until regen has brought it into view, to reveal - and the pulses
  // whose cards are open there, and the parts of them (`<id>/<part>`), kept as regen is left and shown again.
  const [focusPulse, setFocusPulse] = useState<{ id: string; at: number; reveal: boolean } | undefined>(undefined);
  const [openPulses, setOpenPulses] = useState<ReadonlySet<string>>(new Set());
  const showPulse = (id: string) => {
    setOpenPulses((now) => new Set(now).add(id));
    setFocusPulse({ id, at: Date.now(), reveal: true });
  };
  // Pulses that failed while regen was not shown, the newest last: the dive button says ! until it is shown, and then
  // opens the newest of them, once, and brings it into view - so a failure is looked at.
  const [unseenFailed, setUnseenFailed] = useState<string[]>([]);
  const knownFailed = useRef(new Set<string>());
  const [dirty, setDirty] = useState(false);
  const saveRef = useRef<(() => Promise<void>) | null>(null);
  // The conversation with turri.
  const [chatOpen, setChatOpen] = useState(true);
  const [creating, setCreating] = useState(false);
  /** The open-projects switcher (⇧⌘P), dropped over the window. */
  const [switcher, setSwitcher] = useState(false);
  /** Another project, being opened: the one shown waits under a spinner, as its engine has already stopped. */
  const [switching, setSwitching] = useState<{ dir: string; name: string } | null>(null);
  const [chatWidth, setChatWidth] = useState(savedChatWidth);
  const [filesWidth, setFilesWidth] = useState(savedFilesWidth);
  useEffect(() => {
    try {
      localStorage.setItem(FILES_KEY, String(filesWidth));
    } catch {
      /* not kept: it is 260 again next time */
    }
  }, [filesWidth]);
  const [sidebarChoice, setSidebarChoice] = useState(savedSidebar);
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebarChoice ? "shown" : "hidden");
    } catch {
      /* not kept: it is shown again next time */
    }
  }, [sidebarChoice]);
  // A project just started opens on the conversation: the chat two thirds of the window, the files hidden - neither
  // kept as the person's own. Each is theirs again once they change it - the chat's edge dragged, the files shown - and
  // both once the project has its first ***plain.
  const [freshChat, setFreshChat] = useState(false);
  const [freshFiles, setFreshFiles] = useState(false);
  const sidebarOpen = sidebarChoice && !freshFiles;
  const toggleSidebar = useCallback(() => {
    if (freshFiles) (setFreshFiles(false), setSidebarChoice(true));
    else setSidebarChoice((open) => !open);
  }, [freshFiles]);
  const [resizing, setResizing] = useState(false);
  // The window resized: the files' and the chat's widths are held to it again.
  const [, setWindowWidth] = useState(window.innerWidth);
  useEffect(() => {
    const resized = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(CHAT_KEY, String(chatWidth));
    } catch {
      /* not kept: it is 400 again next time */
    }
  }, [chatWidth]);
  const say = useCallback((text: string, tone: Tone = "info", action?: Notification["action"], source?: Notification["source"]) => {
    noticed.current += 1;
    const note = { id: noticed.current, text, tone, at: Date.now(), ...(action !== undefined ? { action } : {}), ...(source !== undefined ? { source } : {}) };
    setNotifications((now) => [...now, note]);
  }, []);
  // turri's chats - tabs of the chat, each its own conversation on the project's one work loop - and the one shown. A
  // question asked in any of them brings the chat out.
  // The sentinel done with a pulse: a notification - what it found when something is wrong - with the way to what it did.
  // A check asked of it from the preview's home has no pulse to open: the notification alone.
  const concluded = useCallback(
    (conclusion: Conclusion) => {
      const pulse = conclusion.module || (conclusion.job !== undefined ? "the pulse" : "the check");
      const job = conclusion.job;
      const check = conclusion.check;
      if (check !== undefined) setChecksDone((done) => new Set(done).add(check));
      // Not checked - turri's word, never the sentinel's: a check with nothing of its module launched, or a pulse what runs
      // cannot hold - the sentinel did nothing of it, so its pulse is shown, not what it did.
      if (conclusion.verdict === "unchecked") {
        const why = conclusion.summary.replace(/^not (checked|tested):\s*/i, "");
        return say(`sentinel · ${pulse} · not checked - ${why}`, job !== undefined ? "warning" : "info", job !== undefined ? { label: "show the pulse", run: () => openPulse.current(job) } : undefined, "sentinel");
      }
      const action = job !== undefined ? { label: "see what it did", run: () => showSentinel.current(job) } : undefined;
      const holds = conclusion.verdict === "holds";
      say(holds ? `sentinel · ${pulse} · it holds` : `sentinel · ${pulse} · found something wrong - ${conclusion.summary}`, holds ? "info" : "warning", action, "sentinel");
    },
    [say],
  );
  // Asked of the sentinel from the preview's home: said as it is queued - or why turri refused it.
  const checkBySentinel = useCallback(
    async (module: string, funcIds: string[]) => {
      try {
        const asked = await window.turri.call<{ check: string } | { refused: string }>("sentinelCheck", { module, funcIds });
        if ("refused" in asked) say(`sentinel · ${module} · ${asked.refused}`, "warning", undefined, "sentinel");
        else say(`sentinel · ${module} · checking ${funcIds.join(", ")}`, "info", undefined, "sentinel");
      } catch (error) {
        say(engineSaid(error), "error");
      }
    },
    [say],
  );
  const chats = useChats({ onAsk: useCallback(() => setChatOpen(true), []), onNotify: say, onConcluded: concluded });
  const shownChat = chats.shown;
  const [commands, setCommands] = useState<Array<{ name: string; description: string }>>([]);
  /** The concepts the project's ***plain can name, for the chat to offer as one is typed: read again as a .plain changes. */
  const [concepts, setConcepts] = useState<Concept[]>([]);
  useEffect(() => {
    if (project === null) return setConcepts([]);
    const read = () => void window.turri.call<Concept[]>("concepts").then(setConcepts, () => {});
    read();
    const offFiles = window.turri.on("engine:files", ({ paths }: { paths: string[] }) => paths.some((path) => path.endsWith(".plain")) && read());
    const offSpec = window.turri.on("engine:spec", read);
    const offGraph = window.turri.on("engine:graph", read);
    return () => (offFiles(), offSpec(), offGraph());
  }, [project?.dir]);

  /** The files the tree shows, relative to the project, for tab to complete in the chat: read again as files change. */
  const [treeFiles, setTreeFiles] = useState<string[]>([]);
  useEffect(() => {
    if (project === null) return setTreeFiles([]);
    const read = () => void window.turri.call<string[]>("treeFiles").then(setTreeFiles, () => {});
    read();
    const offFiles = window.turri.on("engine:files", read);
    const offSpec = window.turri.on("engine:spec", read);
    const offGraph = window.turri.on("engine:graph", read);
    return () => (offFiles(), offSpec(), offGraph());
  }, [project?.dir]);

  // What is selected in the tree: one of the project's specs, or any other file of it.
  const spec = project?.specs.find((entry) => entry.file === selected) ?? null;
  // Whether the ***plain open has changed since its code was built - or is not built yet: only then is there anything
  // for Regenerate What Changed to do. The menu bar is told, to offer it only then.
  const changed = spec !== null && spec.ok && spec.drifted !== false;
  useEffect(() => void window.turri.changed(changed), [changed]);
  // A test plain file: a functional spec's scenarios, in the ***plain view as a module is.
  const tests = project?.testPlainFiles.find((entry) => entry.file === selected) ?? null;
  const file = spec === null && tests === null && project !== null && selected !== null ? selected : null;

  // What the project has spent since it opened - every chat, the pulses, the sentinel, turri's other agents.
  const [spending, setSpending] = useState<Spending | null>(null);

  const refreshProject = useCallback(async () => {
    const summary = await window.turri.call<Omit<Project, never>>("summary");
    // A module the summary has not read yet, which the window has since been told of, is kept as it was told.
    setProject((now) => {
      const told = new Map((now?.dir === summary.dir ? now.specs : []).map((entry) => [entry.file, entry]));
      const kept = (entry: Spec) => {
        const was = told.get(entry.file);
        return entry.unread && was !== undefined && (!was.unread || entry.functionalSpecs.length === 0) ? was : entry;
      };
      return { ...summary, specs: summary.specs.map(kept) };
    });
  }, []);

  const opened = useCallback((summary: Project | null) => {
    if (summary === null) return;
    setSwitching(null);
    setStopped(null);
    setGuide(false);
    setRenamed([]);
    setNotifications([]);
    // turri's banner, which the window does not draw: what it says of the project's config files as it started, by its
    // kind. A key it renamed there itself - release-after-pulse, launch-after-pulse now - is only said; a key it does not
    // read (a setting gone, or one misspelt), or an old name beside its new one, is a warning, with the way to have the
    // chat take it out. A config that does not parse is none of these: it is one of the project's problems, for as long
    // as it lasts (configProblems).
    for (const { kind, text } of summary.configLines ?? []) {
      if (kind === "broken") continue;
      if (kind === "renamed") {
        say(`turri says · ${text}`, "info");
        continue;
      }
      say(`turri warns · ${text}`, "warning", {
        label: "take it out",
        run: () => void act({ kind: "config", title: "keys turri does not read", detail: text, prompt: `Take out of the project's config what turri says to, as it says: ${text}` }),
      });
    }
    setPutAway(new Set());
    setProject(summary);
    setSelected(summary.specs[0]?.file ?? null);
    setFreshChat(Boolean(summary.setup));
    setFreshFiles(Boolean(summary.setup));
    setTemplate(null);
    setStatus(EMPTY_STATUS);
    setJobs(new Map());
    setLaunches(new Map());
    setChecksDone(new Set());
    void window.turri.call<Launch[]>("launches").then((all) => setLaunches(new Map(all.map((launch) => [launch.id, launch]))), () => {});
    knownFailed.current = new Set();
    setOpenPulses(new Set());
    setFocusPulse(undefined);
    setUnseenFailed([]);
    setEarlier([]);
    void window.turri.call<PastRun[]>("earlierPulses").then((runs) => setEarlier(newestRuns(runs)));
    setSpending(null);
    window.turri.call<Spending>("spending").then(setSpending, () => setSpending(null));
    setView("spec");
    setPane("home");
    following.current = false;
    // A project just started opens on what turri said of its config: its models, and how to sign in to them.
    // Its base folder, chosen as it was made: written as the person would type it - /settings - once its chats are read,
    // so turri says so there.
    void chats.reset(summary.setup ? [{ role: "note", text: summary.setup, level: "info" }] : []).then(() => {
      if (summary.startFrom !== undefined) void window.turri.call("sendChat", { text: `/settings base-folder ${summary.startFrom}` }).catch(() => {});
    });
    // Its models just chosen and its config written: whether this machine is ready for it, and the models answer - said
    // only when something wants seeing to, as a project that is ready needs nothing of you.
    if (summary.setup)
      void window.turri.doctor(true).then(
        (checks) => {
          if (checks === null || problems(checks).length === 0) return;
          setDoctorFound(checks);
          setDoctorModels(true);
          setDoctorOpen(true);
        },
        // The checks would not run: the sheet runs them again, and says why, the models not asked again.
        () => (setDoctorFound(undefined), setDoctorModels(false), setDoctorOpen(true)),
      );
    void window.turri.call<Array<{ name: string; description: string }>>("commands").then(setCommands);
  }, [chats.reset]);

  // What the engine says as the work goes on.
  useEffect(() => {
    const off = [
      window.turri.on("engine:job", (job: Job) => setJobs((all) => new Map(all).set(job.id, job))),
      // A launch asked for, started or ended: the preview's bar and the pulse's card say it.
      window.turri.on("engine:launch", (launch: Launch) => setLaunches((all) => new Map(all).set(launch.id, launch))),
      window.turri.on("engine:spending", (next: Spending) => setSpending(next)),
      window.turri.on("engine:status", (next: Status) => {
        setStatus(next);
        setJobs(new Map(next.jobs.map((job) => [job.id, job])));
      }),
      // A pulse's end - said as the chat said it, its module and that it finished, and opened from there.
      window.turri.on("engine:finished", (done: { id: string; status: string; title: string; module?: string; kind?: string }) => {
        const line = pulseLine(done.module, done.kind === "conformance" ? "conformance" : "regenerate", done.status);
        say(line, done.status === "failed" ? "error" : "info", { label: done.status === "succeeded" ? "show" : "see why", run: () => openPulse.current(done.id) });
        void refreshProject();
      }),
      window.turri.on("engine:earlier", (runs: PastRun[]) => setEarlier(newestRuns(runs))),
      window.turri.on("engine:incident", (incident: { job?: string; text: string }) => say(incident.text, "error")),
      // A pure rename turri made: regen says it as one.
      window.turri.on("engine:renamed", (rename: Renamed) => setRenamed((now) => [...now, rename])),
      window.turri.on("engine:exit", () => {
        setStopped("stopped");
        // What its launches started went with it: nothing of them runs.
        setLaunches(new Map());
        // Its pulses went with it: none is running or waiting any more, whatever they last said.
        setJobs((all) => {
          const now = Date.now();
          const ended = [...all.values()].map((job): Job => (job.status === "running" || job.status === "queued" ? { ...job, status: "stopped", finishedAt: now, error: "The turri engine stopped under this pulse. Open the project again to restart it." } : job));
          return new Map(ended.map((job) => [job.id, job]));
        });
      }),
      window.turri.on("project:opened", opened),
      window.turri.on("project:opening", setSwitching),
      window.turri.on("project:failed", ({ text }: { text: string }) => say(text, "error")),
      // A .plain file changed on disk - turri edited it, say: what it says now, in the sidebar; a new one, listed.
      window.turri.on("engine:spec", ({ spec: next }: { spec: Spec }) =>
        setProject((now) => {
          if (now === null) return now;
          if (!now.specs.some((entry) => entry.file === next.file)) {
            void refreshProject();
            return now;
          }
          return { ...now, specs: now.specs.map((entry) => (entry.file === next.file ? next : entry)) };
        }),
      ),
      // turri's graph read, once the project is open: the test plain files, and what the project offers by it.
      window.turri.on("engine:graph", () => void refreshProject()),
      // What a module says, and how it stands - built, conformance tested, drifted - read apart, after it opens.
      window.turri.on("engine:standing", (next: Spec) =>
        setProject((now) => (now === null || !now.specs.some((entry) => entry.file === next.file) ? now : { ...now, specs: now.specs.map((entry) => (entry.file === next.file ? next : entry)) })),
      ),
      // The config changed - /settings, say: its settings in the sidebar, and the model the chat runs on now.
      window.turri.on("engine:config", () => void refreshProject()),
      // turri works in the preview with its browser or terminal tools: the preview glows, inviting the person to watch -
      // the window stays where they are, in the dive too.
      window.turri.on("preview:reveal", () => usedBy("browser")),
      window.turri.on("terminal:reveal", () => usedBy("terminal")),
      window.turri.on("preview:testing", (now: boolean) => (setTesting(now), now || setTestingIn(null))),
      // /login typed in the chat: pi's terminal would sign in there, the window does it in its sheet.
      window.turri.on("engine:auth:open", ({ provider }: { provider: string | null }) => setSignIn({ provider })),
      // /pulses typed in the chat: turri's side panel in a terminal, the regen view here.
      window.turri.on("engine:regen:open", () => setDive(true)),
    ];
    return () => off.forEach((stop) => stop());
  }, [opened, refreshProject, say]);

  /**
   * Regenerate or Conform refused for a config file of the project's that does not parse (turri's `config-invalid`):
   * turri started nothing and said why in the chat, and the window brings that file's problem up beside it - the config,
   * not the ***plain, is why.
   */
  const [problemsAsked, setProblemsAsked] = useState(0);
  useEffect(() => window.turri.on("engine:refused", ({ code }: { code: string | null }) => code === "config-invalid" && setProblemsAsked(Date.now())), []);

  const regenerate = useCallback(
    async (how?: Regeneration) => {
      if (spec === null) return;
      if (dirty) await saveRef.current?.();
      setChatOpen(true);
      try {
        await window.turri.call("regenerate", {
          file: spec.file,
          funcIds: how?.how === "again" ? how.funcIds : undefined,
          scratch: how?.how === "scratch",
          chain: how?.how === "scratch" && how.chain,
        });
      } catch (error) {
        say(String((error as Error).message ?? error), "error");
      }
    },
    [spec, dirty, say],
  );

  /**
   * What a button asks turri in the person's place, in the chat shown - the chat opened on it: its prompt heard as their
   * words, and the chat showing the button's own message (src/actions.ts), not the prompt as if they had typed it.
   */
  const act = useCallback(
    async (action: Action) => {
      setChatOpen(true);
      try {
        await window.turri.call("sendAction", { action });
      } catch (error) {
        say(String((error as Error).message ?? error), "error");
      }
    },
    [say],
  );

  /**
   * The chat asked to make a config file of the project's that does not parse parse again, as turri says what is wrong
   * with it: each key set once. Never to take keys out - what the person set there is what they meant.
   */
  const makeConfigParse = useCallback(
    (text: string, file?: string) =>
      void act({
        kind: "config",
        title: file ?? "the project's config",
        detail: "made to parse - each key set once",
        prompt: `Make ${file ?? "the project's config file"} parse again, as turri says: ${text} Set each key once, keeping the value I meant - take no other key out.`,
      }),
    [act],
  );

  /**
   * The project's config files that do not parse, as turri says it: none of each applies - but the model its
   * harness-model or models: still names for certain, which the chat goes on talking to - and it starts no regeneration
   * or conformance testing while it lasts. Each an error of the project's, until turri reads the file again; with make it
   * parse, unless the file names no model for certain - then the chat sends nothing, and it is set right by hand.
   */
  const chatCannot = shownChat?.unreachable?.why === "config-invalid";
  const configProblems = useMemo(
    (): Problem[] =>
      project === null
        ? []
        : (project.configLines ?? [])
            .filter((line) => line.kind === "broken")
            .map((line) => {
              const file = line.file ?? "config.turri.yaml";
              return {
                key: `config\n${line.text}`,
                tone: "error" as const,
                file: `${project.dir}/${file}`,
                rel: file,
                title: "the project's config does not parse",
                text: line.text,
                ...(chatCannot ? {} : { action: { label: "make it parse", run: () => makeConfigParse(line.text, file) } }),
              };
            }),
    [project, makeConfigParse, chatCannot],
  );

  /**
   * The project's problems, as turri reads its files: a config or a ***plain or a test plain file that does not parse -
   * with what the chat can do about it - and a module whose conformance tests wait on a step of adding tests. The one
   * open first.
   */
  const plainProblems = useMemo((): Problem[] => {
    if (project === null) return [];
    const found: Problem[] = [
      ...configProblems,
      ...project.specs.flatMap((each): Problem[] => [
        ...(each.ok
          ? []
          : [
              {
                key: `${each.file}\nerror`,
                tone: "error" as const,
                file: each.file,
                rel: each.rel,
                title: (
                  <>
                    the <PlainName /> does not parse
                  </>
                ),
                text: each.nextStep !== undefined ? `${each.error ?? ""} ${each.nextStep}` : (each.error ?? ""),
                ...(each.nextStep !== undefined ? { action: { label: "convert it", run: () => void act({ kind: "convert", title: each.rel, detail: "to the new ***plain syntax", prompt: `Convert ${each.rel} to the new ***plain syntax.` }) } } : {}),
              },
            ]),
        // parse's warnings - a step of adding tests skipped, a base folder not there: said, not an error, in turri's
        // words, each under the one heading - what each is about is turri's to say.
        ...(each.warnings ?? []).map((warning) => ({
          key: `${each.file}\n${warning}`,
          tone: "warning" as const,
          file: each.file,
          rel: each.rel,
          title: "turri warns",
          text: warning,
        })),
        // Its base folder not as its codebase started from it - not copied in again: said, as drift says it.
        ...(each.ok && each.baseFolder !== undefined
          ? [{ key: `${each.file}\nbase folder`, tone: "warning" as const, file: each.file, rel: each.rel, title: "its base folder", text: each.baseFolder }]
          : []),
      ]),
      ...project.testPlainFiles
        .filter((each) => each.error !== undefined)
        .map((each) => ({ key: `${each.file}\nerror`, tone: "error" as const, file: each.file, rel: each.rel, title: "turri does not read this test plain file", text: each.error ?? "" })),
    ];
    return [...found.filter((problem) => problem.file === selected), ...found.filter((problem) => problem.file !== selected)];
  }, [project, selected, act, configProblems]);

  /**
   * Conformance tests turned on from the window - by the project's settings, or a functional spec's conform: written
   * where the module's value comes from, and - but for a conform, which tests its own - what already has scenarios and
   * code tested at once, the chat asked as conform's button asks it. Whether they were turned on.
   */
  const turnOnConformance = useCallback(
    async (file?: string, test = true) => {
      try {
        const { file: written, testing } = await window.turri.call<{ file: string; testing: string[] }>("turnOnConformance", { file, test });
        if (testing.length > 0) setChatOpen(true);
        say(`conformance tests turned on - written in ${written}${testing.length > 0 ? `. testing ${testing.join(", ")}` : ""}.`);
        return true;
      } catch (error) {
        say(engineSaid(error), "error");
        return false;
      }
    },
    [say],
  );

  /**
   * Conformance tests written and run - the functional specs named, or the module's - or, from scratch, written again:
   * the module's, or its whole chain's, never with functional specs named. Off for the module, turri's /conform turns
   * them on first: asking for them is the person's yes.
   */
  const conform = useCallback(
    async (funcIds?: string[], fromScratch?: "module" | "chain") => {
      if (spec === null) return;
      setChatOpen(true);
      try {
        await window.turri.call("conform", fromScratch !== undefined ? { file: spec.file, scratch: true, chain: fromScratch === "chain" } : { file: spec.file, funcIds });
      } catch (error) {
        say(engineSaid(error), "error");
      }
    },
    [spec, say],
  );

  /** A chat with turri beside the others, shown - ⌘T, as a browser opens a tab. */
  const newChat = useCallback(() => {
    if (project === null) return;
    setChatOpen(true);
    window.turri.call("openChat").catch((error) => say(engineSaid(error), "error"));
  }, [project, say]);
  /** A chat closed - ⌘W, as a browser closes a tab: its conversation is gone, its pulses run on. */
  const closeChat = useCallback((id: string) => void window.turri.call("closeChat", { chat: id }).catch((error) => say(engineSaid(error), "error")), [say]);
  const showChat = useCallback((id: string) => void window.turri.call("focusChat", { chat: id }).catch(() => {}), []);
  /** The view to the right of the one shown, or to the left - round from the ends; stdlib, not among them, as the ***plain. */
  const stepView = useCallback((by: 1 | -1) => setView((now) => VIEWS[(Math.max(VIEWS.indexOf(now), 0) + by + VIEWS.length) % VIEWS.length]!), []);
  // ctrl+tab and ctrl+shift+tab, as in a browser: in the chat, the chat after the one shown and the one before; in the
  // views, the view to the right and the one to the left - each round from the ends. Which is where the focus is, or
  // was last clicked.
  const inViews = useRef(false);
  useEffect(() => {
    const where = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("aside.chat")) inViews.current = false;
      else if (target?.closest("main.main")) inViews.current = true;
    };
    document.addEventListener("pointerdown", where, true);
    document.addEventListener("focusin", where, true);
    return () => (document.removeEventListener("pointerdown", where, true), document.removeEventListener("focusin", where, true));
  }, []);
  /** ⌥⌘←: the focus to the chat - its message box, or the question asked in its place - opened if it is hidden. */
  const focusChat = useCallback(() => {
    inViews.current = false;
    setDive(false);
    setChatOpen(true);
    requestAnimationFrame(() => document.querySelector<HTMLElement>("aside.chat .composer textarea, aside.chat .question-card button, aside.chat .question-card input, aside.chat .question-card textarea")?.focus());
  }, []);
  /**
   * ⌥⌘→: the focus to the view shown - its editor, the regen list, the preview's terminal, or its page: one loaded,
   * else its address.
   */
  const focusViews = useCallback(() => {
    inViews.current = true;
    // The first there of these, in this order - not the first in the page, a header's button.
    const inside = () => {
      const content = document.querySelector("main.main .content");
      for (const what of [".xterm-helper-textarea", ".editor-pane textarea", "textarea", ".work-view", "input", "button"]) {
        const found = content?.querySelector<HTMLElement>(what);
        if (found) return found.focus();
      }
      // Nothing there to focus - an empty view: the views themselves, for ctrl+tab to go on from.
      document.querySelector<HTMLElement>("main.main .content")?.focus();
    };
    if (view !== "preview" || pane !== "browser") return inside();
    void window.turri.preview.state().then((now) => (now.url !== "" && now.error === null ? void window.turri.preview.go("focus") : inside()), inside);
  }, [view, pane]);
  useEffect(() => {
    const move = (event: KeyboardEvent) => {
      if ((event.key !== "ArrowLeft" && event.key !== "ArrowRight") || !event.altKey || !withMod(event) || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "ArrowLeft") focusChat();
      else focusViews();
    };
    window.addEventListener("keydown", move, true);
    return () => window.removeEventListener("keydown", move, true);
  }, [focusChat, focusViews]);
  useEffect(() => {
    const step = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !event.ctrlKey || event.metaKey || event.altKey) return;
      if (inViews.current || !chatOpen) {
        event.preventDefault();
        return stepView(event.shiftKey ? -1 : 1);
      }
      if (chats.list.length < 2) return;
      event.preventDefault();
      const at = chats.list.findIndex((chat) => chat.id === chats.shownId);
      const next = chats.list[(at + (event.shiftKey ? chats.list.length - 1 : 1)) % chats.list.length]!;
      setChatOpen(true);
      showChat(next.id);
    };
    window.addEventListener("keydown", step, true);
    return () => window.removeEventListener("keydown", step, true);
  }, [chats.list, chats.shownId, showChat, chatOpen, stepView]);

  // Conform…: the sheet - with conformance tests off for the module too, which /conform turns on first.
  const openConform = useCallback(() => {
    if (spec === null || !spec.ok) return;
    setConformingAgain(true);
  }, [spec]);

  // Preview the plan: turri looks ahead - plans the module as Regenerate would, starting nothing, and keeps the plan.
  const lookAhead = useCallback(async () => {
    if (spec === null) return;
    if (dirty) await saveRef.current?.();
    setPlan("loading");
    try {
      setPlan({ spec, ...(await window.turri.call<Omit<Plan, "spec">>("lookAhead", { file: spec.file })) });
    } catch (error) {
      setPlan(null);
      say(String((error as Error).message ?? error), "error");
    }
  }, [spec, dirty, say]);

  // The native menu's commands.
  useEffect(
    () =>
      window.turri.on("menu", (action: string) => {
        if (action.startsWith("view:")) (setDive(false), setView(action.slice(5) as View));
        // ctrl+tab in the preview's page, which the window does not hear: the views, from the preview.
        else if (action === "view-next" || action === "view-previous") (inViews.current = true, stepView(action === "view-next" ? 1 : -1));
        else if (action === "focus-chat") focusChat();
        else if (action === "dive") setDive((on) => !on);
        else if (action === "regenerate-how" && spec?.ok) setChoosing(true);
        // Regenerate What Changed: only with something changed - the menu offers it only then.
        else if (action === "regenerate" && changed) void regenerate();
        else if (action === "look-ahead") void lookAhead();
        else if (action === "conform") void conform();
        else if (action === "conform-how" && spec?.ok) openConform();
        else if (action === "save") void saveRef.current?.();
        else if (action === "new-project") setCreating(true);
        else if (action === "switch-project") setSwitcher((open) => !open);
        else if (action === "chat") setChatOpen((open) => !open);
        else if (action === "new-chat") newChat();
        else if (action === "close-chat" && chats.shownId !== null) closeChat(chats.shownId);
        else if (action === "sidebar") toggleSidebar();
        // ⌘R, as in a browser: in the preview the page being tried - the terminal is not reloaded - else the window,
        // which is given its project back.
        else if (action === "reload") {
          if (view !== "preview") location.reload();
          else if (pane === "browser") void window.turri.preview.go("reload");
        }
        else if (action === "reveal" && project) void window.turri.reveal(project.dir);
        else if (action === "doctor") (setDoctorModels(false), setDoctorOpen(true));
        else if (action === "sign-in") setSignIn({ provider: null });
        else if (action === "settings") setSettingsOpen(true);
        else if (action === "project-settings") setProjectSettingsOpen(true);
        else if (action === "about" || action === "privacy" || action === "notices") setAbout(action);
        else if (action === "getting-started") setGuide(true);
      }),
    [regenerate, lookAhead, conform, openConform, project, spec, changed, view, pane, toggleSidebar, newChat, closeChat, chats.shownId, stepView, focusChat],
  );

  // What the person is looking at, for turri to know: the view, and the file open in it - or the preview's browser or
  // terminal - or regen, in the dive.
  useEffect(() => {
    inPreview.current = view === "preview" && !dive;
    if (project === null) return;
    if (dive) return void window.turri.call("look", { view: "work", file: null, pane: null }).catch(() => {});
    void window.turri.call("look", { view, file: view === "spec" ? selected : view === "stdlib" ? template : null, pane: view === "preview" ? pane : null }).catch(() => {});
  }, [project?.dir, view, selected, pane, template, dive]);

  // The project's first ***plain written: the chat and the files as the person keeps them.
  useEffect(() => {
    if (project !== null && project.specs.length > 0) (setFreshChat(false), setFreshFiles(false));
  }, [project?.specs.length]);
  // A ***plain there, and nothing open - a project that had none when it opened: the first opens, in place of "no
  // ***plain yet".
  useEffect(() => {
    if (project !== null && selected === null && project.specs.length > 0) setSelected(project.specs[0]!.file);
  }, [project?.specs.length, selected]);

  // What the project needs of this machine - its toolchains, what its testing scripts run - checked as it opens, the
  // models not asked: anything missing is said at the foot of the sidebar.
  useEffect(() => {
    setMachine(null);
    if (project === null) return;
    void window.turri.doctor().then(setMachine).catch(() => {});
  }, [project?.dir]);

  /**
   * The text of a file a pulse's ***plain comes from, as turri's diff names it: the project's by its path in it, the
   * standard library's (`stdlib/...`) from turri's - the templates read once a project - or null when it is not there.
   */
  const stdlibTexts = useRef<{ dir: string; texts: Promise<Map<string, string>> } | null>(null);
  const readPlain = useCallback(
    async (rel: string): Promise<string | null> => {
      if (project === null) return null;
      if (rel.startsWith("stdlib/")) {
        if (stdlibTexts.current?.dir !== project.dir)
          stdlibTexts.current = { dir: project.dir, texts: window.turri.call<StdlibModule[]>("stdlib").then((all) => new Map(all.map((module) => [`${module.name}.plain`, module.text]))) };
        return (await stdlibTexts.current.texts).get(rel) ?? null;
      }
      return window.turri.call<{ text: string }>("readSpec", { file: `${project.dir}/${rel}` }).then(
        ({ text }) => text,
        () => null,
      );
    },
    [project?.dir],
  );

  /** A module a ***plain names, or one that names it: the standard library's in the stdlib view, the project's in intent. */
  /** A place in the ***plain opened, its line in view and lit: a template of the standard library in stdlib, the project's in intent. */
  const showAt = useCallback((where: Place) => {
    const lit = { lines: [where.line], at: Date.now() };
    if (where.stdlib) {
      setTemplate(where.module);
      setReveal({ file: where.module, ...lit });
      setView("stdlib");
    } else {
      setSelected(where.file);
      setReveal({ file: where.file, ...lit });
      setView("spec");
    }
  }, []);

  /** Where a concept ⌘-clicked where it is defined is used - at the point clicked - to go to one. */
  const [uses, setUses] = useState<{ concept: string; uses: Use[]; x: number; y: number } | null>(null);

  /**
   * A concept clicked in the chat, or ⌘-clicked on a line of a .plain - `from` - opened where it is defined, as turri's
   * graph has it: from a line, the definition that line's item names. ⌘-clicked where it is defined, where it is used.
   */
  const showConcept = useCallback(
    async (concept: string, from?: { file: string; line: number; x: number; y: number }) => {
      const where = await window.turri
        .call<(Place & { uses?: Use[] }) | { plain: true } | null>("conceptDefinition", { concept, file: from?.file, line: from?.line })
        .catch(() => null);
      if (where === null) return say(`no ***plain file of the project defines ${concept}.`);
      if ("plain" in where) return say(`${concept} is ***plain's own: no ***plain file defines it.`);
      if (where.uses === undefined) return showAt(where);
      if (where.uses.length === 0) return say(`no ***plain file uses ${concept} yet.`);
      setUses({ concept, uses: where.uses, x: from!.x, y: from!.y });
    },
    [say, showAt],
  );

  const openLink = useCallback((link: Link) => {
    if (link.stdlib) setTemplate(link.name);
    else if (link.file !== null) setSelected(link.file);
    else return;
    setView(link.stdlib ? "stdlib" : "spec");
  }, []);

  /** What is ⌘-clicked in a .plain of the project: the module it names, a concept's definition, a linked resource's file. */
  const follow = useCallback(
    async (file: string, followed: Followed, point: { x: number; y: number }) => {
      if ("module" in followed) return openLink(followed.module);
      if ("concept" in followed) return showConcept(followed.concept, { file, line: followed.line, ...point });
      // A test plain file's func_id: the functional spec its scenarios are of, where its module has it.
      if ("funcRef" in followed) {
        const of = project?.testPlainFiles.find((entry) => entry.file === file);
        if (of?.moduleFile == null || of.line == null) return say(`${of?.module ?? "its module"} has no functional spec ${followed.funcRef}.`);
        return showAt({ file: of.moduleFile, line: of.line, module: of.module ?? "", stdlib: false });
      }
      const resource = await window.turri.call<{ file: string } | { missing: string } | null>("linkedResource", { file, line: followed.line, index: followed.resource }).catch(() => null);
      if (resource === null) return;
      if ("missing" in resource) return say(`${resource.missing} is not in the project.`);
      setSelected(resource.file);
      setView("spec");
    },
    [openLink, showConcept, say, project, showAt],
  );

  const allJobs = useMemo(() => newestJobs(jobs.values()), [jobs]);
  // What the sentinel did of each pulse, for regen: its conversation, cut by pulse, and what it concluded of each.
  const sentinelChat = chats.sentinel;
  // A pulse whose codebase is being launched now: the sentinel waits for it to settle before it checks it, or carries on.
  const launchingFor = useCallback(
    (job: string) => {
      const module = jobs.get(job)?.module;
      return module !== undefined && launching(launchList, module);
    },
    [jobs, launchList],
  );
  const sentinelWork = useMemo(
    () => sentinelByPulse(sentinelChat?.items ?? [], sentinelChat?.streaming ?? null, sentinelChat?.busy === true, chats.concluded, launchingFor),
    [sentinelChat?.items, sentinelChat?.streaming, sentinelChat?.busy, chats.concluded, launchingFor],
  );
  // What the sentinel is doing now: the pulse its last brief is of - or a check asked of it - for its tab to say, as
  // clearing its notifications takes nothing of its work away. It checks every pulse, each once its codebase's launches
  // are settled: while one runs it waits - paused on the pulse it was on, or before the next it has not been told of -
  // which is said as waiting, not as work that does not move.
  const sentinelNow = useMemo((): { job: string | null; title: string; waiting?: "paused" | "launch" } | null => {
    if (sentinelChat === undefined || sentinelChat === null) return null;
    const titleOf = (job: string | null) => {
      const pulse = job !== null ? jobs.get(job) : undefined;
      return pulse !== undefined ? [pulse.module, pulse.pulse !== undefined ? `pulse ${pulse.pulse}` : null, pulse.title].filter(Boolean).join(" · ") : job !== null ? "a pulse" : "what you asked it to check";
    };
    const brief = [...sentinelChat.items].reverse().find((item) => item.role === "sentinelPulse");
    const job = brief?.role === "sentinelPulse" ? brief.job : null;
    if (sentinelChat.busy) return { job, title: titleOf(job) };
    if (job !== null && sentinelWork.get(job)?.state === "waiting") return { job, title: titleOf(job), waiting: "paused" };
    // A check asked of it, not concluded, its module being launched again: paused on it.
    if (brief?.role === "sentinelPulse" && brief.job === null && brief.check !== undefined && !checksDone.has(brief.check) && brief.module !== undefined && launching(launchList, brief.module))
      return { job: null, title: titleOf(null), waiting: "paused" };
    // A pulse that landed and that it has not been told of yet, its own launch still to come up: the oldest. One whose
    // launch has ended, or that had none - landed while the sentinel was off, say - waits for nothing.
    const next = [...allJobs].reverse().find((pulse) => pulse.status === "succeeded" && !sentinelWork.has(pulse.id) && !chats.concluded.has(pulse.id) && pulseLaunchPending(launchList, pulse.id));
    return next !== undefined ? { job: next.id, title: titleOf(next.id), waiting: "launch" } : null;
  }, [sentinelChat?.busy, sentinelChat?.items, sentinelWork, jobs, allJobs, chats.concluded, checksDone, launchList]);
  // Who is testing in the preview, and what pulse of the ***plain: the sentinel on the pulse it checks, a chat of the
  // person's on the newest that landed - its launch is what runs.
  const tested = useMemo(() => {
    if (!testing || chats.tester === null) return null;
    const sentinel = chats.tester.sentinel;
    const pulse = sentinel ? (sentinelNow?.job != null ? jobs.get(sentinelNow.job) : undefined) : allJobs.find((job) => job.kind === "regenerate" && job.status === "succeeded");
    return {
      who: sentinel ? "the sentinel" : "turri",
      pulse: pulse?.diff ? { id: pulse.id, title: [pulse.module, pulse.pulse !== undefined ? `pulse ${pulse.pulse}` : null].filter(Boolean).join(" · ") || "a pulse", diff: pulse.diff } : null,
    };
  }, [testing, chats.tester, sentinelNow?.job, jobs, allJobs]);
  // The pulse running on a module's ***plain: its own, or one at the top of its chain building a functional spec of it.
  const runningFor = (module: string) => allJobs.find((job) => job.status === "running" && (job.module === module || buildingIn(job, module).size > 0));
  const running = allJobs.filter((job) => job.status === "running");
  // turri testing where the person is not looking: the preview's tab glows, inviting them to watch.
  const invited = testing && !(view === "preview" && (testingIn === null || pane === testingIn));

  // A pulse newly failed, regen not shown: the dive button says so.
  useEffect(() => {
    const failed = allJobs.filter((job) => job.status === "failed" && !knownFailed.current.has(job.id)).reverse();
    if (failed.length === 0) return;
    for (const job of failed) knownFailed.current.add(job.id);
    if (!diveNow.current) setUnseenFailed((now) => [...now, ...failed.map((job) => job.id)]);
  }, [allJobs]);
  // Regen shown with failures unseen: the newest opened and brought into view, and the dive button's ! gone.
  useEffect(() => {
    if (!dive || unseenFailed.length === 0) return;
    showPulse(unseenFailed.at(-1)!);
    setUnseenFailed([]);
  }, [dive, unseenFailed]);

  // In the same place whether a project is open or not, so it is not made again when one opens under it.
  const newProject = creating && <NewProject onOpened={opened} onDone={() => setCreating(false)} />;
  const projectSwitcher = switcher && <ProjectSwitcher onClose={() => setSwitcher(false)} />;
  const doctorSheet = doctorOpen && (
    <DoctorSheet
      project={project?.name ?? null}
      askModels={doctorModels}
      initial={doctorFound}
      onMakeParse={
        project === null
          ? undefined
          : (detail) => {
              setDoctorOpen(false);
              setDoctorFound(undefined);
              makeConfigParse(detail);
            }
      }
      onClose={() => {
        setDoctorOpen(false);
        setDoctorFound(undefined);
        // What was seen to while it was open shows at once at the foot of the sidebar.
        if (project !== null) void window.turri.doctor().then(setMachine).catch(() => {});
      }}
    />
  );
  const authSheet = signIn !== null && (
    <AuthSheet
      dir={project?.dir}
      initial={signIn.provider}
      onClose={() => {
        setSignIn(null);
        // Signed in: the foot of the sidebar says so at once.
        if (project !== null) void window.turri.doctor().then(setMachine).catch(() => {});
      }}
    />
  );
  const settingsSheet = settingsOpen && <SettingsSheet onClose={() => setSettingsOpen(false)} onPrivacy={() => (setSettingsOpen(false), setAbout("privacy"))} />;
  const projectSettingsSheet = projectSettingsOpen && project !== null && (
    <ProjectSettingsSheet
      dir={project.dir}
      settings={project.settings}
      onClose={() => setProjectSettingsOpen(false)}
      onTurnOnConformance={() => void turnOnConformance()}
      onOpenFile={() => {
        setProjectSettingsOpen(false);
        setSelected(`${project.dir}/config.turri.yaml`);
        setView("spec");
      }}
    />
  );
  const aboutSheet = about !== null && <AboutSheet tab={about} onClose={() => setAbout(null)} />;
  if (project === null)
    return (
      <>
        <Welcome guide={guide} onOpened={opened} onNew={() => setCreating(true)} onDoctor={() => (setDoctorModels(false), setDoctorOpen(true))} onSignIn={() => setSignIn({ provider: null })} />
        {newProject}
        {projectSwitcher}
        {doctorSheet}
        {authSheet}
        {settingsSheet}
        {aboutSheet}
        <NewRelease />
      </>
    );

  /**
   * A pulse's lines opened where they are: the ***plain view - the standard library's in stdlib - on them, lit, found
   * where they are now when the ***plain has changed since the pulse ran, the caret at the point clicked.
   */
  const showInSpec = (rel: string, lines: PulseLines, point?: Point) => {
    const lit = { lines: lines.map((each) => each.line), texts: lines.map((each) => each.text), point, at: Date.now() };
    setDive(false);
    if (rel.startsWith("stdlib/")) {
      const name = rel.replace(/\.plain$/, "");
      setTemplate(name);
      setReveal({ file: name, ...lit });
      return setView("stdlib");
    }
    // The project's: a module in the ***plain view, a template as its file.
    const file = project.specs.find((entry) => entry.rel === rel)?.file ?? `${project.dir}/${rel}`;
    setSelected(file);
    setReveal({ file, ...lit });
    setView("spec");
  };

  /**
   * A pulse opened from where it is said - its notification: one that landed, what it built in the ***plain, lit, as a
   * click on its lines in regen opens it; one that went wrong, or built no ***plain of its own (a conformance run), its
   * card in regen, to see why and what.
   */
  /** What the sentinel did of a pulse, from its conclusion's notification: the pulse opened in regen, on that part. */
  showSentinel.current = (id: string) => {
    if (!jobs.has(id)) return say("that pulse ran in an earlier session: what the sentinel did of it is not kept.");
    setDive(true);
    setUnseenFailed([]);
    // Its card opened on what the sentinel did.
    setOpenPulses((now) => new Set(now).add(`${id}/sentinel`));
    showPulse(id);
  };

  openPulse.current = (id: string) => {
    const past = earlier.flatMap((run) => run.pulses).find((pulse) => pulse.id === id);
    const job = jobs.get(id) ?? (past !== undefined ? { diff: past.diff ?? undefined, diffWhere: past.diffWhere ?? undefined, status: past.status } : undefined);
    if (job === undefined) return say("that pulse ran in an earlier session, and the ledger has nothing of it now.");
    const built = job.status === "succeeded" ? pulseLinesOf(job, { dirs: project.testDirs, files: project.testPlainFiles }) : null;
    if (built !== null && built.lines.length > 0) return showInSpec(built.file, built.lines);
    setDive(true);
    // The pulse asked for, not a failure the tab was marked for.
    setUnseenFailed([]);
    showPulse(id);
  };

  // As wide as dragged, held to the window: the files first, then the chat beside them - the ***plain keeps its room.
  const filesShown = clampFiles(filesWidth, chatOpen ? CHAT_MIN : 0);
  const chatShown = freshChat ? Math.max(CHAT_MIN, Math.round((window.innerWidth * 2) / 3)) : clampChat(chatWidth, sidebarOpen ? filesShown : 0);

  return (
    <>
      <div
        className={`app ${dive ? "away" : ""} ${chatOpen ? "with-chat" : ""} ${sidebarOpen ? "" : "no-sidebar"} ${resizing ? "resizing" : ""}`}
        style={{ "--chat-width": `${chatShown}px`, "--files-width": `${filesShown}px` } as React.CSSProperties}
        inert={switching !== null}
      >

        {chatOpen && (
          // The chat's right edge, against the views: drag it to make the chat wider or thinner, double-click it for the width it starts at.
          <div
            className="chat-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label="resize the chat"
            title="drag to resize the chat - double-click to reset"
            onPointerDown={(event) => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              setResizing(true);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) (setFreshChat(false), setChatWidth(clampChat(event.clientX, sidebarOpen ? filesShown : 0)));
            }}
            onPointerUp={(event) => {
              event.currentTarget.releasePointerCapture(event.pointerId);
              setResizing(false);
            }}
            onDoubleClick={() => (setFreshChat(false), setChatWidth(CHAT_WIDTH))}
          />
        )}
        {chatOpen && (
          <Chat
            chatId={chats.shownId}
            chats={chats.list}
            asking={chats.asking}
            onNewChat={newChat}
            onShowChat={showChat}
            onCloseChat={closeChat}
            items={shownChat.items}
            queued={shownChat.queued}
            actionsWaiting={shownChat.actionsWaiting}
            onAct={(action) => void act(action)}
            restored={shownChat.restored}
            streaming={shownChat.streaming}
            busy={shownChat.busy}
            working={shownChat.working}
            preparing={shownChat.preparing}
            running={shownChat.tools}
            statuses={shownChat.statuses}
            model={shownChat.model}
            unreachable={shownChat.unreachable}
            onSignIn={(provider) => setSignIn({ provider })}
            onSettings={() => setProjectSettingsOpen(true)}
            onProblems={() => setProblemsAsked(Date.now())}
            fresh={project.specs.length === 0}
            changed={project.specs.some((entry) => entry.ok && entry.drifted !== false)}
            commands={commands}
            concepts={concepts}
            files={treeFiles}
            onSend={(text, attached = []) =>
              void window.turri.call("sendChat", {
                chat: chats.shownId,
                text,
                images: attached.flatMap((each) => (each.image ? [each.image] : [])),
                files: attached.flatMap((each) => (each.image ? [] : [each.path])),
              })
            }
            onAbort={() => void window.turri.call("abortChat", { chat: chats.shownId })}
            onInterrupt={() => window.turri.call<string>("interruptChat", { chat: chats.shownId })}
            onDecline={(id) =>
              void window.turri.call<string>("declineQuestion", { id }).then((did) => {
                if (did === "unsupported") say("this turri cannot decline a question - a newer one can: answer it, or skip it.");
              })
            }
            onClose={() => setChatOpen(false)}
            question={shownChat.questions[0]}
            progress={shownChat.progress}
            stats={shownChat.stats}
            spending={spending}
            onShowConcept={(concept) => void showConcept(concept)}
            onOpenFile={(path) => {
              setSelected(`${project.dir}/${path}`);
              setView("spec");
            }}
            onAnswer={(value) => {
              void window.turri.call("answer", { id: shownChat.questions[0]!.id, value });
              chats.answered(chats.shownId!);
            }}
          />
        )}

        <main className={`main ${project?.offers.resources ? "follows-resources" : ""}`}>
          <header className="toolbar">
            {!chatOpen && (
              <button className={`button open-chat ${chats.asking.size > 0 ? "asking" : ""}`} onClick={() => setChatOpen(true)} title={chats.asking.size > 0 ? "turri is asking you something" : `talk to turri (${keys("J")})`}>
                <Jellyfish size={14} swimming={false} /> turri{chats.asking.size > 0 && " · asks"}
              </button>
            )}
            <div className="segmented" role="tablist">
              {VIEWS.map((name) => (
                <button
                  key={name}
                  role="tab"
                  aria-selected={view === name}
                  className={`${view === name ? "on" : ""} ${name === "preview" && invited ? "testing" : ""}`}
                  onClick={() => (name === "preview" && invited ? watch() : setView(name))}
                  title={name === "preview" && invited ? "turri is testing - watch it" : undefined}
                >
                  {name === "spec" ? <PlainName /> : name}
                </button>
              ))}
            </div>
            <div className="toolbar-actions">
              {/* Only turri halts a pulse: while one regenerates this module, Regenerate waits for it. */}
              <button
                className="button primary regenerate-open"
                disabled={spec === null || !spec.ok || runningFor(spec.module) !== undefined}
                onClick={() => setChoosing(true)}
                title={spec && runningFor(spec.module) ? "turri is regenerating this module" : "regenerate this module from scratch - alone, or with its whole chain"}
              >
                regenerate…
              </button>
              {/* Its conformance tests from scratch - alone, or its whole chain's - as regenerate… is its code's. */}
              <button
                className="button conform-open"
                disabled={spec === null || !spec.ok || runningFor(spec.module) !== undefined}
                onClick={openConform}
                title={spec && runningFor(spec.module) ? "turri is regenerating this module" : "conform this module from scratch - alone, or with its whole chain"}
              >
                conform…
              </button>
              <RunningPulses running={running} onOpen={(id) => (setDive(true), showPulse(id))} />
              {/* The dive - and ! once a pulse failed, until it is shown. */}
              <button
                className="icon-button dive-open"
                onClick={() => setDive(true)}
                title={unseenFailed.length > 0 ? `${unseenFailed.length === 1 ? "a pulse" : `${unseenFailed.length} pulses`} failed - see why, in the dive (${keys("2")})` : `dive: every pulse, its plan, trace and cost (${keys("2")})`}
                aria-label="dive"
              >
                <Icon name="bolt" />
                {unseenFailed.length > 0 && <span className="tab-failed" aria-label="a pulse failed">!</span>}
              </button>
              <button className="icon-button sidebar-toggle" onClick={toggleSidebar} title={`${sidebarOpen ? "hide" : "show"} the files (${keys("B")})`} aria-label={sidebarOpen ? "hide the files" : "show the files"} aria-pressed={sidebarOpen}>
                <Icon name="sidebar" />
              </button>
            </div>
          </header>

          <section className="content" tabIndex={-1}>
            {/* In the dive, no view: each comes back as it does from another view. */}
            {dive ? null : view === "preview" ? (
              // A sheet over the window would be under the pane: while one is open, the pane steps aside.
              <PreviewView key={project.dir} dir={project.dir} covered={plan !== null || doctorOpen || signIn !== null || creating || choosing || conformingAgain || switching !== null || switcher || settingsOpen || projectSettingsOpen || about !== null || guide} pane={pane} onPane={openPane} specs={project.specs} launches={launchList} onTry={(action) => ((following.current = true), void act(action))} onSentinel={(module, funcIds) => void checkBySentinel(module, funcIds)} testing={testing && (testingIn === null || testingIn === pane)} testingIn={testing ? testingIn : null} tested={tested} />
            ) : view === "stdlib" ? (
              <StdlibView
                key={project.dir}
                selected={template}
                reveal={reveal !== null && reveal.file === template ? reveal : undefined}
                onSelect={setTemplate}
                onOpenSpec={(path) => {
                  setSelected(path);
                  setView("spec");
                }}
              />
            ) : file !== null ? (
              <FileView key={file} root={project.dir} file={file} reveal={reveal?.file === file ? reveal : undefined} onDirty={setDirty} saveRef={saveRef} say={say} onOpen={openLink} onFollow={(followed, point) => void follow(file, followed, point)} />
            ) : tests !== null ? (
              <SpecView
                key={tests.file}
                spec={{ file: tests.file, rel: tests.rel, ok: tests.error === undefined, module: tests.module ?? "", requires: [], functionalSpecs: [], ...(tests.error !== undefined ? { error: tests.error } : {}) }}
                tests={tests}
                onShowSpec={() => tests.moduleFile !== null && tests.line !== null && showAt({ file: tests.moduleFile, line: tests.line, module: tests.module ?? "", stdlib: false })}
                onShowModule={() => tests.moduleFile !== null && setSelected(tests.moduleFile)}
                reveal={reveal?.file === tests.file ? reveal : undefined}
                onSaved={() => void refreshProject()}
                onDirty={setDirty}
                saveRef={saveRef}
                onRegenerate={() => {}}
                onConform={() => {}}
                conformanceTests={project.specs.find((each) => each.file === tests.moduleFile)?.conformanceTests !== false}
                onOpen={openLink}
                onFollow={(followed, point) => void follow(tests.file, followed, point)}
                onOpenTests={(file, line) => showAt({ file, line, module: tests.module ?? "", stdlib: false })}
                onWriteScenarios={() => {}}
                say={say}
              />
            ) : spec === null ? (
              project.specs.length === 0 && (
                <Empty icon="doc" title="no ***plain yet">
                  tell turri what you want to build. it writes the first <PlainName /> with you, then builds the code from it.
                  {/* What its code starts from: an existing codebase, files to use - base-folder:, through /settings. */}
                  <span className="empty-start">
                    {typeof project.settings["base-folder"] === "string" ? (
                      <>
                        its code starts from <code>{project.settings["base-folder"]}</code> ·{" "}
                      </>
                    ) : (
                      "building on existing code, or files to use - images, fonts? "
                    )}
                    <ChooseFolder
                      root={project.dir}
                      label={typeof project.settings["base-folder"] === "string" ? "another folder…" : "start from a folder…"}
                      onChosen={(path) => void window.turri.call("sendChat", { text: `/settings base-folder ${path}` }).catch((error) => say(engineSaid(error), "error"))}
                    />
                  </span>
                </Empty>
              )
            ) : (
              <SpecView
                key={spec.file}
                spec={spec}
                running={runningFor(spec.module)}
                base={status.modules.find((module) => module.plainFile === spec.file || module.module === spec.module)?.base}
                reveal={reveal?.file === spec.file ? reveal : undefined}
                onSaved={(next: Spec) => setProject((now) => now && { ...now, specs: now.specs.map((entry) => (entry.file === next.file ? next : entry)) })}
                onDirty={setDirty}
                saveRef={saveRef}
                onRegenerate={(funcIds) => void regenerate(funcIds?.length ? { how: "again", funcIds } : undefined)}
                onConform={(funcIds) => {
                  // One functional spec with no scenarios: the chat writes them first, then conforms it - conformance
                  // tests turned on first when they are off, as /conform does, asking for them being the person's yes.
                  const one = funcIds?.length === 1 ? spec.functionalSpecs.find((entry) => entry.funcId === funcIds[0]) : undefined;
                  if (one !== undefined && one.scenarios.conformance.length + one.scenarios.acceptance.length === 0)
                    void (async () => {
                      if (spec.conformanceTests === false && !(await turnOnConformance(spec.file, false))) return;
                      await act({ kind: "conform", title: `${spec.module}:${one.funcId}`, detail: "its testing scenarios written first", prompt: `Write testing scenarios for ${spec.module}:${one.funcId}, then write and run its conformance tests.` });
                    })();
                  else void conform(funcIds);
                }}
                conformanceTests={spec.conformanceTests !== false}
                onOpen={openLink}
                onFollow={(followed, point) => void follow(spec.file, followed, point)}
                onOpenTests={(file, line) => showAt({ file, line, module: spec.module, stdlib: false })}
                onWriteScenarios={(funcId) => void act({ kind: "scenarios", title: `${spec.module}:${funcId}`, prompt: `Write testing scenarios for ${spec.module}:${funcId}.` })}
                say={say}
              />
            )}
          </section>
          <StatusPanel
            problems={plainProblems}
            problemsAsked={problemsAsked}
            notifications={notifications}
            notices={chats.notices.filter((shown) => !putAway.has(shown.notice.id))}
            onAnswerNotice={({ notice }, answer) =>
              window.turri.call<string>("answerNotice", { id: notice.id, answer }).then(
                (did) => {
                  // Answered already, superseded, or gone with its session: nothing to do, and it is let go.
                  if (did === "over" || did === "missing") {
                    chats.noticeGone(notice.chat, notice.id);
                    say("that notice is over already - nothing was done.");
                  }
                  // Ignore, on one turri says may not be: it stays open, to answer another way.
                  if (did === "refused") say("this notice cannot be ignored - choose what to do, or dismiss it.");
                  return did;
                },
                (error) => {
                  say(engineSaid(error), "error");
                  throw error;
                },
              )
            }
            onPutAway={(id) => setPutAway((now) => new Set(now).add(id))}
            pulseOf={(id) => {
              const pulse = jobs.get(id) ?? earlier.flatMap((run) => run.pulses).find((each) => each.id === id);
              return pulse === undefined ? undefined : { title: pulse.title ?? pulse.summary };
            }}
            onOpenPulse={(id) => showSentinel.current(id)}
            sentinelNow={sentinelNow}
            focus={focusNotice}
            onOpenFile={(path) => {
              setSelected(path);
              setView("spec");
            }}
            onDismiss={(id) => setNotifications((now) => now.filter((note) => note.id !== id))}
            onClear={(tab) => {
              // A tab's own: the sentinel's notifications with its notices that have ended, or the window's.
              setNotifications((now) => now.filter((note) => (note.source === "sentinel") !== (tab === "sentinel")));
              if (tab === "sentinel") setPutAway((now) => new Set([...now, ...chats.notices.filter((shown) => shown.ended !== undefined).map((shown) => shown.notice.id)]));
            }}
          />
          {uses !== null && (
            <ConceptUses
              {...uses}
              onGo={(use) => {
                setUses(null);
                showAt(use);
              }}
              onClose={() => setUses(null)}
            />
          )}
        </main>

        {sidebarOpen && (
          // The files' left edge, against the views: drag it to make them wider or thinner, double-click it for the width they start at.
          <div
            className="files-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label="resize the files"
            title="drag to resize the files - double-click to reset"
            onPointerDown={(event) => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              setResizing(true);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) setFilesWidth(clampFiles(window.innerWidth - event.clientX, chatOpen ? chatShown : 0));
            }}
            onPointerUp={(event) => {
              event.currentTarget.releasePointerCapture(event.pointerId);
              setResizing(false);
            }}
            onDoubleClick={() => setFilesWidth(FILES_WIDTH)}
          />
        )}
        {sidebarOpen && (
          <aside className="sidebar">
            <div className="project-name" title={project.dir}>
              <span>{project.name}</span>
            </div>
            <div className="sidebar-section">files</div>
            <FileTree
              root={project.dir}
              specs={project.specs}
              testPlainFiles={project.testPlainFiles}
              selected={selected}
              debug={project.settings.debug === true}
              isRunning={(module) => runningFor(module) !== undefined}
              onSelect={(path) => {
                setSelected(path);
                setView("spec");
              }}
            />
            <div className="sidebar-footer">
              {problems(machine).length > 0 && (
                <button className="link machine-wanting" onClick={() => (setDoctorModels(false), setDoctorOpen(true))} title={problems(machine).map((check) => `${check.name}: ${check.detail}`).join("\n")}>
                  <Icon name="warn" size={12} /> {toSeeTo(problems(machine))}
                </button>
              )}
              <TurriVersionLine />
            </div>
          </aside>
        )}

        {choosing && spec !== null && (
          <RegenerateSheet
            spec={spec}
            onClose={() => setChoosing(false)}
            onRegenerate={(how) => {
              setChoosing(false);
              void regenerate(how);
            }}
          />
        )}
        {conformingAgain && spec !== null && (
          <ConformSheet
            spec={spec}
            onClose={() => setConformingAgain(false)}
            onConform={(chain) => {
              setConformingAgain(false);
              void conform(undefined, chain ? "chain" : "module");
            }}
          />
        )}
        {plan !== null && plan !== "loading" && <PlanSheet plan={plan} onClose={() => setPlan(null)} onRegenerate={() => (setPlan(null), void regenerate())} />}
        <NewRelease />
        {stopped && project && (
          <div className="toast error engine-stopped" role="alert">
            <Icon name="warn" />
            <span>the turri engine stopped, and what it was running with it.</span>
            <button
              className="button"
              disabled={stopped === "starting"}
              onClick={() => {
                setStopped("starting");
                window.turri.openProject(project.dir).then(
                  (summary) => opened(summary as Project | null),
                  (error) => {
                    setStopped("stopped");
                    say(String((error as Error).message ?? error), "error");
                  },
                );
              }}
            >
              {stopped === "starting" ? "starting…" : "start it again"}
            </button>
          </div>
        )}
      </div>
      {dive && (
        <DiveScreen project={project.name} asking={chats.asking.size > 0} running={running.length > 0} testing={testing} onWatch={watch} onLeave={() => setDive(false)}>
          <WorkView
            status={status}
            jobs={allJobs}
            earlier={earlier}
            specs={project.specs}
            tests={{ dirs: project.testDirs, files: project.testPlainFiles }}
            renamed={renamed}
            opened={openPulses}
            onToggle={(id) =>
              setOpenPulses((now) => {
                const next = new Set(now);
                if (!next.delete(id)) next.add(id);
                return next;
              })
            }
            focus={focusPulse}
            onRevealed={() => setFocusPulse((now) => now && { ...now, reveal: false })}
            sentinel={sentinelWork}
            sentinelRunning={chats.sentinel?.tools ?? NO_TOOLS}
            notices={chats.notices.filter((shown) => !putAway.has(shown.notice.id))}
            onShowNotice={(id) => {
              setDive(false);
              setFocusNotice({ id, at: Date.now() });
            }}
            onInvestigate={(failed) => {
              setDive(false);
              setChatOpen(true);
              window.turri.call("investigate", failed).catch((error) => say(engineSaid(error), "error"));
            }}
            launches={launchList}
            onRegenerate={(file) => {
              setChatOpen(true);
              window.turri.call("regenerate", { file }).catch((error) => say(engineSaid(error), "error"));
            }}
            readPlain={readPlain}
            debug={project.settings.debug === true}
            onShowInSpec={showInSpec}
          />
        </DiveScreen>
      )}
      {switching !== null && (
        <div className="switching" role="status">
          <Spinner /> opening {switching.name}…
        </div>
      )}
      {guide && (
        <GettingStartedSheet
          onSignIn={() => setSignIn({ provider: null })}
          onNew={() => (setGuide(false), setCreating(true))}
          onDoctor={() => (setDoctorModels(false), setDoctorOpen(true))}
          onClose={() => setGuide(false)}
        />
      )}
      {newProject}
      {projectSwitcher}
      {doctorSheet}
      {authSheet}
      {settingsSheet}
      {projectSettingsSheet}
      {aboutSheet}
    </>
  );
}

/** What the engine said went wrong, without Electron's wrapping of it. */
/**
 * What runs now, in the window's header: regenerating and conformance testing, each in its kind's colour - pink what
 * is regenerated, cyan what is conformance tested - with the building loader and the modules it is on, the stage too
 * when one runs. A click opens the oldest of them in regen. Nothing while nothing runs.
 */
function RunningPulses({ running, onOpen }: { running: Job[]; onOpen: (id: string) => void }) {
  const kinds = [
    { kind: "regenerate", name: "regenerating", jobs: running.filter((job) => job.kind !== "conformance") },
    { kind: "conformance", name: "conformance testing", jobs: running.filter((job) => job.kind === "conformance") },
  ].filter((each) => each.jobs.length > 0);
  if (kinds.length === 0) return null;
  return (
    <div className="running-pulses" role="status" aria-label="what runs now">
      {kinds.map(({ kind, name, jobs }) => {
        const oldest = [...jobs].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))[0]!;
        const modules = [...new Set(jobs.map((job) => job.module).filter((module): module is string => typeof module === "string" && module !== ""))];
        const stage = jobs.length === 1 ? oldest.stage : undefined;
        const each = jobs.map((job) => [job.module, job.pulse !== undefined ? `pulse ${job.pulse}` : null, job.stage].filter(Boolean).join(" · "));
        return (
          <button key={kind} className={`running-pulse ${kind}`} onClick={() => onOpen(oldest.id)} title={`${name}: ${each.join("; ")} - open in regen`}>
            <Spinner />
            <span className="running-what">
              {name}
              {modules.length > 0 && <span className="running-modules"> {modules.join(", ")}</span>}
              {stage !== undefined && stage !== "" && <span className="running-stage muted"> · {stage}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function engineSaid(error: unknown) {
  return String((error as Error).message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}
