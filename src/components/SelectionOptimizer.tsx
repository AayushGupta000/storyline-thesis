/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Controls for the selection-priority optimization: re-solve the crossing ILP on the layers of the
 * selection (plus a margin), keeping the rest of the drawing fixed, browse the improvements found
 * on the way, and use or discard them.
 */

import React from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faSpinner } from "@fortawesome/free-solid-svg-icons";
import { cls } from "../model/Utils";
import { IntegerInput, SelectButton } from "./InputWidgets";
import { SelectionWeight } from "../model/OptimizerConfig";
import { LayerSpan } from "../model/Selection";
import { JobView } from "../io/optimizer";
import { OptimizationError, outcome } from "./OptimizationSummary";
import { Candidate, SolutionBrowser, View } from "./SolutionBrowser";
import "./SelectionOptimizer.css";

const weightLabels: { [_ in SelectionWeight]: string } = { '1': "1×", '3': "3×", '10': "10×", strict: "strict" };

export const SelectionOptimizerBar = ({
  weight, setWeight, margin, setMargin, span, layerTitle, numCharacters, solving, busy, onStopSolver, onOptimize,
}: {
  weight: SelectionWeight, setWeight: (w: SelectionWeight) => void,
  margin: number, setMargin: (m: number) => void,
  span: LayerSpan | null, layerTitle: (layer: number) => string,
  numCharacters: number,
  /** the crossing minimization of the whole storyline is still running */
  solving: boolean,
  /** a selection is being optimized already (or its result was not used or discarded yet) */
  busy: boolean,
  onStopSolver: () => void,
  onOptimize: () => void,
}) => {
  const ready = span !== null && numCharacters > 0;
  return <div {...cls("selection-toolbar", "selopt-bar")}>
    <span {...cls("selection-toolbar-label")}>prioritize selection</span>
    <span {...cls("selopt-field")} title="how much more a crossing of a selected character counts">
      weight <SelectButton<SelectionWeight> value={weight} labels={weightLabels} setValue={setWeight} />
    </span>
    <span {...cls("selopt-field")} title="layers on each side of the selection that may change as well">
      margin <IntegerInput value={margin} isValid={x => Number.isInteger(x) && x >= 0 && x <= 1000} setValue={setMargin}
        unitString="layers" classNames={["selopt-margin"]} />
    </span>
    <span {...cls("selopt-span")}>
      {span === null ? "no layers selected"
        : span[0] === span[1] ? `layer ${layerTitle(span[0])}` : `layers ${layerTitle(span[0])} – ${layerTitle(span[1])}`}
    </span>
    <button disabled={!ready || busy || solving} onClick={onOptimize}
      title={solving ? "available once the crossing minimization has finished or is stopped"
        : busy ? "use or discard the current result first"
          : ready ? "re-solve these layers (plus margin) with Gurobi, keeping the rest fixed"
            : "select characters or interactions first"}>
      optimize selection
    </button>
    {solving ? <span {...cls("selection-hint")}>
      available when the solver has finished <button onClick={onStopSolver}>stop solver now</button>
    </span> : ""}
  </div>;
};

/** An optimization of a selection, from its start until its result is used or discarded. */
export type SelectionRun = {
  token: object,
  /** the layout it started from */
  base: Candidate,
  job: JobView | null, // null: not started yet
  error: string | null, // could not be started
  view: View,
};

/** Position 0 is the layout the run started from, positions 1..n are its improvements. */
export const selectionCandidates = ({ base, job }: SelectionRun): Candidate[] => [
  {
    ...base, name: "current layout", origin: 'start',
    ...(job?.selectedBefore !== undefined ? { selected: job.selectedBefore } : {}),
    ...(job?.localBefore !== undefined ? { local: job.localBefore } : {}),
  },
  ...(job?.solutions ?? []).map((s, i): Candidate => ({ ...s, name: `improvement ${i + 1}`, origin: 'solver' })),
];

const delta = (a: number, b: number) => a === b ? `${a}` : `${a} → ${b}`;

export const SelectionBrowser = ({ run, candidates, position, onSelect, onStop, onUse, onDiscard }: {
  run: SelectionRun, candidates: Candidate[], position: number,
  onSelect: (position: number) => void,
  onStop: () => void, onUse: () => void, onDiscard: () => void,
}) => {
  const { job } = run;
  const failure = run.error ?? (job?.status === 'error' ? job.error?.msg ?? "unknown error" : null);
  const solving = failure === null && (job === null || job.status === 'running');
  const [start, current] = [candidates[0]!, candidates[position]!];
  const nothingFound = !solving && candidates.length === 1;

  return <React.Fragment>
    {failure !== null
      ? <OptimizationError msg={`Selection optimization failed: ${failure}`} {...(job?.error?.log ? { log: job.error.log } : {})} />
      : ""}
    <SolutionBrowser title="optimizing selection" candidates={candidates} position={position} onSelect={onSelect}
      label={<React.Fragment>
        <strong>{position === 0 ? "current layout" : `improvement ${position} of ${candidates.length - 1}`}</strong>
        {current.selected !== undefined && start.selected !== undefined
          ? <React.Fragment> · selected crossings <strong>{delta(start.selected, current.selected)}</strong></React.Fragment> : ""}
        {" · "}total <strong>{delta(start.crossings, current.crossings)}</strong>
        <span {...cls("explore-hint")}>
          {" · "}{solving ? <React.Fragment><FontAwesomeIcon icon={faSpinner} spin /> solving · {(job?.elapsed ?? 0).toFixed(1)} s</React.Fragment>
            : failure !== null || !job ? "failed"
              : `${!nothingFound ? "" : job.status === 'stopped' ? "nothing better found yet · " : "no better layout found · "}${outcome(job)}`}
        </span>
      </React.Fragment>}>
      {solving && job ? <button onClick={onStop} title="keeps the improvements found so far">Stop solver</button> : ""}
      {nothingFound ? <button onClick={onDiscard}>Close</button> : <React.Fragment>
        <button {...cls("explore-primary")} disabled={position === 0} onClick={onUse}>
          {position === 0 ? "Use improvement" : `Use improvement ${position}`}
        </button>
        <button onClick={onDiscard}>Discard</button>
      </React.Fragment>}
    </SolutionBrowser>
  </React.Fragment>;
};
