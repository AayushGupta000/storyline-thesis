/* SPDX-FileCopyrightText: 2024 Tim Hegemann <hegemann@informatik.uni-wuerzburg.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faSpinner } from "@fortawesome/free-solid-svg-icons";
import { StorylineComponent } from "./StorylineComponent";
import { masterFilesWithSource, SelectFile } from "./StorylineFromFile";
import { defaultConfig, UserConfig } from "../model/Config";
import { SettingsComponent } from "./SettingsComponent";
import { countCrossings, printMetrics } from "../model/Metrics";
import { MasterStoryline, parseMaster } from "../io/sgb";
import { BackendHealth, checkBackend, followJob, startJob, startSelectionJob, stopJob } from "../io/optimizer";
import { Laid, layoutConfig } from "../model/Layout";
import { describeOptimizerConfig, loadOptimizerConfig, OptimizerConfig, saveOptimizerConfig } from "../model/OptimizerConfig";
import { OptimizerSettings } from "./OptimizerSettings";
import { fmtTime, InstanceInfo, isSolving, MainRun, OptimizationError, OptimizationSummary } from "./OptimizationSummary";
import { Candidate, SolutionBrowser, View } from "./SolutionBrowser";
import { SelectionDetails, SelectionToolbar } from "./SelectionToolbar";
import { DragMode, emptySelection, interactionKey, parseInteractionKey, Selection, SelectionTarget, SelectionTool } from "../model/Selection";
import { SelectionBrowser, selectionCandidates, SelectionOptimizerBar, SelectionRun } from "./SelectionOptimizer";
import { LayerShifts, noShifts } from "../model/LayerPlacement";
import { applyOrders, Orders } from "../model/Reorder";
import { addPositions, noPositions, Positions } from "../model/Position";
import { useLayout } from "./useLayout";
import { cls } from "../model/Utils";
import { CharacterColors } from "./CharacterPopup";
import "./PKColors.css";
import "./App.css";

/** The loaded file, as read. */
type Loaded = {
  instance: InstanceInfo,
  raw: string,
  crossings: number,
  names: ReadonlyMap<string, string>,
  /** the solver options it was loaded with */
  description: string,
};

/** Time limit for re-optimizing a selection. */
const SELECTION_TIME_LIMIT = 60;

const following: View = { position: 0, follow: true };

/** The selected characters plus the members of the selected interactions. */
const selectedCharacters = (sel: Selection, story: Laid['story']) => {
  const chars = new Set(sel.characters);
  for (const key of sel.interactions) {
    const { layer, topChar } = parseInteractionKey(key);
    story.layers[layer]?.groups.find(g => g.charactersOrdered[0] === topChar)?.charactersOrdered.forEach(c => chars.add(c));
  }
  return [...chars];
};

/** Interactions are keyed by their topmost character, which may change when a layer is reordered. */
const remapInteractions = (sel: Selection, story: Laid['story']): Selection => {
  if (sel.interactions.size === 0) { return sel; }
  const interactions = new Set<string>();
  for (const key of sel.interactions) {
    const { layer, topChar } = parseInteractionKey(key);
    const group = story.layers[layer]?.groups.find(g => g.charactersOrdered.includes(topChar));
    if (group) { interactions.add(interactionKey(layer, group.charactersOrdered[0]!)); }
  }
  return { ...sel, interactions };
};

/** The most recent candidate with the fewest crossings. */
const bestPosition = (candidates: Candidate[]) =>
  candidates.reduce((best, c, i) => c.crossings <= candidates[best]!.crossings ? i : best, 0);

export const App = () => {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [config, setConfig] = useState<UserConfig>(defaultConfig)
  const [optConfig, setOptConfigState] = useState<OptimizerConfig>(loadOptimizerConfig);
  const [health, setHealth] = useState<BackendHealth>({ kind: 'checking' });

  // crossing minimization of the whole storyline
  const [run, setRun] = useState<MainRun>({ kind: 'disabled' });
  const [accepted, setAccepted] = useState<Candidate[]>([]); // results of optimizing selections that were put to use, manual edits
  const [view, setView] = useState<View>(following);
  const loadToken = useRef<object | null>(null); // identifies the current load; anything older is ignored

  const [layerShifts, setLayerShifts] = useState<LayerShifts>(noShifts); // layers moved by hand

  const [positions, setPositions] = useState<Positions>(noPositions); // groups moved up or down by hand
  const [dragMode, setDragMode] = useState<DragMode>('order');

  const [colors, setColors] = useState<CharacterColors>(new Map());
  const setColor = useCallback((char: string, color: string) => setColors(cs => new Map(cs).set(char, color)), []);

  const [rawSelection, setSelection] = useState<Selection>(emptySelection);
  const [selectionTool, setSelectionTool] = useState<SelectionTool>('box');
  const [selectionTarget, setSelectionTarget] = useState<SelectionTarget>('both');
  const [selRun, setSelRun] = useState<SelectionRun | null>(null);
  const selToken = useRef<object | null>(null); // like loadToken, for optimizing a selection

  const setOptConfig = (c: OptimizerConfig) => { setOptConfigState(c); saveOptimizerConfig(c); };

  useEffect(() => { checkBackend().then(setHealth); }, []);

  // --- what is shown: a solution for the whole storyline, or one of the selection being optimized

  const solutions = run.kind === 'job' && !run.job.stats?.skipped ? run.job.solutions : [];
  const candidates: Candidate[] = loaded === null ? [] : [
    { name: "input order", origin: 'start', crossings: loaded.crossings, master: loaded.raw },
    ...solutions.map((s, i): Candidate => ({ ...s, name: `solution ${i + 1}`, origin: 'solver' })),
    ...accepted,
  ];
  const best = bestPosition(candidates);
  const position = view.follow ? best : Math.min(view.position, candidates.length - 1);
  const current = candidates[position] ?? null;

  const selCandidates = selRun ? selectionCandidates(selRun) : [];
  const selPosition = selRun === null ? 0
    : selRun.view.follow ? selCandidates.length - 1 : Math.min(selRun.view.position, selCandidates.length - 1);

  const shownCandidate = selRun ? selCandidates[selPosition]! : current;
  const layoutConf = useMemo(() => layoutConfig(config, positions), [config, positions]);
  const layout = useLayout(shownCandidate?.master ?? null, layoutConf, !(selRun ? selRun.view : view).follow);
  const laid = layout.shown?.laid ?? null;

  useEffect(() => { if (laid) { printMetrics(laid.story, laid.fragments); } }, [laid]);

  const selection = useMemo(() => laid ? remapInteractions(rawSelection, laid.story) : rawSelection, [rawSelection, laid]);

  // --- crossing minimization of the whole storyline

  /** A .master file was parsed successfully: show it, and minimize its crossings (if enabled) in the background. */
  const onLoaded = (original: MasterStoryline, raw: string, fileName: string) => {
    const token = {};
    loadToken.current = token;
    setLoaded({
      raw,
      instance: {
        fileName,
        numCharacters: new Set(original.layers.flatMap(l => l.groups.flatMap(g => g.characters))).size,
        numLayers: original.layers.length,
      },
      crossings: countCrossings(original),
      names: new Map([...original.characterDescriptions].map(([id, c]) => [id, c.name.trim()])),
      description: describeOptimizerConfig(optConfig),
    });
    setConfig(c => ({ ...c, alignmentMode: optConfig.initialAlignment }));
    setSelection(emptySelection);
    setLayerShifts(noShifts);
    setPositions(noPositions);
    setColors(new Map());
    setAccepted([]);
    setView(following);
    if (!optConfig.enabled) { setRun({ kind: 'disabled' }); return; }

    setRun({ kind: 'starting' });
    startJob(raw, fileName, optConfig).then(started => {
      const isCurrent = () => loadToken.current === token;
      if (!isCurrent()) { // another file was loaded while the request was underway
        if (started.kind === 'pass') { stopJob(started.job.id); }
      } else if (started.kind === 'error') {
        setRun({ kind: 'failed', msg: started.msg });
      } else {
        followJob(started.job, 400, isCurrent, job => setRun({ kind: 'job', job }));
      }
    });
  };

  const runningJob = run.kind === 'job' && run.job.status === 'running' ? run.job.id : null;
  const runningSelJob = selRun?.job?.status === 'running' ? selRun.job.id : null;
  const stopSolver = () => { if (runningJob) { stopJob(runningJob); } }; // polling picks up the outcome

  // the solver should not keep running when the page is closed or reloaded
  useEffect(() => {
    const stop = () => [runningJob, runningSelJob].forEach(id => { if (id) { stopJob(id); } });
    window.addEventListener('pagehide', stop);
    return () => window.removeEventListener('pagehide', stop);
  }, [runningJob, runningSelJob]);

  const loadAnother = () => {
    stopSolver();
    closeSelectionRun();
    loadToken.current = null;
    setLoaded(null);
    setRun({ kind: 'disabled' });
    setSelection(emptySelection);
  };

  // --- optimizing a selection

  const updateSelRun = (token: object, f: (r: SelectionRun) => SelectionRun) =>
    setSelRun(r => r && r.token === token ? f(r) : r);

  /** Re-optimize the layers of the selection (plus margin) with priority on the selected characters. */
  const optimizeSelection = () => {
    if (!laid || !current || selection.span === null || selRun || isSolving(run)) { return; }
    const token = {};
    selToken.current = token;
    setSelRun({ token, base: current, job: null, error: null, view: following });
    setView({ position, follow: false });
    startSelectionJob({
      master: current.master, characters: selectedCharacters(selection, laid.story), span: selection.span,
      margin: optConfig.selectionMargin, weight: optConfig.selectionWeight, timeLimit: SELECTION_TIME_LIMIT,
      seed: optConfig.seed,
    }).then(started => {
      const isCurrent = () => selToken.current === token;
      if (!isCurrent()) {
        if (started.kind === 'pass') { stopJob(started.job.id); }
      } else if (started.kind === 'error') {
        updateSelRun(token, r => ({ ...r, error: started.msg }));
      } else {
        followJob(started.job, 200, isCurrent, job => updateSelRun(token, r => ({ ...r, job })));
      }
    });
  };

  const closeSelectionRun = () => {
    if (runningSelJob) { stopJob(runningSelJob); }
    selToken.current = null;
    setSelRun(null);
  };

  /** Continue with the shown improvement; it is added to the solutions of the whole storyline. */
  const acceptSelectionResult = () => {
    if (!selRun || selPosition === 0) { return; }
    const { crossings, master } = selCandidates[selPosition]!;
    addCandidate("selection result", 'selection', selRun.base, crossings, master);
    closeSelectionRun();
  };

  /** Add a layout made from `base` to the solutions of the whole storyline and show it. */
  const addCandidate = (kind: string, origin: Candidate['origin'], base: Candidate, crossings: number, master: string) => {
    const n = accepted.filter(c => c.origin === origin).length + 1;
    setAccepted([...accepted, { name: `${kind} ${n} (from ${base.name.replace(/ \(.*/, "")})`, origin, crossings, master }]);
    setView({ position: candidates.length, follow: false });
  };

  // --- changing the order by hand

  /** Like optimizing a selection only without a running solver: its new solutions are listed before the manual edits. */
  const moveBlocked = isSolving(run) ? "to move this, stop the solver first"
    : selRun ? "use or discard the optimized selection first" : null;
  // the order is changed in what is drawn, which may still be the previous layout
  const canMove = moveBlocked === null && current !== null && layout.shown?.master === current.master;

  const reorder = (orders: Orders) => {
    if (!canMove) { return; }
    const master = applyOrders(current.master, orders);
    const parsed = parseMaster(master);
    if (parsed.kind === 'error') { throw new Error(parsed.msg); } // only group lists were permuted
    addCandidate("manual edit", 'manual', current, countCrossings(parsed.story), master);
  };

  // --- changing positions by hand, for every solution in which these layers are ordered like this

  const place = useCallback((added: Positions) => setPositions(p => addPositions(p, added)), []);
  const canPlace = !layout.computing && layout.error === null;

  // --- moving through the solutions

  const selectPosition = (p: number) => setView({ position: p, follow: false });

  /** Do not replace the drawing while the user is selecting or moving something in it. */
  const pauseFollowing = useRef(() => { });
  pauseFollowing.current = () => {
    if (runningJob && view.follow) { setView({ position, follow: false }); }
    if (selRun?.view.follow) { setSelRun({ ...selRun, view: { position: selPosition, follow: false } }); }
  };
  const onDragStart = useCallback(() => pauseFollowing.current(), []);

  if (loaded === null || current === null) {
    return <React.Fragment>
      <OptimizerSettings config={optConfig} setConfig={setOptConfig} health={health} />
      <SelectFile handler={masterFilesWithSource(onLoaded)} />
    </React.Fragment>;
  }

  const solving = isSolving(run);
  const failure = run.kind === 'failed' ? { msg: run.msg } : run.kind === 'job' ? run.job.error : null;
  return <React.Fragment>
    <OptimizationSummary instance={loaded.instance} run={run} description={loaded.description}
      before={loaded.crossings} shown={shownCandidate!.crossings} onLoadAnother={loadAnother} />
    {failure ? <OptimizationError msg={`Crossing minimization failed: ${failure.msg}`} {...(failure.log ? { log: failure.log } : {})} /> : ""}
    <SettingsComponent config={config} setConfig={setConfig} />

    {selRun
      ? <SelectionBrowser run={selRun} candidates={selCandidates} position={selPosition}
        onSelect={p => setSelRun({ ...selRun, view: { position: p, follow: false } })}
        onStop={() => { if (runningSelJob) { stopJob(runningSelJob); } }}
        onUse={acceptSelectionResult} onDiscard={closeSelectionRun} />
      : solving || candidates.length > 1
        ? <SolutionBrowser title="solutions" candidates={candidates} position={position} onSelect={selectPosition}
          label={<React.Fragment>
            <strong>{current.name}</strong>{current.origin === 'solver' ? ` of ${solutions.length}` : ""} · {current.crossings} crossings
            {current.foundAt !== undefined ? ` · found after ${fmtTime(current.foundAt)}` : ""}
            {current.crossings === candidates[best]!.crossings && candidates.length > 1 ? ` · best${solving ? " so far" : ""}` : ""}
          </React.Fragment>}>
          {solving && candidates.length === 1 ? <span {...cls("explore-hint")}>waiting for Gurobi's first solution…</span>
            : solving && view.follow ? <span {...cls("explore-hint")}>following the best solution</span> : ""}
          {solving && !view.follow ? <button onClick={() => setView(following)}
            title="show every better solution as soon as it is found">Follow the best solution</button> : ""}
          {runningJob ? <button onClick={stopSolver} title="keeps the solutions found so far">Stop solver</button> : ""}
        </SolutionBrowser>
        : ""}

    <SelectionToolbar tool={selectionTool} setTool={setSelectionTool} target={selectionTarget}
      setTarget={setSelectionTarget} selection={selection} setSelection={setSelection}
      layersMoved={layerShifts.size > 0} onResetLayers={() => setLayerShifts(noShifts)}
      dragMode={dragMode} setDragMode={setDragMode}
      positionsChanged={Object.keys(positions).length > 0} onResetPositions={() => setPositions(noPositions)} />
    <SelectionOptimizerBar weight={optConfig.selectionWeight} setWeight={w => setOptConfig({ ...optConfig, selectionWeight: w })}
      margin={optConfig.selectionMargin} setMargin={m => setOptConfig({ ...optConfig, selectionMargin: m })}
      span={selection.span} layerTitle={l => laid?.story.layers[l]?.layerDescription ?? `${l}`}
      numCharacters={laid ? selectedCharacters(selection, laid.story).length : 0}
      solving={solving} busy={selRun !== null} onStopSolver={stopSolver} onOptimize={optimizeSelection} />

    {layout.error !== null ? <OptimizationError msg={`${shownCandidate!.name} could not be laid out with the current settings${laid ? "; the drawing below is the previous one" : ""}. `
      + `Try a different alignment. (${layout.error})`} /> : ""}
    <div {...cls("drawing", { "drawing-outdated": layout.computing || layout.error !== null })}>
      {layout.computing ? <span {...cls("drawing-label")}><FontAwesomeIcon icon={faSpinner} spin /> computing layout…</span> : ""}
      {laid ? <StorylineComponent fragments={laid.fragments} oneDistance={config.oneDistance} selection={selection}
        onSelectionChange={setSelection} tool={selectionTool} target={selectionTarget} onDragStart={onDragStart}
        layerShifts={layerShifts} onLayerShiftsChange={setLayerShifts}
        story={laid.story} auto={laid.auto} dragMode={dragMode} onReorder={canMove ? reorder : undefined}
        onPlace={canPlace ? place : undefined} moveBlocked={moveBlocked} outdated={layout.computing}
        names={loaded.names} colors={colors} onColorChange={setColor} /> : ""}
    </div>
    {laid ? <SelectionDetails selection={selection} story={laid.story} names={loaded.names} /> : ""}
  </React.Fragment>;
}
