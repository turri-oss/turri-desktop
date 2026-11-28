// For the tests, which read a skill's progress as the engine makes it for the window.
export function progressView(
  progress: { skill: string; phases: readonly string[]; current: number; attempt: number; about?: string } | null | undefined,
): { skill: string; phases: Array<{ name: string; state: "done" | "now" | "todo" }>; where: string | null; about: string | null } | null;
