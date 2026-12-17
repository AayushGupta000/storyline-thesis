/* SPDX-License-Identifier: AGPL-3.0-or-later */

import React from "react";
import { cls } from "../model/Utils";
import { BinarySelect, IntegerInput, SelectButton } from "./InputWidgets";
import { Formulation, formulations, InitialHeuristic, OptimizerConfig } from "../model/OptimizerConfig";
import { BackendHealth } from "../io/optimizer";
import { AlignCriterion } from "../model/Align";
import { alignmentLabels } from "../model/Config";
import "./SettingsComponent.css";
import "./OptimizerSettings.css";

type Props = { config: OptimizerConfig, setConfig: (c: OptimizerConfig) => void, health: BackendHealth };

const onOff = { left: ["false", "off"], right: ["true", "on"] } as const;

export const OptimizerSettings = ({ config, setConfig, health }: Props) => {
  const commit = (f: (c: OptimizerConfig) => void) => {
    const copy = structuredClone(config);
    f(copy);
    setConfig(copy);
  };
  const off = !config.enabled;

  return <div {...cls("opt-panel")}>
    <div {...cls("opt-panel-header")}>
      <span {...cls("opt-panel-title")}>Crossing minimization</span>
      <span {...cls("opt-health", `opt-health-${health.kind}`)}>
        {health.kind === 'checking' ? "checking solver backend…"
          : health.kind === 'ok' ? "Gurobi backend ready"
            : `backend unavailable: ${health.msg}`}
      </span>
    </div>
    <p {...cls("opt-panel-hint")}>
      Applied to every .master file right after loading, before the wiggle optimization and drawing.
    </p>

    <div {...cls("settings-container", "opt-grid")}>
      <div {...cls("settings-label")}>ILP optimization</div>
      <BinarySelect<"true" | "false"> value={`${config.enabled}`} options={onOff}
        toggle={() => commit(c => c.enabled = !c.enabled)} />

      <div {...cls("settings-label", { "opt-disabled": off })}>intermediate solutions</div>
      <BinarySelect<"true" | "false"> value={`${config.showIntermediate}`}
        options={{ left: ["false", "final only"], right: ["true", "browse while solving"] }}
        classNames={[{ "opt-disabled": off }]}
        toggle={() => commit(c => c.showIntermediate = !c.showIntermediate)} />

      <div {...cls("settings-label")}>wiggle minimization</div>
      <div {...cls("opt-stack")}>
        <SelectButton<AlignCriterion> value={config.intermediateAlignment} labels={alignmentLabels}
          setValue={a => commit(c => c.intermediateAlignment = a)} />
        <span {...cls("opt-note")}>
          {config.enabled && config.showIntermediate ? "for intermediate solutions; " : ""}
          the final drawing starts with it and can be changed there
          {config.intermediateAlignment === 'strict-center' && config.enabled && config.showIntermediate
            ? " · center skips the wiggle optimization while browsing" : ""}
        </span>
      </div>

      <div {...cls("settings-label", { "opt-disabled": off })}>formulation</div>
      <select {...cls("opt-select", { "opt-disabled": off })} value={config.formulation} disabled={off}
        onChange={ev => commit(c => c.formulation = ev.target.value as Formulation)}>
        {(Object.keys(formulations) as Formulation[]).map(f =>
          <option key={f} value={f}>{f} — {formulations[f]}</option>)}
      </select>

      <div {...cls("settings-label", { "opt-disabled": off })}>symmetry breaking</div>
      <BinarySelect<"true" | "false"> value={`${config.removeSymmetries}`} options={onOff}
        classNames={[{ "opt-disabled": off }]}
        toggle={() => commit(c => c.removeSymmetries = !c.removeSymmetries)} />

      <div {...cls("settings-label", { "opt-disabled": off })}>rounding heuristics</div>
      <BinarySelect<"true" | "false"> value={`${config.rounding}`} options={onOff}
        classNames={[{ "opt-disabled": off }]}
        toggle={() => commit(c => c.rounding = !c.rounding)} />

      <div {...cls("settings-label", { "opt-disabled": off })}>start heuristic</div>
      <SelectButton<InitialHeuristic> value={config.heuristic}
        labels={{ none: "none", barycenter: "barycenter", "iterated-ilp": "iterated ILP" }}
        additionalClassNames={[{ "opt-disabled": off }]}
        setValue={h => commit(c => c.heuristic = h)} />

      {config.heuristic === 'iterated-ilp' ? <React.Fragment>
        <div {...cls("settings-label", "opt-sub", { "opt-disabled": off })}>step size</div>
        <IntegerInput value={config.stepsize} isValid={x => x >= 1} disabled={off}
          classNames={[{ "opt-disabled": off }]}
          setValue={v => commit(c => c.stepsize = v)} unitString="layers" />

        <div {...cls("settings-label", "opt-sub", { "opt-disabled": off })}>interval size</div>
        <div {...cls("opt-row", { "opt-disabled": off })}>
          <BinarySelect<"true" | "false"> value={`${config.variableIntervalsize}`}
            options={{ left: ["false", "fixed"], right: ["true", "min(layers/2, 30)"] }}
            toggle={() => commit(c => c.variableIntervalsize = !c.variableIntervalsize)} />
          {config.variableIntervalsize ? "" :
            <IntegerInput value={config.intervalsize} isValid={x => x >= 1} disabled={off}
              setValue={v => commit(c => c.intervalsize = v)} unitString="layers" />}
        </div>
      </React.Fragment> : ""}

      <div {...cls("settings-label", { "opt-disabled": off })}>time limit</div>
      <IntegerInput value={config.timeout} isValid={x => x >= 1} disabled={off}
        classNames={[{ "opt-disabled": off }]}
        setValue={v => commit(c => c.timeout = v)} unitString="s" />

      <div {...cls("settings-label", { "opt-disabled": off })}>seed</div>
      <IntegerInput value={config.seed} isValid={x => x >= 0} disabled={off}
        classNames={[{ "opt-disabled": off }]}
        setValue={v => commit(c => c.seed = v)} />
    </div>
  </div>;
};
