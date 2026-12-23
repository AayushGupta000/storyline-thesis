/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Browse the solutions an optimization has found so far (live while it is solving): one bar per
 * solution, a slider, and actions. Used for the whole storyline and for a re-optimized selection.
 */

import React from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faChevronLeft, faChevronRight } from "@fortawesome/free-solid-svg-icons";
import { cls } from "../model/Utils";
import "./SolutionBrowser.css";

export type Candidate = {
  /** e.g. "input order", "solution 3" */
  name: string,
  origin: 'start' | 'solver' | 'selection' | 'manual',
  /** crossings of the whole drawing */
  crossings: number,
  /** seconds after the optimization started */
  foundAt?: number,
  /** only when optimizing a selection: prioritized crossings, and all crossings that can change */
  selected?: number,
  local?: number,
  master: string,
};

/** What is shown: a fixed position, or (`follow`) always the best solution so far. */
export type View = { position: number, follow: boolean };

type Props = {
  title: string,
  candidates: Candidate[],
  position: number,
  onSelect: (position: number) => void,
  /** describes the shown candidate */
  label: React.ReactNode,
  children?: React.ReactNode,
};

export const SolutionBrowser = ({ title, candidates, position, onSelect, label, children }: Props) => {
  const last = candidates.length - 1;
  return <section {...cls("explore")} aria-label={title}>
    <CrossingsStrip candidates={candidates} selected={position} onSelect={onSelect} />
    <div {...cls("explore-controls")}>
      <button onClick={() => onSelect(position - 1)} disabled={position === 0} aria-label="previous solution">
        <FontAwesomeIcon icon={faChevronLeft} />
      </button>
      <input type="range" min={0} max={last} step={1} value={position} disabled={last === 0}
        onChange={ev => onSelect(parseInt(ev.target.value))} aria-label="solution" />
      <button onClick={() => onSelect(position + 1)} disabled={position === last} aria-label="next solution">
        <FontAwesomeIcon icon={faChevronRight} />
      </button>
    </div>
    <div {...cls("explore-actions")}>
      <span {...cls("explore-label")}><span {...cls("explore-title")}>{title}</span> {label}</span>
      {children}
    </div>
  </section>;
};

/** One bar per candidate, height proportional to its number of crossings; click to select. */
const CrossingsStrip = ({ candidates, selected, onSelect }: {
  candidates: Candidate[], selected: number, onSelect: (i: number) => void,
}) => {
  const value = (c: Candidate) => c.local ?? c.crossings;
  const max = Math.max(1, ...candidates.map(value));
  return <div {...cls("explore-strip")} role="list" aria-label="crossings per solution">
    {candidates.map((c, i) =>
      <div key={i} role="listitem"
        title={`${c.name}: ${c.crossings} crossings${c.selected === undefined ? "" : `, ${c.selected} of the selection`}`}
        {...cls("explore-strip-item", { "explore-strip-selected": i === selected, "explore-strip-input": c.origin === 'start' })}
        onClick={() => onSelect(i)}>
        <div {...cls("explore-strip-bar")} style={{ height: `${Math.max(3, (value(c) / max) * 100)}%` }}>
          {c.selected ? <div {...cls("explore-strip-prio")} style={{ height: `${(c.selected / Math.max(1, value(c))) * 100}%` }} /> : ""}
        </div>
      </div>)}
  </div>;
};
