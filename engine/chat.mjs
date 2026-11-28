// The conversations: pi's agent sessions with turri in them - the same chats `turri` opens in the terminal, their tools,
// slash commands, rules and skills - with the window in place of the terminal. One turri session a project (the core's
// createTurri), holding up to nine chats, each its own history and model on the session's one job registry and work
// loop. The window is the session's front end (the core's Frontend): what turri would put to a person - its questions,
// pi's dialogs, its notices and its working line - comes here as UI calls and events, and goes to the window as events,
// each with the chat it is of.
import { core, system } from "./turri.mjs";
import { browserExtension, browserTools } from "./browser.mjs";
import { terminalExtension, terminalTools } from "./terminal.mjs";
import { APP_SURFACE, SENTINEL_SURFACE, withWhere } from "./app.mjs";
import { APP_ACTION, APP_CHANGES, APP_DECISION, APP_WORK, APP_WORKED, entryItem, noticeDecision, normalise, transcript } from "./entries.mjs";
import { viaClaudeCode } from "./auth.mjs";
import { progressView } from "./progress.mjs";

/**
 * Start turri's session in the folder the engine works in, with its first chat. `client` says who runs it - the app, its
 * version - for turri's banner and ledger; `emit` sends an event to the window; `onEvent` hears every event of the
 * session's, after what is the chats' own is done here; `ask` puts a question of a chat's to the person there and resolves
 * with the answer (undefined when they dismiss it); `browser` and `terminal` ask the window's preview - its browser pane,
 * its terminal - for one of the browser or terminal tools' actions; `whereNow` says what the person has open in the
 * window; `harnessModel` what the project's chats talk on; `reveal` shows what turri asks the window to (`/pulses`);
 * `onStep` is called as each tool of a chat ends, and as it settles; `onChats` with the chats, as they change; `replies`
 * is told as each reply of a chat's begins and ends, and gives what it changed of the ***plain (engine.mjs).
 */
export async function startSession({ client, emit, onEvent, ask, browser, terminal, whereNow, harnessModel, reveal, onStep, onChats, replies }) {
  process.env.PI_SKIP_VERSION_CHECK = "1";
  /** The chats the window is told of, by id. */
  const chats = new Map();
  /** A chat's events, each with its id. */
  const says = (id) => (event, data) => emit(event, { chat: id, data });
  /** The chat an extension's event is of, by its session. */
  const chatFor = (ctx) => [...chats.values()].find((each) => each.session.sessionManager === ctx?.sessionManager);
  // The window is told when a chat's model changes - /settings switches it as it runs.
  const modelWatch = (api) =>
    api.on("model_select", ({ model }, ctx) => {
      const chat = chatFor(ctx);
      if (chat !== undefined) says(chat.id)("chat:model", { model: `${model.provider}/${model.id}` });
    });
  // A reply's tools wait for the checkpoint of the project as it began: what they change is the reply's, however soon
  // the model calls them. What is said while turri answers is heard in the same run of pi's - not a new one - once it
  // has answered: the reply before it ends there, its changes shown before what is said is.
  const replyBegun = (api) => {
    api.on("tool_call", async (_event, ctx) => {
      await chatFor(ctx)?.begun();
    });
    api.on("message_start", async (event, ctx) => {
      await chatFor(ctx)?.said(event.message);
    });
  };
  // A Claude subscription is left out of the app (auth.mjs): a project whose harness-model is Claude Code's has its
  // chats send nothing to a model, as turri itself refuses a harness-model it cannot reach - what is typed, a skill, a
  // prompt template, what a command sends: pi hears each as input after the extension commands, which run.
  const subscriptionGuard = (api) =>
    api.on("input", (_event, ctx) => {
      const chat = chatFor(ctx);
      return chat?.refused() ? { action: "handled" } : { action: "continue" };
    });
  // The preview's tools, made once: every chat has them, and the sentinel - which turri refuses any tool not its own or
  // given it - is given the same, to test what is launched with. pi keeps the first registered under a name, so in its chat
  // the two are one.
  const browsing = browserTools(browser);
  // A command line turri types at the terminal's prompt is checked as one it runs: it installs nothing.
  const trying = terminalTools(terminal, { machineChange: system.machineChange, machineChangeReason: system.machineChangeReason });
  const extensions = [browserExtension(browsing), terminalExtension(trying), modelWatch, subscriptionGuard, replyBegun];

  /** Each chat's role, as turri tells of it: the sentinel's, or none - a chat the person talks in. */
  const roles = new Map();
  const follow = (id, session, earlier) => {
    const chat = followChat({ id, session, harnessModel, person: () => roles.get(id) === undefined, emit: says(id), sendWhole: emit, onStep, replies, earlier });
    chats.set(id, chat);
    return chat;
  };
  /**
   * What turri says now of a chat that cannot be on harness-model (`outOfReach`): it says it as the chat opens, before
   * the chat is followed here, and the `outOfReach` event after that only as it changes.
   */
  const outOfReachOf = (id) => {
    try {
      return turri.chats.get(id)?.outOfReach() ?? null;
    } catch {
      return null;
    }
  };
  /** A chat's session as turri has it now - none while it is still opening, or once it is closed. */
  const sessionOf = (id) => {
    try {
      return turri.chats.get(id)?.session;
    } catch {
      return undefined;
    }
  };
  /**
   * A chat's session replaced, its id kept - the sentinel's, fresh for each pulse it checks: the new one followed in place
   * of the old, after what the old one said - its earlier pulses - which the window keeps showing in regen. The old one
   * is let go by then: what it said is read while it still can be, else left out.
   */
  const renewed = (id) => {
    const fresh = sessionOf(id);
    if (fresh === undefined) return;
    const before = chats.get(id);
    let earlier = [];
    try {
      earlier = before?.history() ?? [];
    } catch {
      /* let go with nothing left to read */
    }
    before?.stop();
    follow(id, fresh, earlier).reach(outOfReachOf(id));
  };
  // The chats as turri tells of them: one closed let go, and one opened followed - whoever opened it. turri opens the
  // sentinel's itself, in the background, as a pulse finishes: followed here, or the window would have its tab and none
  // of what it says. One turri lists while it is still opening - its session not made yet - is left out: the window hears
  // of it once it is followed, and asks of it only then.
  const followed = () => turri.chats.list().filter((chat) => chats.has(chat.id));
  const tell = () => {
    const now = turri.chats.list();
    for (const [id, chat] of chats) {
      if (now.some((each) => each.id === id)) continue;
      chat.stop();
      chats.delete(id);
    }
    for (const info of now) {
      roles.set(info.id, info.role);
      const opened = chats.has(info.id) ? undefined : sessionOf(info.id);
      if (opened !== undefined) follow(info.id, opened).reach(outOfReachOf(info.id));
    }
    onChats(followed());
  };

  /** What of the session's events is the chats': each said to the window of the chat it is of. */
  const heard = (event) => {
    switch (event.type) {
      case "chats":
        return turri !== undefined && tell();
      case "chatSession":
        return turri !== undefined && renewed(event.chat);
      case "outOfReach":
        return chats.get(event.chat)?.reach(event.outOfReach);
      // A skill's place in its phases, as the window draws it above the chat's message box: null as it ends.
      case "skillProgress":
        return emit("chat:progress", { chat: event.chat ?? turri?.chats.focused(), data: progressView(event.progress) });
      // The sentinel's notices - each drawn as a card in the chat it names, and answered there - and its conclusions.
      case "notice":
        return emit("chat:notice", { chat: event.notice.chat, data: event.notice });
      case "noticeOver":
        return emit("chat:noticeOver", { chat: event.notice.chat, data: event.notice });
      case "concluded":
        return emit("chat:concluded", { chat: event.chat, data: { ...event.conclusion, chat: event.chat } });
    }
  };

  let turri;
  turri = await core.createTurri({
    client,
    frontend: {
      // turri is told it is in the app: the window's views where the terminal's would be, and what the person has open now.
      surface: APP_SURFACE,
      systemPrompt: (prompt) => withWhere(prompt, whereNow()),
      extensions,
      // A chat's questions, put in the window - a choice of options, or words to type - with the chat they are of: one
      // asked outside any chat in the chat shown. Each is turri's to decline (ctrl+c), and over when its signal says so -
      // declined, or its turn stopped.
      ask: (question, { chat, signal }) =>
        ask(chat ?? turri?.chats.focused() ?? followed()[0]?.id, { kind: question.kind, title: question.title, ...(question.kind === "select" ? { options: question.options } : {}), message: question.context }, { turri: true, signal }),
      // turri makes each chat's pi session, and the window answers what its extensions ask of the UI.
      sessions: { kind: "managed", ui: (id) => uiContext({ emit: says(id), ask: (question, signal) => ask(id, question, { signal }) }) },
      reveal,
      // A pulse that landed and the sentinel's conclusions are the window's to say - its notifications: the person's
      // chat is told, for when they ask, but starts no turn to say it again. The sentinel's notices are its cards.
      shows: { pulseEnds: true, notices: true },
      // The sentinel's tools, and where the person watches it use them.
      sentinel: { tools: [...browsing, ...trying], surface: SENTINEL_SURFACE },
    },
    onEvent: (event) => {
      heard(event);
      onEvent(event);
    },
  });

  /** The chat shown's id, as turri has it - the first followed when it has none. */
  const shownId = () => turri.chats.focused() ?? followed()[0]?.id;
  const open = async () => {
    const chat = await turri.chats.open();
    if (!chats.has(chat.id)) follow(chat.id, chat.session).reach(outOfReachOf(chat.id));
    tell();
    return chat.id;
  };
  // Made after the session tells of its chats: each is followed as it is opened.
  await open();
  return {
    session: turri,
    chats: followed,
    chat: (id) => chats.get(id),
    shown: () => chats.get(shownId()) ?? [...chats.values()][0],
    open,
    close: (id) => turri.chats.close(id),
    focus: (id) => turri.chats.focus(id),
    /**
     * What a chat is doing stopped - its turn, a ! command, a compaction, a retry (the core's `Chat.stop`) - and what waited
     * to be heard put back in its message box: `stopped`, or `idle` when it was doing nothing. Only that chat, and never
     * the session: that ends with the project's window.
     */
    stop: async (id) => {
      const chat = turri.chats.get(id);
      if (chat === undefined) return "missing";
      const did = await chat.stop();
      if (did === "stopped") chats.get(id)?.restore();
      return did;
    },
    // ctrl+c at a question of turri's: declined - every one it asks, the turn going on.
    decline: (id) => turri.chats.get(id)?.decline(),
    // What the person decided, kept in the chat it sets to work as their box - written before turri's own hidden message
    // for the turn, so it comes first - then answered.
    answerNotice: (id, answer) => {
      const notice = turri.notices.list().find((each) => each.id === id);
      const decided = noticeDecision(notice, answer);
      if (decided !== undefined) chats.get(notice.chat)?.decided(decided);
      return turri.notices.answer(id, answer);
    },
    /** The person's chats put on harness-model as it is now - after a sign-in, or a change of it - each not on it yet. */
    onHarnessModel: async () => {
      await turri.chats.onHarnessModel();
      for (const chat of chats.values()) chat.reach(outOfReachOf(chat.id));
    },
    dispose: () => turri.dispose(),
  };
}

/**
 * One chat, as the window follows it: what its session does, sent as events, and what the window asks of it. `emit`
 * says an event of this chat's; `sendWhole` one of the window's own. `person` says whether it is a chat the person
 * talks in - not the sentinel's, whose model is turri's to choose (models.sentinel).
 */
function followChat({ id, session, harnessModel, person, emit, sendWhole, onStep, replies, earlier = [] }) {
  // harness-model as it cannot be reached here, while it cannot - no credentials for its provider, or no such model, as
  // turri says (`outOfReach`); or Claude Code's, which the app leaves out: the window says so, and the chat sends nothing
  // to a model meanwhile - turri refuses the one, this chat's guard the other.
  let outOfReach = null;
  let unreachable = null;
  /** The provider's name, as pi lists it: the window says it. */
  const nameOf = (provider) => {
    try {
      return session.modelRuntime.getProviders?.().find((each) => each.id === provider)?.name ?? provider;
    } catch {
      return provider;
    }
  };
  /** Whether harness-model is Claude Code's, which the app leaves out: what it is, as the window says it. */
  const subscription = () => {
    if (!person()) return null;
    const wanted = (harnessModel() ?? "").replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "");
    return viaClaudeCode(wanted) ? { model: wanted, provider: null, name: nameOf("claude-code"), why: "subscription" } : null;
  };
  /** What the window says of it, told again when that changed: turri's `outOfReach` given, or as last told. */
  const reach = (told = outOfReach) => {
    outOfReach = told ?? null;
    const now = subscription() ?? (outOfReach === null ? null : { model: outOfReach.model, provider: outOfReach.why === "signed-out" ? outOfReach.provider : null, name: nameOf(outOfReach.provider), why: outOfReach.why });
    if (JSON.stringify(now) === JSON.stringify(unreachable)) return;
    unreachable = now;
    emit("chat:unreachable", now);
  };
  /** Whether what would reach a model now is refused: said in the chat when it is. turri refuses and says its own. */
  const refused = () => {
    if (subscription() === null) return false;
    emit("chat:notify", { level: "error", text: `nothing was sent: ${unreachable?.model ?? "harness-model"}, the model this project talks to, is a Claude subscription's - not offered here: choose another harness-model in the project's settings.` });
    return true;
  };

  let lastDelta = 0;
  /** The turns buttons asked for while it answered, not heard yet: shown waiting, as what is typed meanwhile is. */
  let waiting = [];
  /** The command a button just ran, its box shown: turri's echo of it, the command as typed, is not said again. */
  let ran = null;
  /**
   * What a button set turri to work on outside any turn - a run of work being planned, its code deleted first from scratch;
   * a command handed on, and how much it has said - while the window shows turri at work: until the plan is made, or what
   * went wrong is said. A command's first line is that it began; its next, or a warning or an error, that it is done.
   */
  let preparing = null;
  const prepared = () => ((preparing = null), emit("chat:preparing", { text: null }));
  const tellWaiting = () => emit("chat:actionsWaiting", waiting.map(({ kind, title, detail }) => ({ kind, title, ...(detail !== undefined ? { detail } : {}) })));
  /** How full the conversation's context is, and what it has cost - its own model's calls, not the pulses'. */
  const stats = () => {
    const usage = session.getContextUsage();
    const { cost, tokens } = session.getSessionStats();
    return { percent: usage?.percent ?? null, tokens: usage?.tokens ?? null, contextWindow: usage?.contextWindow ?? null, cost, spent: tokens.total };
  };
  const tellStats = () => emit("chat:stats", stats());
  /** What waited to be heard, when the turn is stopped: never heard, but put back in the message box, as pi's terminal puts it back in its editor. */
  const restore = () => {
    const { steering, followUp } = session.clearQueue();
    const texts = [...steering, ...followUp];
    if (texts.length > 0) emit("chat:restore", { text: texts.join("\n\n") });
  };
  /**
   * The reply under way: the project as it began - a checkpoint, taken as its first word goes - until it settles. Then
   * what it changed of the ***plain is kept in the chat (`APP_CHANGES`, never sent to the model) and shown under it; a
   * reply that changed none of it, nothing.
   */
  let reply = null;
  /** Whether turri has answered in the reply under way: what is said after that begins the next. */
  let answered = false;
  let followed = true;
  /** The last reply's changes, being worked out and kept: what is said next waits for them, so it comes after them. */
  let closing = Promise.resolve();
  /**
   * The reply begun ended now: the checkpoint taken at once - before any the next reply takes - its changes kept and
   * shown once worked out. The checkpoint, for a reply after it to begin at.
   */
  const ended = (begun) => {
    const at = replies.checkpoint();
    closing = Promise.all([begun, at])
      .then(async ([from, to]) => {
        const changes = await replies.changes(from, to);
        if (changes === null || !followed) return;
        const item = entryItem(session.sessionManager.getEntry(session.sessionManager.appendCustomEntry(APP_CHANGES, changes)));
        if (item) emit("chat:message", item);
      })
      .catch(() => {});
    return at;
  };
  const unsubscribe = session.subscribe((event) => {
    switch (event.type) {
      case "agent_start":
        emit("chat:busy", { busy: true });
        if (replies !== undefined && reply === null) (reply = replies.checkpoint()), (answered = false);
        break;
      case "agent_settled":
        emit("chat:busy", { busy: false });
        if (reply !== null) void ended(reply);
        reply = null;
        // A button's turn still waiting once the chat is done was let go with what it was doing - stopped.
        if (waiting.length > 0) (waiting = []), tellWaiting();
        onStep?.();
        tellStats();
        break;
      case "message_update": {
        // The reply as it is written: sent whole, at most ten times a second.
        const now = Date.now();
        if (now - lastDelta > 100) {
          lastDelta = now;
          emit("chat:streaming", normalise(event.message));
        }
        break;
      }
      case "message_end":
        if (event.message?.role === "assistant") answered = true;
        // A button's turn heard: no longer waiting.
        if (event.message?.role === "custom" && event.message.customType === APP_ACTION && waiting.length > 0) (waiting = waiting.slice(1)), tellWaiting();
        tellStats();
        emit("chat:streaming", null);
        for (const item of [normalise(event.message)].flat()) if (item) emit("chat:message", item);
        break;
      case "tool_execution_start":
        emit("chat:tool", { id: event.toolCallId, name: event.toolName, running: true });
        break;
      case "tool_execution_end":
        emit("chat:tool", { id: event.toolCallId, name: event.toolName, running: false, isError: event.isError === true });
        onStep?.();
        break;
      case "queue_update":
        // What was said while it answered, waiting for its turn to end: shown at once, as pi's terminal shows it.
        emit("chat:queued", { texts: [...event.steering, ...event.followUp] });
        break;
      case "entry_appended": {
        // What the extension puts in the chat outside a turn: a slash command's echo and outcome, a job's announcement.
        const item = entryItem(event.entry);
        const said = event.entry?.type === "custom" && event.entry.customType === "turri_command_outcome" ? event.entry.data : undefined;
        if (preparing !== null && said?.command === preparing.command && said.text !== undefined) {
          preparing.said += 1;
          if (said.level !== "info" || preparing.said >= 2) prepared();
        }
        if (item?.role === "command" && item.text === ran) ran = null;
        else if (item) emit("chat:message", item);
        break;
      }
    }
  });

  return {
    id,
    session,
    /** What it said - after what its sessions before said, the sentinel's earlier pulses: each a session of its own. */
    history: () => [...earlier, ...transcript(session)],
    /** Followed no more: its session replaced by a new one, under the same id, or closed. */
    stop: () => ((followed = false), unsubscribe()),
    /** The checkpoint of the reply under way, once taken - at once when there is none. */
    begun: () => reply ?? undefined,
    /**
     * A message coming into the chat - pi waits for this before it keeps it: one of the person's, or one they see, said
     * once turri has answered in the reply under way, ends that reply there and begins the next - the person's next
     * words heard in the same run of pi's, said while it answered.
     */
    said: async (message) => {
      if (!(message?.role === "user" || (message?.role === "custom" && message.display !== false))) return;
      if (reply !== null && answered) (answered = false), (reply = ended(reply));
      // The reply before it - in this run, or the last - shown first.
      await closing;
    },
    /** What was said while it answered and it has not heard yet: it hears each after its turn. */
    queued: () => [...session.getSteeringMessages(), ...session.getFollowUpMessages()],
    /**
     * Say something to turri: a slash command runs at once, even while it is answering, as in pi's terminal; anything
     * else said while it answers waits, and it hears it after its turn. /login and /logout are pi's terminal's alone -
     * typed here they would go to the model as words - so they open the window's sign-in sheet instead, on the provider
     * named if one is. /pulses opens the window's regen view, as turri asks the window to (Frontend.reveal). Images
     * attached go with it, for the model to see.
     */
    send: (text, images = []) => {
      const signIn = /^\/(?:login|logout)(?:\s+(\S+))?\s*$/.exec(text.trim());
      if (signIn !== null) return sendWhole("auth:open", { provider: signIn[1] ?? null });
      const run = session.prompt(text, { streamingBehavior: "followUp", ...(images.length > 0 ? { images } : {}) });
      Promise.resolve(run).catch((error) => emit("chat:notify", { level: "error", text: error instanceof Error ? error.message : String(error) }));
    },
    /**
     * Ask turri what a button of the window's asks, in the person's place: its prompt goes as their words - heard after
     * the turn, said while it answers - and the chat shows the button's kind and what it asked (`APP_ACTION`), not the
     * prompt. A chat it begins is named by what it asked, as one the person begins is by their first words. Nothing is
     * sent while harness-model cannot be reached: a custom message is no input turri refuses, so it is refused here.
     * core-gap: turri should refuse a turn a front end's own custom message starts (`sendCustomMessage` with
     * `triggerTurn`) while harness-model cannot be reached, as it refuses what is typed - else it reaches pi's own choice of
     * model - or offer a way to send a front end's action as the person's words that it refuses alike.
     */
    act: ({ kind, title, detail, prompt }) => {
      if (refused()) return;
      if (unreachable !== null) return void emit("chat:notify", { level: "error", text: `nothing was sent: ${unreachable.model}, the model this project talks to, cannot be reached here.` });
      if (session.messages.length === 0 && !session.sessionManager.getSessionName?.()) session.setSessionName?.(title);
      if (session.isStreaming) (waiting = [...waiting, { kind, title, detail }]), tellWaiting();
      const message = { customType: APP_ACTION, content: prompt, display: true, details: { kind, title, ...(detail !== undefined ? { detail } : {}) } };
      Promise.resolve(session.sendCustomMessage(message, { triggerTurn: true, deliverAs: "followUp" })).catch((error) => emit("chat:notify", { level: "error", text: error instanceof Error ? error.message : String(error) }));
    },
    /**
     * The box of a button that set turri's work going - regenerate, conform: by its kind (`APP_WORK`, kept in the chat and
     * never sent to the model). Given `working`, the window shows turri at work, in those words, until `worked` says how
     * it went. A chat it begins is named by what it asked.
     */
    box: ({ kind, title, detail, working }) => {
      if (session.messages.length === 0 && !session.sessionManager.getSessionName?.()) session.setSessionName?.(title);
      const item = entryItem(session.sessionManager.getEntry(session.sessionManager.appendCustomEntry(APP_WORK, { kind, title, ...(detail !== undefined ? { detail } : {}) })));
      if (item) emit("chat:message", item);
      if (working !== undefined) (preparing = { work: true }), emit("chat:preparing", { text: working });
    },
    /** What came of the work a button set going, under its box, in turri's words (`APP_WORKED`, never sent to the model). */
    worked: ({ text, level }) => {
      if (preparing?.work === true) prepared();
      const item = entryItem(session.sessionManager.getEntry(session.sessionManager.appendCustomEntry(APP_WORKED, { text, level })));
      if (item) emit("chat:message", item);
    },
    /**
     * One of turri's commands run for a button, as if typed - at once, its echo left out, under the box already shown -
     * the window showing turri at work, in `working`'s words, until the command has said what it started or what went wrong.
     */
    command: (command, working) => {
      if (preparing?.work === true) prepared();
      ran = command;
      (preparing = { command, said: 0 }), emit("chat:preparing", { text: working });
      const run = session.prompt(command, { streamingBehavior: "followUp" });
      Promise.resolve(run).catch((error) => (prepared(), emit("chat:notify", { level: "error", text: error instanceof Error ? error.message : String(error) })));
    },
    /** What the person decided of a notice of the sentinel's: their box, kept in the chat (`APP_DECISION`), never sent to the model. */
    decided: ({ title, detail, prompt, said }) => {
      const entry = session.sessionManager.getEntry(session.sessionManager.appendCustomEntry(APP_DECISION, { title, ...(detail !== undefined ? { detail } : {}), prompt, ...(said ? { said: true } : {}) }));
      const item = entryItem(entry);
      if (item) emit("chat:message", item);
    },
    /**
     * The commands typing / offers, as pi has them: the extension's - /settings, /regenerate, /conform - its prompt
     * templates, and its skills as /skill:<name>. /halt is left out: halting a pulse is turri's alone, not the window's.
     * So is /pulses, whose description speaks of the terminal's side panel and its key: the regen view is the window's.
     */
    commands: () =>
      [
        ...session.extensionRunner.getRegisteredCommands().map((command) => ({ name: command.invocationName, description: command.description })),
        ...session.promptTemplates.map((template) => ({ name: template.name, description: template.description })),
        ...session.resourceLoader.getSkills().skills.map((skill) => ({ name: `skill:${skill.name}`, description: skill.description })),
      ]
        .filter((command) => command.name !== "halt" && command.name !== "pulses")
        .map((command) => ({ name: `/${command.name}`, description: command.description ?? "" }))
        .concat({ name: "/login", description: "sign in to a model provider - with an API key, or a subscription in the browser" }),
    /** What a command offers as its argument is typed - /settings' settings and their values - as pi's editor has it. */
    completions: async (name, prefix) => {
      const command = session.extensionRunner.getRegisteredCommands().find((each) => each.invocationName === name);
      return (await command?.getArgumentCompletions?.(prefix)) ?? [];
    },
    restore,
    reach,
    refused,
    /** harness-model as it cannot be reached here - what, and why - or null. */
    unreachable: () => unreachable,
    model: () => (session.model ? `${session.model.provider}/${session.model.id}` : null),
    stats,
  };
}

/** What turri's extension asks of the UI, answered by the window - and what only a terminal could do, let pass. */
function uiContext({ emit, ask }) {
  const theme = new Proxy(
    {},
    { get: (_target, key) => (key === "fg" || key === "bg" ? (_colour, text) => text : (text) => text) },
  );
  const known = {
    theme,
    // Each put away when its signal says so - pi's dialogs' own - as pi's terminal closes them.
    select: (title, options, given) => ask({ kind: "select", title, options }, given?.signal),
    confirm: async (title, message, given) => (await ask({ kind: "confirm", title, message }, given?.signal)) === true,
    input: (title, placeholder, given) => ask({ kind: "input", title, placeholder }, given?.signal),
    editor: (title, prefill) => ask({ kind: "editor", title, prefill }),
    notify: (message, type = "info") => emit("chat:notify", { level: type, text: message }),
    setStatus: (key, text) => emit("chat:status", { key, text: text ?? null }),
    setWorkingMessage: (message) => emit("chat:working", { text: message ?? null }),
    // A widget of lines, shown as it is; a component of an extension's own, drawn in a terminal, has no window form.
    setWidget: (key, content) => {
      if (content === undefined || Array.isArray(content)) emit("chat:widget", { key, lines: content ?? null });
    },
    setTitle: () => {},
    getToolsExpanded: () => false,
    getEditorText: () => "",
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false }),
    onTerminalInput: () => () => {},
    /**
     * A component of an extension's own, drawn in the terminal - a panel, a picker. turri's questions come through the
     * front end's `ask` instead; the rest have no window form yet, and are closed at once.
     */
    custom: () => Promise.resolve(undefined),
  };
  return new Proxy(known, { get: (target, key) => (key in target ? target[key] : () => undefined) });
}
