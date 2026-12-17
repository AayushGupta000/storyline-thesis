/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Page between loading and the final drawing: browse the solutions Gurobi has found so far
 * (live while it is solving), stop it early, and continue with any of them.
 */

import React, { useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faChevronLeft, faChevronRight, faCircleExclamation, faSpinner } from "@fortawesome/free-solid-svg-icons";
import { cls } from "../model/Utils";
import { DrawingFrag } from "../model/Justify";
import { Storyline, WithAlignedGroups, WithLayerDescriptions } from "../model/Storyline";
import { JobStatus, OptimizationStats, SolutionEntry } from "../io/optimizer";
import { StorylineComponent } from "./StorylineComponent";
import { fmtTime, InstanceInfo } from "./OptimizingDialog";
import "./ExploreSolutions.css";

export type Laid = { story: Storyline<WithAlignedGroups, WithLayerDescriptions>, fragments: DrawingFrag[] };

export type JobProgress = {
  id: string,
  status: JobStatus,
  formulation: string,
  timeLimit: number,
  crossingsBefore: number,
  elapsed: number,
  solutions: SolutionEntry[],
  stats: OptimizationStats | null,
  error: { msg: string, log?: string } | null,
};

/** Position 0 is the input order, positions 1..n are the solver's solutions. */
export type Candidate = { position: number, solution: SolutionEntry | null, crossings: number, master: string };

type Props = {
  instance: InstanceInfo,
  job: JobProgress,
  inputMaster: string,
  layout: (master: string) => Promise<Laid | null>,
  oneDistance: number,
  /** how the intermediate solutions are drawn, e.g. "drawn centered, without wiggle minimization" */
  drawing: string,
  onStop: () => void,
  onContinue: (c: Candidate, laid: Laid | null) => void,
  onBack: () => void,
};

export const isOptimal = (job: JobProgress) =>
  job.status === 'done' && !job.stats?.timedOut && job.stats?.gap != null && job.stats.gap < 1e-4;

export const ExploreSolutions = ({ instance, job, inputMaster, layout, oneDistance, drawing, onStop, onContinue, onBack }: Props) => {
  const candidates: Candidate[] = [
    { position: 0, solution: null, crossings: job.crossingsBefore, master: inputMaster },
    ...job.solutions.map((s, i) => ({ position: i + 1, solution: s, crossings: s.crossings, master: s.master })),
  ];
  const last = candidates.length - 1;
  const [selected, setSelected] = useState(last);
  const [follow, setFollow] = useState(true); // jump to each new solution until the user picks one
  const current = candidates[Math.min(selected, last)]!;

  useEffect(() => { if (follow) { setSelected(last); } }, [last, follow]);

  const select = (i: number) => {
    const clamped = Math.max(0, Math.min(last, i));
    setSelected(clamped);
    setFollow(clamped === last && job.status === 'running');
  };

  // --- layouts: computed one at a time, only for the most recently requested candidate, and cached
  const cache = useRef(new Map<string, Laid>());
  const wanted = useRef<string | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  const [shown, setShown] = useState<{ master: string, laid: Laid } | null>(null);
  const [layoutError, setLayoutError] = useState(false);

  useEffect(() => () => { alive.current = false; }, []);

  const pump = async () => {
    if (busy.current) { return; }
    busy.current = true;
    while (wanted.current !== null && alive.current) {
      const master = wanted.current;
      wanted.current = null;
      let laid = cache.current.get(master) ?? null;
      if (!laid) {
        try { laid = await layout(master); } catch (err) { console.error(err); laid = null; }
        if (laid) { cache.current.set(master, laid); }
      }
      if (wanted.current === null && alive.current) { // still the one the user is looking at
        setLayoutError(laid === null);
        if (laid) { setShown({ master, laid }); }
      }
    }
    busy.current = false;
  };

  useEffect(() => { wanted.current = current.master; pump(); }, [current.master]);

  const computing = shown?.master !== current.master && !layoutError;
  const best = Math.min(...candidates.map(c => c.crossings));

  const status = job.status === 'running'
    ? <span {...cls("explore-status")}><FontAwesomeIcon icon={faSpinner} spin /> solving · {fmtTime(job.elapsed)} of {job.timeLimit} s</span>
    : job.status === 'done'
      ? <span {...cls("explore-status", "explore-status-done")}>
        finished · {isOptimal(job) ? "optimal" : `time limit reached${job.stats?.gap != null ? `, gap ${(job.stats.gap * 100).toFixed(1)}%` : ""}`}
      </span>
      : job.status === 'stopped'
        ? <span {...cls("explore-status")}>solver stopped after {fmtTime(job.elapsed)}</span>
        : <span {...cls("explore-status", "explore-status-error")}><FontAwesomeIcon icon={faCircleExclamation} /> solver failed</span>;

  const label = current.solution === null
    ? <span><strong>input order</strong> · {current.crossings} crossings</span>
    : <span>
      <strong>solution {current.position} of {last}</strong> · {current.crossings} crossings
      · found after {fmtTime(current.solution.foundAt)}
      {current.position === last && isOptimal(job) ? " · optimal" : current.crossings === best ? " · best so far" : ""}
    </span>;

  return <div {...cls("explore")}>
    <div {...cls("explore-header")}>
      <span><strong>{instance.fileName}</strong> · {instance.numCharacters} characters, {instance.numLayers} layers · {job.formulation} · {drawing}</span>
      {status}
    </div>

    {job.error ? <div {...cls("explore-error")}>
      <p>{job.error.msg}</p>
      {job.error.log ? <pre>{job.error.log}</pre> : ""}
    </div> : ""}

    <CrossingsStrip candidates={candidates} selected={current.position} onSelect={select} />

    <div {...cls("explore-controls")}>
      <button onClick={() => select(current.position - 1)} disabled={current.position === 0} aria-label="previous solution">
        <FontAwesomeIcon icon={faChevronLeft} />
      </button>
      <input type="range" min={0} max={last} step={1} value={current.position}
        onChange={ev => select(parseInt(ev.target.value))} aria-label="solution" />
      <button onClick={() => select(current.position + 1)} disabled={current.position === last} aria-label="next solution">
        <FontAwesomeIcon icon={faChevronRight} />
      </button>
      <span {...cls("explore-label")}>{label}</span>
    </div>

    <div {...cls("explore-actions")}>
      <button {...cls("explore-primary")} onClick={() => onContinue(current, shown?.master === current.master ? shown.laid : null)}>
        Continue with {current.solution === null ? "input order" : `solution ${current.position}`}
      </button>
      {job.status === 'running' ? <button onClick={onStop}>Stop solver</button> : ""}
      <button onClick={onBack}>Back</button>
      {job.status === 'running' && candidates.length === 1
        ? <span {...cls("explore-hint")}>waiting for Gurobi's first solution…</span>
        : follow && job.status === 'running' ? <span {...cls("explore-hint")}>following the newest solution</span> : ""}
    </div>

    <div {...cls("explore-drawing", { "explore-computing": computing })}>
      {computing ? <span {...cls("explore-computing-label")}><FontAwesomeIcon icon={faSpinner} spin /> computing layout…</span> : ""}
      {layoutError ? <p {...cls("explore-error")}>This solution could not be laid out.</p> : ""}
      {shown ? <StorylineComponent fragments={shown.laid.fragments} oneDistance={oneDistance} /> : ""}
    </div>
  </div>;
};

/** One bar per candidate, height proportional to its number of crossings; click to select. */
const CrossingsStrip = ({ candidates, selected, onSelect }: {
  candidates: Candidate[], selected: number, onSelect: (i: number) => void,
}) => {
  const max = Math.max(1, ...candidates.map(c => c.crossings));
  return <div {...cls("explore-strip")} role="list" aria-label="crossings per solution">
    {candidates.map(c =>
      <div key={c.position} role="listitem" title={`${c.solution ? `solution ${c.position}` : "input order"}: ${c.crossings} crossings`}
        {...cls("explore-strip-item", { "explore-strip-selected": c.position === selected, "explore-strip-input": c.position === 0 })}
        onClick={() => onSelect(c.position)}>
        <div {...cls("explore-strip-bar")} style={{ height: `${Math.max(3, (c.crossings / max) * 100)}%` }} />
      </div>)}
  </div>;
};
