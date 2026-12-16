/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Controls for the selection-priority optimization: re-solve the crossing ILP on the layers of the
 * selection (plus a margin), keeping the rest of the drawing fixed, and accept or revert the result.
 */

import React, { useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faSpinner } from "@fortawesome/free-solid-svg-icons";
import { cls } from "../model/Utils";
import { IntegerInput, SelectButton } from "./InputWidgets";
import { SelectionWeight } from "../model/OptimizerConfig";
import { LayerSpan } from "../model/Selection";
import { SelectionOptimization } from "../io/optimizer";
import { fmtTime } from "./OptimizingDialog";
import "./SelectionOptimizer.css";

export type SelOptState =
  | { kind: 'running', startedAt: number, cancel: () => void }
  | { kind: 'preview', result: SelectionOptimization, accept: () => void, revert: () => void }
  | { kind: 'error', msg: string, log?: string, dismiss: () => void };

const weightLabels: { [_ in SelectionWeight]: string } = { '1': "1×", '3': "3×", '10': "10×", strict: "strict" };

export const SelectionOptimizerBar = ({ weight, setWeight, margin, setMargin, span, layerTitle, numCharacters, busy, onOptimize }: {
  weight: SelectionWeight, setWeight: (w: SelectionWeight) => void,
  margin: number, setMargin: (m: number) => void,
  span: LayerSpan | null, layerTitle: (layer: number) => string,
  numCharacters: number,
  busy: boolean,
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
    <button disabled={!ready || busy} onClick={onOptimize}
      title={ready ? "re-solve these layers (plus margin) with Gurobi, keeping the rest fixed"
        : "select characters or interactions first"}>
      optimize selection
    </button>
  </div>;
};

/** Floating panel (does not move the drawing) showing progress, the result to accept or revert, or an error. */
export const SelectionOptimizerPanel = ({ state }: { state: SelOptState }) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (state.kind !== 'running') { return; }
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [state.kind]);

  if (state.kind === 'running') {
    return <div {...cls("selopt-panel")}>
      <FontAwesomeIcon icon={faSpinner} spin />
      <span>optimizing the selection… {fmtTime((now - state.startedAt) / 1000)}</span>
      <button onClick={state.cancel}>cancel</button>
    </div>;
  }
  if (state.kind === 'error') {
    return <div {...cls("selopt-panel", "selopt-error")}>
      <span>selection optimization failed: {state.msg}</span>
      {state.log ? <details><summary>log</summary><pre>{state.log}</pre></details> : ""}
      <button onClick={state.dismiss}>close</button>
    </div>;
  }
  const { before, after, status, wallTime, window } = state.result;
  const delta = (a: number, b: number) => b === a ? "unchanged" : `${a} → ${b}`;
  const unchanged = before.total === after.total && before.selected === after.selected;
  return <div {...cls("selopt-panel")}>
    <span>
      selected crossings <b>{delta(before.selected, after.selected)}</b>
      {" · "}total <b>{delta(before.total, after.total)}</b>
      <span {...cls("selopt-meta")}>
        {" · "}{status === 'optimal' ? "optimal" : status === 'time-limit' ? "time limit reached" : "solver stopped"}
        {" · "}{window.free[1] - window.free[0] + 1} solver layers · {fmtTime(wallTime)}
      </span>
    </span>
    {unchanged
      ? <button onClick={state.revert}>ok</button>
      : <React.Fragment>
        <button {...cls("selopt-accept")} onClick={state.accept}>accept</button>
        <button onClick={state.revert}>revert</button>
      </React.Fragment>}
  </div>;
};
