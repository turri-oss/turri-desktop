// A skill's progress as the window draws it, from turri's own data of it (the core's `skillProgress` event): turri
// draws nothing, so the window's line - its phases, where it is in them, what that phase does - is made here.

/**
 * A skill's progress as the window draws it: its phases, each done, the one it is in, or to come; where it is in them
 * (`phase 2 of 3`, and the attempt once a gate sent it back); and what that phase does. A skill of one phase or none has
 * no phases to be partway through: its name, and the attempt. Null once it has ended.
 */
export function progressView(progress) {
  if (progress === null || progress === undefined) return null;
  const again = progress.attempt > 1 ? `attempt ${progress.attempt}` : null;
  if (progress.phases.length <= 1) return { skill: progress.skill, phases: [], where: again, about: null };
  const { phases, current } = progress;
  return {
    skill: progress.skill,
    phases: phases.map((name, at) => ({ name, state: at < current ? "done" : at === current ? "now" : "todo" })),
    where: current < 0 ? "starting" : `phase ${current + 1} of ${phases.length}${again !== null ? `, ${again}` : ""}`,
    about: progress.about || null,
  };
}
