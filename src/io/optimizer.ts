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
  timedOut?: boolean,
  solverTime?: number | null,
  wallTime?: number,
  numCharacters?: number,
  numSolverLayers?: number,
  /** replaces the optimal/gap remark in the summary bar, e.g. for a hand-picked intermediate solution */
  note?: string,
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
  elapsed: number,
  totalSolutions: number,
  solutions: SolutionEntry[],
  stats: OptimizationStats | null,
  error: { msg: string, log?: string } | null,
};

export type JobStart = { kind: 'pass', job: JobView } | { kind: 'error', msg: string };

export const startJob = async (master: string, fileName: string, options: OptimizerConfig): Promise<JobStart> => {
  let resp: Response;
  try {
    resp = await fetch("api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ master, fileName, options }),
    });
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

/** Poll a job; `from` = number of solutions already received (only newer ones are sent). */
export const pollJob = async (id: string, from: number): Promise<JobView | null> => {
  try {
    const resp = await fetch(`api/jobs/${id}?from=${from}`, { cache: "no-store" });
    const json = await resp.json();
    return json.ok ? json.job : null;
  } catch {
    return null;
  }
};

/** Stop the solver; the solutions found so far stay available. */
export const stopJob = async (id: string) => {
  try { await fetch(`api/jobs/${id}`, { method: "DELETE" }); } catch { /* backend gone: nothing to stop */ }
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

// --- selection-priority optimization (a window of layers around the selection) -----------

export type CrossingCounts = { total: number, selected: number };

export type SelectionOptimization = {
  master: string,
  before: CrossingCounts,
  after: CrossingCounts,
  /** 'time-limit': the best layout found in time (never worse than the input under the weighted objective) */
  status: 'optimal' | 'time-limit' | 'other',
  wallTime: number,
  window: { span: [number, number], free: [number, number], masterSpan: [number, number], margin: number, W: number },
};

export type SelectionOptimizationRequest = {
  master: string,
  characters: string[],
  span: readonly [number, number],
  margin: number,
  weight: '1' | '3' | '10' | 'strict',
  timeLimit: number,
  /** Gurobi random seed (the one chosen on the start page) */
  seed: number,
};

/** Re-optimize a window of layers; rejects with an AbortError when `signal` fires. */
export const optimizeSelection = async (req: SelectionOptimizationRequest, signal: AbortSignal):
  Promise<{ kind: 'pass', result: SelectionOptimization } | { kind: 'error', msg: string, log?: string }> => {
  let resp: Response;
  try {
    resp = await fetch("api/optimize-selection", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ ...req, weight: req.weight === 'strict' ? 'strict' : Number(req.weight) }),
    });
  } catch (err) {
    if (signal.aborted) { throw err; }
    return { kind: 'error', msg: "backend not reachable (start it with: npm run serve)" };
  }
  const json = await resp.json().catch(() => null);
  if (!json || !json.ok) {
    return { kind: 'error', msg: json?.error ?? `backend answered ${resp.status}`, ...(json?.log ? { log: json.log } : {}) };
  }
  return { kind: 'pass', result: json as SelectionOptimization };
};
