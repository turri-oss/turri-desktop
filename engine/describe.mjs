// A module of the project as the window shows it, in two parts. What it says - its functional specs, what it requires,
// whether it is read at all - is turri's check and graph: there at once. How it stands - which functional specs are
// built and conformance tested, whether its code is regenerated from the ***plain as it is now - is turri's completion
// and drift, which read every module's history beneath it: seconds on a project of many modules, so read apart from
// the window's calls (describe-worker.mjs) and sent as it is known.
import { readFileSync } from "node:fs";
import { basename, relative } from "node:path";
import { plain, project } from "./turri.mjs";

/** Whether a module's functional specs are conformance tested: its own config's conformance-tests: (config.turri.<module>.yaml, or a required module's) over the project's, as turri reads it. */
export function conformanceTestsOn(file) {
  try {
    return project.configForSpec(file).conformanceTests === true;
  } catch {
    return false;
  }
}

/**
 * What a .plain module says, from turri's check of it in its project and turri's graph alone: none of it built yet as far
 * as this knows - `standing` reads that. `graph` is turri's plainGraph of the project, read once for every module
 * described with it.
 */
export function said(projectDir, file, graph) {
  const result = project.checkModule(file);
  const text = readFileSync(file, "utf8");
  const description = /^description:\s*(.+)$/m.exec(text)?.[1]?.trim();
  const base = { file, rel: relative(projectDir, file), ok: result.ok, module: result.moduleName ?? basename(file, ".plain"), description, requires: result.requiredModules ?? [], conformanceTests: conformanceTestsOn(file) };
  // Not read - and, for the old ***plain syntax, turri's next step: to have it converted.
  if (!result.ok) return { ...base, error: result.error, ...(result.nextStep !== undefined ? { nextStep: result.nextStep } : {}), functionalSpecs: [] };
  // Each functional spec's test plain file and its scenarios, as turri's graph binds them: none, and it is not tested.
  const graphed = new Map(graph.items.filter((item) => item.file === file && item.funcId !== undefined).map((item) => [item.funcId, item]));
  const functionalSpecs = [];
  try {
    const [, tree] = plain.plainFileParser(basename(file), plain.resolveTemplateDirs(file), { allowNoFunctionalities: true });
    for (const { funcId, specifications } of plain.iterateFunctionalSpecs(tree, false)) {
      const item = graphed.get(funcId);
      const scenarios = { conformance: item?.scenarios?.conformance ?? [], acceptance: item?.scenarios?.acceptance ?? [] };
      functionalSpecs.push({ funcId, text: specifications[plain.FUNCTIONAL_REQUIREMENTS]?.at(-1) ?? "", built: false, conformed: false, testPlainFile: item?.testPlainFile ?? null, scenarios });
    }
  } catch (error) {
    return { ...base, ok: false, error: error instanceof Error ? error.message : String(error), functionalSpecs: [] };
  }
  // A step of adding tests skipped - scenarios, but no test reqs or no conformance testing script - or a base folder not
  // there: turri says which, and writes no conformance tests there until it is taken.
  return { ...base, warnings: result.warnings ?? [], functionalSpecs };
}

/**
 * How a module said stands, from turri's standing of it (the core's ModuleStanding): its functional specs built and
 * conformance tested, as turri's completion has them - null when it could not say - and, from drift's reports of every
 * codebase in its requires chain, or undefined when drift could not say, whether regenerating what changed would have
 * work to do. A module not read is as it was said.
 */
export function standing(spec, reports, completion) {
  if (!spec.ok) return spec;
  const { file } = spec;
  // A functional spec is completed when the codebase the chain delivers has it, as the spec has it now.
  let incomplete;
  let conformanceTested = 0;
  // The functional specs whose conformance tests are written and pass, as the ***plain has them now, by func-id.
  let tested = new Set();
  let built = false;
  for (const chain of completion ?? []) {
    const own = chain.modules.find((entry) => entry.module === spec.module);
    if (own === undefined) continue;
    incomplete = new Set(own.incomplete);
    built = own.completed > 0;
    conformanceTested = own.conformanceTested;
    tested = new Set(own.tested);
  }
  const functionalSpecs = spec.functionalSpecs.map((entry) => {
    const done = incomplete !== undefined ? !incomplete.has(entry.funcId) : false;
    return { ...entry, built: done, conformed: done && tested.has(entry.funcId) };
  });
  // Whether its code is regenerated from the spec as it is now: what regenerating what changed would have to do.
  const drifted = reports === undefined || reports.some((report) => report.code !== null);
  // Its codebase's base folder against what the codebase started from, when they do not agree - changed since, named
  // differently now, or not there: drift's line, in turri's words. Not kept in step, so said, not done. Only once it has
  // code: before, a base folder not there is the check's warning already.
  const baseFolder = built ? reports?.find((report) => report.plainFile === file && typeof report.baseFolder === "string")?.baseFolder : undefined;
  return { ...spec, built, drifted, conformanceTested, functionalSpecs, ...(baseFolder !== undefined ? { baseFolder } : {}) };
}

/** How one module said stands, given turri's standing of it - or as it was said, when turri has none of it. */
const stoodAs = (spec, answer) => (spec.ok && answer !== undefined ? standing(spec, answer.driftError !== undefined ? undefined : answer.drift, answer.completionError !== undefined ? null : answer.completion) : spec);

/**
 * Every module given, read in the order the window can show it: turri's graph of the project (`heard.graph`), then what
 * each module says (`heard.said`), then how each stands (`heard.stood`), each as it is known - how they stand in one call,
 * where turri reads the whole project at once (projectStanding): each file parsed once, each codebase's record read once.
 */
export function standings(projectDir, files, heard) {
  const graph = plain.plainGraph(projectDir);
  heard.graph?.(graph);
  const specs = files.map((file) => said(projectDir, file, graph));
  for (const spec of specs) heard.said?.(spec);
  const answers = new Map(project.projectStanding(projectDir, files).map((answer) => [answer.plainFile, answer]));
  for (const spec of specs) heard.stood(stoodAs(spec, answers.get(spec.file)));
}

/** One module, what it says and how it stands, read now. */
export function standingOf(projectDir, file, graph) {
  const spec = said(projectDir, file, graph);
  return stoodAs(spec, spec.ok ? project.projectStanding(projectDir, [file])[0] : undefined);
}
