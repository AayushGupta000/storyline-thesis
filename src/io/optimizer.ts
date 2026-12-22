/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Client for the local crossing-minimization backend (server/ilp-server.js).
 */

import { OptimizerConfig } from "../model/OptimizerConfig";

export type OptimizationStats = {
  skipped?: boolean,
  formulation?: string,
  crossingsBefore: number,
  crossingsAfter: number,
  solverCrossings?: number | null,
  lowerBound?: number | null,
  gap?: number | null,
  optimal?: boolean,
  timedOut?: boolean,
  solverTime?: number | null,
  wallTime?: number,
  numCharacters?: number,
  numSolverLayers?: number,
};

export type OptimizationResult =
  | { kind: 'pass', master: string, stats: OptimizationStats }
  | { kind: 'error', msg: string, log?: string };

export type BackendHealth = { kind: 'checking' } | { kind: 'ok', solver: string } | { kind: 'unavailable', msg: string };

export const checkBackend = async (): Promise<BackendHealth> => {
  try {
    const resp = await fetch("api/health", { cache: "no-store" });
    if (!resp.ok) { return { kind: 'unavailable', msg: `backend answered ${resp.status}` }; }
    const json = await resp.json();
    return json.ok
      ? { kind: 'ok', solver: json.solver }
      : { kind: 'unavailable', msg: `solver binary not found at ${json.solver}` };
  } catch {
    return { kind: 'unavailable', msg: "backend not reachable (start it with: npm run serve)" };
  }
};

// --- background jobs (intermediate solutions) --------------------------------------------

export type SolutionEntry = {
  index: number,
  /** crossings of the drawn ordering (recounted; Gurobi's objective may overstate it for heuristic solutions) */
  crossings: number,
  objective: number | null,
  /** selection jobs only: crossings of the selection, and all crossings that the job can change */
  selected?: number,
  local?: number,
  /** seconds after the job started */
  foundAt: number,
  master: string,
};

export type JobStatus = 'running' | 'done' | 'stopped' | 'error';

export type JobView = {
  id: string,
  status: JobStatus,
  fileName: string,
  formulation: string,
  timeLimit: number,
  crossingsBefore: number,
  /** selection jobs only, see SolutionEntry */
  selectedBefore?: number,
  localBefore?: number,
  elapsed: number,
  totalSolutions: number,
  solutions: SolutionEntry[],
  stats: OptimizationStats | null,
  error: { msg: string, log?: string } | null,
};

export type JobStart = { kind: 'pass', job: JobView } | { kind: 'error', msg: string };

const start = async (url: string, body: object): Promise<JobStart> => {
  let resp: Response;
  try {
    resp = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { kind: 'error', msg: "Could not reach the optimization backend. Is it running (npm run serve)?" };
  }
  try {
    const json = await resp.json();
    return json.ok ? { kind: 'pass', job: json.job } : { kind: 'error', msg: json.error ?? "unknown error" };
  } catch {
    return { kind: 'error', msg: `The optimization backend answered with status ${resp.status}.` };
  }
};

/** Minimize the crossings of a whole storyline. */
export const startJob = (master: string, fileName: string, options: OptimizerConfig) =>
  start("api/jobs", { master, fileName, options });

export type SelectionRequest = {
  master: string,
  characters: string[],
  span: readonly [number, number],
  margin: number,
  weight: '1' | '3' | '10' | 'strict',
  timeLimit: number,
  /** Gurobi random seed (the one chosen on the start page) */
  seed: number,
};

/** Re-optimize a window of layers around a selection; its solutions improve the weighted objective step by step. */
export const startSelectionJob = (req: SelectionRequest) =>
  start("api/selection-jobs", { ...req, weight: req.weight === 'strict' ? 'strict' : Number(req.weight) });

/** Ask for the state of a job; `from` = number of solutions already received (only newer ones are sent). */
const pollJob = async (id: string, from: number): Promise<JobView | null> => {
  try {
    const resp = await fetch(`api/jobs/${id}?from=${from}`, { cache: "no-store" });
    const json = await resp.json();
    return json.ok ? json.job : null;
  } catch {
    return null;
  }
};

/**
 * Poll a job until it is no longer running. `onUpdate` gets the job with all solutions found so far;
 * once `isCurrent` returns false, polling ends without further updates.
 */
export const followJob = async (initial: JobView, intervalMs: number, isCurrent: () => boolean, onUpdate: (job: JobView) => void) => {
  let job = initial;
  let failures = 0;
  onUpdate(job);
  while (job.status === 'running') {
    await new Promise(r => setTimeout(r, intervalMs));
    if (!isCurrent()) { return; }
    const news = await pollJob(job.id, job.solutions.length);
    if (!isCurrent()) { return; }
    if (news) {
      failures = 0;
      job = { ...news, solutions: [...job.solutions, ...news.solutions] };
    } else if (++failures * intervalMs >= 6000) {
      job = { ...job, status: 'error', error: { msg: "Lost the connection to the optimization backend." } };
    }
    onUpdate(job);
  }
};

/** Stop the solver; the solutions found so far stay available. */
export const stopJob = async (id: string) => {
  try { await fetch(`api/jobs/${id}`, { method: "DELETE", keepalive: true /* also while leaving the page */ }); } catch { /* backend gone: nothing to stop */ }
};

export const optimizeCrossings = async (
  master: string, fileName: string, options: OptimizerConfig, signal: AbortSignal,
): Promise<OptimizationResult> => {
  let resp: Response;
  try {
    resp = await fetch("api/optimize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ master, fileName, options }),
      signal,
    });
  } catch (err) {
    if (signal.aborted) { throw err; }
    return { kind: 'error', msg: "Could not reach the optimization backend. Is it running (npm run serve)?" };
  }
  let json: any;
  try { json = await resp.json(); }
  catch { return { kind: 'error', msg: `The optimization backend answered with status ${resp.status}.` }; }
  return json.ok
    ? { kind: 'pass', master: json.master, stats: json.stats }
    : { kind: 'error', msg: json.error ?? "unknown error", ...(json.log ? { log: json.log } : {}) };
};
