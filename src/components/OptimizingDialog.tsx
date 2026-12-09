/* SPDX-License-Identifier: AGPL-3.0-or-later */

import React, { useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCircleExclamation, faSpinner } from "@fortawesome/free-solid-svg-icons";
import { cls } from "../model/Utils";
import { OptimizationStats } from "../io/optimizer";
import "./OptimizingDialog.css";

export type InstanceInfo = { fileName: string, numCharacters: number, numLayers: number };

type Props =
  | { kind: 'optimizing', instance: InstanceInfo, description: string, timeout: number, progress?: string, onCancel: () => void }
  | { kind: 'error', instance: InstanceInfo, msg: string, log?: string, onShowUnoptimized: () => void, onBack: () => void };

const Elapsed = () => {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, []);
  return <span>{((now - start) / 1000).toFixed(1)} s</span>;
};

const InstanceLine = ({ instance }: { instance: InstanceInfo }) =>
  <p {...cls("opt-dialog-instance")}>
    <strong>{instance.fileName}</strong>: {instance.numCharacters} characters, {instance.numLayers} layers
  </p>;

export const OptimizingDialog = (props: Props) =>
  <div {...cls("opt-dialog-backdrop")}>
    <div {...cls("opt-dialog")} role="dialog" aria-modal="true" aria-labelledby="opt-dialog-title">
      {props.kind === 'optimizing' ? <React.Fragment>
        <h2 id="opt-dialog-title">
          <FontAwesomeIcon icon={faSpinner} spin /> Storyline instance loaded
        </h2>
        <InstanceLine instance={props.instance} />
        <p>Minimizing crossings with the Gurobi ILP solver. The storyline is shown once optimization finishes.</p>
        <p {...cls("opt-dialog-meta")}>{props.description}</p>
        <p {...cls("opt-dialog-meta")}>elapsed <Elapsed /> · time limit {props.timeout} s</p>
        {props.progress ? <p {...cls("opt-dialog-meta")}>{props.progress}</p> : ""}
        <div {...cls("opt-dialog-actions")}>
          <button onClick={props.onCancel}>Cancel</button>
        </div>
      </React.Fragment> : <React.Fragment>
        <h2 id="opt-dialog-title">
          <FontAwesomeIcon icon={faCircleExclamation} {...cls("opt-dialog-error-icon")} /> Crossing minimization failed
        </h2>
        <InstanceLine instance={props.instance} />
        <p>{props.msg}</p>
        {props.log ? <pre {...cls("opt-dialog-log")}>{props.log}</pre> : ""}
        <div {...cls("opt-dialog-actions")}>
          <button onClick={props.onBack}>Back</button>
          <button {...cls("opt-dialog-primary")} onClick={props.onShowUnoptimized}>Show without optimization</button>
        </div>
      </React.Fragment>}
    </div>
  </div>;

export const fmtTime = (s: number | null | undefined) => s == null ? "" : s < 10 ? `${s.toFixed(2)} s` : `${s.toFixed(1)} s`;

export const OptimizationSummary = ({ fileName, stats, onLoadAnother }: {
  fileName: string,
  stats: OptimizationStats | 'disabled' | 'skipped-by-user',
  onLoadAnother: () => void,
}) => {
  let text: React.ReactNode;
  if (stats === 'disabled') {
    text = "crossing minimization off (original order)";
  } else if (stats === 'skipped-by-user') {
    text = "shown without crossing minimization (original order)";
  } else if (stats.skipped) {
    text = `nothing to optimize · ${stats.crossingsAfter} crossings`;
  } else {
    const optimal = !stats.timedOut && stats.gap != null && stats.gap < 1e-4;
    text = <React.Fragment>
      crossings <strong>{stats.crossingsBefore} → {stats.crossingsAfter}</strong>{" "}
      {stats.note ? `(${stats.note})`
        : optimal ? "(optimal)"
          : stats.gap != null ? `(time limit reached, gap ${(stats.gap * 100).toFixed(1)}%)` : ""}
      {" · "}{stats.formulation} · {fmtTime(stats.wallTime)}
    </React.Fragment>;
  }
  return <div {...cls("opt-summary")}>
    <span><strong>{fileName}</strong> · {text}</span>
    <button onClick={onLoadAnother}>Load another file</button>
  </div>;
};
