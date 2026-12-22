/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Bar at the top of the drawing page: the loaded file and the state of its crossing minimization.
 */

import React from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCircleExclamation, faSpinner } from "@fortawesome/free-solid-svg-icons";
import { cls } from "../model/Utils";
import { JobView } from "../io/optimizer";
import "./OptimizationSummary.css";

export type InstanceInfo = { fileName: string, numCharacters: number, numLayers: number };

/** The crossing minimization of the whole storyline. */
export type MainRun =
  | { kind: 'disabled' }
  | { kind: 'starting' }
  | { kind: 'failed', msg: string }
  | { kind: 'job', job: JobView };

export const isSolving = (run: MainRun) => run.kind === 'starting' || (run.kind === 'job' && run.job.status === 'running');

export const fmtTime = (s: number | null | undefined) => s == null ? "" : s < 10 ? `${s.toFixed(2)} s` : `${s.toFixed(1)} s`;

/** How a finished job ended, e.g. "optimal" or "time limit reached, gap 3.1%". */
export const outcome = (job: JobView) => {
  if (job.status === 'stopped') { return `stopped after ${fmtTime(job.elapsed)}`; }
  if (job.stats?.optimal) { return `optimal · ${fmtTime(job.elapsed)}`; }
  const gap = job.stats?.gap != null ? `, gap ${(job.stats.gap * 100).toFixed(1)}%` : "";
  return `${job.stats?.timedOut ? "time limit reached" : "finished"}${gap} · ${fmtTime(job.elapsed)}`;
};

export const OptimizationStatus = ({ run }: { run: MainRun }) => {
  if (run.kind === 'disabled') { return <span {...cls("opt-status")}>crossing minimization off</span>; }
  if (run.kind === 'starting') {
    return <span {...cls("opt-status")}><FontAwesomeIcon icon={faSpinner} spin /> starting the solver…</span>;
  }
  if (run.kind === 'failed' || run.job.status === 'error') {
    return <span {...cls("opt-status", "opt-status-error")}><FontAwesomeIcon icon={faCircleExclamation} /> solver failed</span>;
  }
  const { job } = run;
  if (job.status === 'running') {
    return <span {...cls("opt-status")}>
      <FontAwesomeIcon icon={faSpinner} spin /> solving · {job.elapsed.toFixed(0)} of {job.timeLimit} s
    </span>;
  }
  return job.stats?.skipped
    ? <span {...cls("opt-status", "opt-status-done")}>nothing to optimize</span>
    : <span {...cls("opt-status", { "opt-status-done": job.status === 'done' })}>{outcome(job)}</span>;
};

export const OptimizationSummary = ({ instance, run, description, before, shown, onLoadAnother }: {
  instance: InstanceInfo, run: MainRun,
  /** the solver options of this run */
  description: string,
  /** crossings of the input order and of the shown one */
  before: number, shown: number,
  onLoadAnother: () => void,
}) =>
  <div {...cls("opt-summary")}>
    <span>
      <strong>{instance.fileName}</strong> · {instance.numCharacters} characters, {instance.numLayers} layers
      {" · "}crossings <strong>{before === shown ? before : `${before} → ${shown}`}</strong>
    </span>
    <span {...cls("opt-summary-right")}>
      <span {...(run.kind === 'disabled' ? {} : { title: description })}><OptimizationStatus run={run} /></span>
      <button onClick={onLoadAnother}>Load another file</button>
    </span>
  </div>;

export const OptimizationError = ({ msg, log }: { msg: string, log?: string }) =>
  <div {...cls("opt-error")} role="alert">
    <span>{msg}</span>
    {log ? <details><summary>solver log</summary><pre>{log}</pre></details> : ""}
  </div>;
