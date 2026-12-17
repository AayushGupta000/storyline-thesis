/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Options passed to the Gurobi crossing-minimization backend (server/ilp-server.js),
 * plus the start-page choices about how its results are drawn.
 */

import { AlignCriterion } from "./Align";
import { alignmentLabels } from "./Config";
import { JustifyConfig } from "./Justify";

export type Formulation =
  'STANDARD' | 'CALLBACK' | 'LAZY' | 'QUADRATIC' | 'QUADRATICLAZY' |
  'EXPERIMENTAL' | 'EXPERIMENTALLAZY' | 'QUADRATICEXPERIMENTAL' | 'QUADRATICEXPERIMENTALLAZY';

export const formulations: { [_ in Formulation]: string } = {
  EXPERIMENTALLAZY: "PLO formulation, LOP constraints lazy",
  EXPERIMENTAL: "PLO formulation",
  QUADRATICEXPERIMENTALLAZY: "quadratic PLO formulation, LOP constraints lazy",
  QUADRATICEXPERIMENTAL: "quadratic PLO formulation",
  STANDARD: "linearized formulation",
  CALLBACK: "linearized formulation, LOP constraints in callback",
  LAZY: "linearized formulation, LOP constraints lazy",
  QUADRATIC: "quadratic formulation",
  QUADRATICLAZY: "quadratic formulation, LOP constraints lazy",
};

export type InitialHeuristic = 'none' | 'barycenter' | 'iterated-ilp';

/** How much more a crossing of a selected character counts when optimizing a selection. */
export type SelectionWeight = '1' | '3' | '10' | 'strict';

export type OptimizerConfig = {
  enabled: boolean,
  /** show the page with Gurobi's intermediate solutions instead of only the final one */
  showIntermediate: boolean,
  /**
   * alignment (wiggle minimization) used to draw the intermediate solutions, and the alignment the
   * final page starts with; 'strict-center' skips the wiggle optimization for the intermediate ones
   */
  intermediateAlignment: AlignCriterion,
  formulation: Formulation,
  removeSymmetries: boolean,
  rounding: boolean,
  heuristic: InitialHeuristic,
  stepsize: number,
  intervalsize: number,
  variableIntervalsize: boolean,
  timeout: number,
  seed: number,
  /** selection-priority optimization: weight of selected crossings, unlocked layers around the span */
  selectionWeight: SelectionWeight,
  selectionMargin: number,
}

export const defaultOptimizerConfig: OptimizerConfig = {
  enabled: true,
  showIntermediate: true,
  intermediateAlignment: 'strict-center',
  formulation: 'EXPERIMENTALLAZY',
  removeSymmetries: true,
  rounding: true,
  heuristic: 'none',
  stepsize: 5,
  intervalsize: 30,
  variableIntervalsize: false,
  timeout: 300,
  seed: 0,
  selectionWeight: 'strict',
  selectionMargin: 3,
};

const storageKey = "narrativiz-ilp.optimizer-config";

export const loadOptimizerConfig = (): OptimizerConfig => {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    const merged = { ...defaultOptimizerConfig, ...stored };
    if (!(merged.formulation in formulations)) { merged.formulation = defaultOptimizerConfig.formulation; }
    if (!(merged.intermediateAlignment in alignmentLabels)) {
      merged.intermediateAlignment = defaultOptimizerConfig.intermediateAlignment;
    }
    return merged;
  } catch {
    return defaultOptimizerConfig;
  }
};

export const saveOptimizerConfig = (config: OptimizerConfig) => {
  try { localStorage.setItem(storageKey, JSON.stringify(config)); } catch { /* ignore */ }
};

/** Short human-readable summary, e.g. "EXPERIMENTALLAZY · symmetry breaking · rounding". */
export const describeOptimizerConfig = (c: OptimizerConfig) => [
  c.formulation,
  ...(c.removeSymmetries ? ["symmetry breaking"] : []),
  ...(c.rounding ? ["rounding heuristics"] : []),
  ...(c.heuristic === 'barycenter' ? ["barycenter start"] : []),
  ...(c.heuristic === 'iterated-ilp' ? ["iterated-ILP start"] : []),
].join(" · ");

/**
 * Block handling for drawing intermediate solutions: without wiggle minimization ('strict-center')
 * the per-layer LP is skipped too, so that browsing stays fast.
 */
export const intermediateBlockHandling = (c: OptimizerConfig, finalBlockHandling: JustifyConfig["blockHandling"]) =>
  c.intermediateAlignment === 'strict-center' ? 'continuous' as const : finalBlockHandling;
