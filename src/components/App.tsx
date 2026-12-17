/* SPDX-FileCopyrightText: 2024 Tim Hegemann <hegemann@informatik.uni-wuerzburg.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React, { useEffect, useRef, useState } from "react";
import { align, AlignCriterion } from "../model/Align";
import { Storyline, WithAlignedGroups, WithLayerDescriptions, WithRealizedGroups } from "../model/Storyline";
import { DrawingFrag, JustifyConfig, justifyLayers } from "../model/Justify";
import { StorylineComponent } from "./StorylineComponent";
import { masterFilesWithSource, parseMaster, SelectFile } from "./StorylineFromFile";
import { alignmentLabels, defaultConfig, UserConfig } from "../model/Config";
import { SettingsComponent } from "./SettingsComponent";
import { printMetrics } from "../model/Metrics";
import { MasterStoryline } from "../io/sgb";
import {
  BackendHealth, checkBackend, JobView, OptimizationStats, optimizeSelection, pollJob, SelectionOptimization, startJob, stopJob,
} from "../io/optimizer";
import { Candidate, ExploreSolutions, JobProgress, Laid } from "./ExploreSolutions";
import {
  describeOptimizerConfig, intermediateBlockHandling, loadOptimizerConfig, OptimizerConfig, saveOptimizerConfig,
} from "../model/OptimizerConfig";
import { OptimizerSettings } from "./OptimizerSettings";
import { InstanceInfo, OptimizationSummary, OptimizingDialog } from "./OptimizingDialog";
import { SelectionDetails, SelectionToolbar } from "./SelectionToolbar";
import { emptySelection, interactionKey, parseInteractionKey, Selection, SelectionTarget, SelectionTool } from "../model/Selection";
import { SelectionOptimizerBar, SelectionOptimizerPanel } from "./SelectionOptimizer";
import "./PKColors.css";
import "./App.css";

type Loaded = { instance: InstanceInfo, raw: string, original: MasterStoryline };

type Props = {};
type State = { kind: 'ready' }
  | { kind: 'optimizing', loaded: Loaded, options: OptimizerConfig }
  | { kind: 'exploring', loaded: Loaded, options: OptimizerConfig }
  | { kind: 'optimize-error', loaded: Loaded, msg: string, log?: string }
  | { kind: 'processing', story: Storyline<WithRealizedGroups, WithLayerDescriptions> }
  | {
    kind: 'show',
    story: Storyline<WithAlignedGroups, WithLayerDescriptions>,
    fragments: DrawingFrag[],
  };

type Summary = { fileName: string, stats: OptimizationStats | 'disabled' | 'skipped-by-user' };

/** The parts of the layout that differ between the intermediate solutions and the final page. */
type LayoutMode = { alignmentMode: AlignCriterion, blockHandling: JustifyConfig["blockHandling"] };

type Drawn = { story: Storyline<WithAlignedGroups, WithLayerDescriptions>, fragments: DrawingFrag[] };

/** State of the selection-priority optimization on the final page. */
type SelOpt =
  | { kind: 'running', startedAt: number, controller: AbortController }
  | { kind: 'preview', result: SelectionOptimization, previous: Drawn, previousMaster: string }
  | { kind: 'error', msg: string, log?: string };

/** Time limit for re-optimizing a selection (it runs while the user waits on the final page). */
const SELECTION_TIME_LIMIT = 60;

/** The selected characters plus the members of the selected interactions. */
const selectedCharacters = (sel: Selection, story: Drawn['story']) => {
  const chars = new Set(sel.characters);
  for (const key of sel.interactions) {
    const { layer, topChar } = parseInteractionKey(key);
    story.layers[layer]?.groups.find(g => g.charactersOrdered[0] === topChar)?.charactersOrdered.forEach(c => chars.add(c));
  }
  return [...chars];
};

/** Interactions are keyed by their topmost character, which may change when a layer is reordered. */
const remapInteractions = (sel: Selection, story: Drawn['story']): Selection => {
  if (sel.interactions.size === 0) { return sel; }
  const interactions = new Set<string>();
  for (const key of sel.interactions) {
    const { layer, topChar } = parseInteractionKey(key);
    const group = story.layers[layer]?.groups.find(g => g.charactersOrdered.includes(topChar));
    if (group) { interactions.add(interactionKey(layer, group.charactersOrdered[0]!)); }
  }
  return { ...sel, interactions };
};


export const App = ({ }: Props) => {
  const [state, setState] = useState<State>({ kind: 'ready' });
  const [config, setConfig] = useState<UserConfig>(defaultConfig)
  const [optConfig, setOptConfigState] = useState<OptimizerConfig>(loadOptimizerConfig);
  const [health, setHealth] = useState<BackendHealth>({ kind: 'checking' });
  const [summary, setSummary] = useState<Summary | null>(null);
  const loadTokenRef = useRef<object | null>(null); // identifies the current load; anything older is ignored
  const [job, setJob] = useState<JobProgress | null>(null);
  const [selection, setSelection] = useState<Selection>(emptySelection);
  const [selectionTool, setSelectionTool] = useState<SelectionTool>('box');
  const [selectionTarget, setSelectionTarget] = useState<SelectionTarget>('both');
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [currentMaster, setCurrentMaster] = useState<string | null>(null); // the master file being shown
  const [selOpt, setSelOpt] = useState<SelOpt | null>(null);

  const setOptConfig = (c: OptimizerConfig) => { setOptConfigState(c); saveOptimizerConfig(c); };

  useEffect(() => { checkBackend().then(setHealth); }, []);

  useEffect(() => {
    if (state.kind === 'processing') {
      align(state.story, config.alignmentMode, config.gapRatio, config.alignContinuedMeetings)
        .then(aligned =>
          justifyLayers(aligned!, { blockHandling: config.blockHandling, layerStyle: config.layerWidth })
            .then(frags => [aligned, frags] as const)
        )
        .then(([aligned, fragments]) => setState({ kind: 'show', story: aligned!, fragments }));
    }
  }, [state]);

  useEffect(() => {
    if (state.kind === 'show') {
      setState({ kind: 'processing', story: state.story })
    }
  }, [config.alignmentMode, config.gapRatio, config.alignContinuedMeetings, config.blockHandling, config.layerWidth]);

  /** A .master file was parsed successfully: minimize crossings (if enabled), then lay out and draw it. */
  const onLoaded = (original: MasterStoryline, raw: string, fileName: string) => {
    const loaded: Loaded = {
      raw, original,
      instance: {
        fileName,
        numCharacters: new Set(original.layers.flatMap(l => l.groups.flatMap(g => g.characters))).size,
        numLayers: original.layers.length,
      },
    };
    setSelection(emptySelection);
    resetSelOpt();
    // the final page starts with the alignment chosen on the start page (and can change it there)
    setConfig(c => ({ ...c, alignmentMode: optConfig.intermediateAlignment }));
    setNames(new Map([...original.characterDescriptions].map(([id, c]) => [id, c.name.trim()])));
    if (!optConfig.enabled) {
      setSummary({ fileName, stats: 'disabled' });
      setCurrentMaster(raw);
      setState({ kind: 'processing', story: original });
      return;
    }

    const options = optConfig;
    const token = {};
    loadTokenRef.current = token;
    setJob(null);
    setState(options.showIntermediate ? { kind: 'exploring', loaded, options } : { kind: 'optimizing', loaded, options });

    startJob(raw, fileName, options).then(started => {
      if (loadTokenRef.current !== token) { // cancelled while the request was underway
        if (started.kind === 'pass') { stopJob(started.job.id); }
        return;
      }
      if (started.kind === 'error') {
        setState({ kind: 'optimize-error', loaded, msg: started.msg });
        return;
      }
      followJob(started.job, token, final => {
        if (options.showIntermediate) { return; } // the page shows the outcome itself
        if (final.status === 'done') {
          const best = final.solutions[final.solutions.length - 1];
          const parsed = best ? parseMaster(best.master) : null;
          if (!parsed || parsed.kind === 'error') {
            setState({ kind: 'optimize-error', loaded, msg: "The optimized file could not be read." });
            return;
          }
          setSummary({ fileName, stats: final.stats! });
          setCurrentMaster(best!.master);
          setState({ kind: 'processing', story: parsed.story });
        } else if (final.status === 'error') {
          setState({
            kind: 'optimize-error', loaded, msg: final.error?.msg ?? "unknown error",
            ...(final.error?.log ? { log: final.error.log } : {}),
          });
        }
      });
    });
  };

  /** Poll a job until it is no longer running, keeping `job` up to date. */
  const followJob = async (initial: JobView, token: object, onFinished: (p: JobProgress) => void) => {
    let p: JobProgress = {
      id: initial.id, status: initial.status, formulation: initial.formulation, timeLimit: initial.timeLimit,
      crossingsBefore: initial.crossingsBefore, elapsed: initial.elapsed, solutions: initial.solutions,
      stats: initial.stats, error: initial.error,
    };
    setJob(p);
    let failures = 0;
    while (p.status === 'running') {
      await new Promise(r => setTimeout(r, 400));
      if (loadTokenRef.current !== token) { return; }
      const v = await pollJob(p.id, p.solutions.length);
      if (loadTokenRef.current !== token) { return; }
      if (!v) {
        if (++failures >= 15) { p = { ...p, status: 'error', error: { msg: "Lost the connection to the optimization backend." } }; }
      } else {
        failures = 0;
        p = { ...p, status: v.status, elapsed: v.elapsed, stats: v.stats, error: v.error, solutions: [...p.solutions, ...v.solutions] };
      }
      setJob(p);
    }
    onFinished(p);
  };

  /** Abandon the current load: stop its solver (if any) and go back to the start page. */
  const cancel = () => {
    if (job && job.status === 'running') { stopJob(job.id); }
    loadTokenRef.current = null;
    setJob(null);
    setState({ kind: 'ready' });
  };

  /** The final page's layout mode. */
  const finalMode = (): LayoutMode => ({ alignmentMode: config.alignmentMode, blockHandling: config.blockHandling });

  /** How the intermediate solutions are drawn: the start page's alignment, no block LP without wiggle minimization. */
  const intermediateMode = (options: OptimizerConfig): LayoutMode => ({
    alignmentMode: options.intermediateAlignment,
    blockHandling: intermediateBlockHandling(options, config.blockHandling),
  });

  const computeLayout = async (master: string, mode: LayoutMode = finalMode()): Promise<Laid | null> => {
    const parsed = parseMaster(master);
    if (parsed.kind === 'error') { return null; }
    const aligned = await align(parsed.story, mode.alignmentMode, config.gapRatio, config.alignContinuedMeetings);
    const fragments = await justifyLayers(aligned!, { blockHandling: mode.blockHandling, layerStyle: config.layerWidth });
    return { story: aligned!, fragments };
  };

  /** Continue from the intermediate-solutions page with the chosen candidate. */
  const continueWith = (loaded: Loaded, options: OptimizerConfig, c: Candidate, laid: Laid | null) => {
    if (!job) { return; }
    if (job.status === 'running') { stopJob(job.id); }
    loadTokenRef.current = null;
    const fileName = loaded.instance.fileName;
    if (c.solution === null) {
      setSummary({ fileName, stats: 'skipped-by-user' });
    } else {
      const n = job.solutions.length;
      const isFinal = job.status === 'done' && c.position === n;
      const note = isFinal ? undefined
        : `solution ${c.position} of ${n}${job.status === 'done' ? "" : ", solver stopped early"}`;
      const stats: OptimizationStats = {
        ...(isFinal && job.stats ? job.stats : { formulation: job.formulation }),
        crossingsBefore: job.crossingsBefore,
        crossingsAfter: c.crossings,
        wallTime: job.elapsed,
        ...(note ? { note } : {}),
      };
      setSummary({ fileName, stats });
    }
    setCurrentMaster(c.master);
    // the drawing from the browsing page can only be reused if it was laid out like the final page would
    const inter = intermediateMode(options), fin = finalMode();
    if (laid && inter.alignmentMode === fin.alignmentMode && inter.blockHandling === fin.blockHandling) {
      setState({ kind: 'show', story: laid.story, fragments: laid.fragments });
    } else {
      const parsed = parseMaster(c.master);
      setState({ kind: 'processing', story: parsed.kind === 'pass' ? parsed.story : loaded.original });
    }
  };

  const loadAnother = () => {
    setSummary(null);
    setSelection(emptySelection);
    resetSelOpt();
    setState({ kind: 'ready' });
  };

  function resetSelOpt() {
    if (selOpt?.kind === 'running') { selOpt.controller.abort(); }
    setSelOpt(null);
  }

  /** Re-optimize the layers of the selection (plus margin) with priority on the selected characters. */
  const runSelectionOptimization = async () => {
    if (state.kind !== 'show' || currentMaster === null || selection.span === null || selOpt?.kind === 'running') { return; }
    const shown: Drawn = { story: state.story, fragments: state.fragments };
    const master = currentMaster;
    const controller = new AbortController();
    setSelOpt({ kind: 'running', startedAt: Date.now(), controller });
    try {
      const r = await optimizeSelection({
        master, characters: selectedCharacters(selection, shown.story), span: selection.span,
        margin: optConfig.selectionMargin, weight: optConfig.selectionWeight, timeLimit: SELECTION_TIME_LIMIT,
        seed: optConfig.seed,
      }, controller.signal);
      if (controller.signal.aborted) { return; }
      if (r.kind === 'error') { setSelOpt({ kind: 'error', msg: r.msg, ...(r.log ? { log: r.log } : {}) }); return; }
      const laid = await computeLayout(r.result.master);
      if (controller.signal.aborted) { return; }
      if (!laid) { setSelOpt({ kind: 'error', msg: "the optimized file could not be read" }); return; }
      setSelection(s => remapInteractions(s, laid.story));
      setSelOpt({ kind: 'preview', result: r.result, previous: shown, previousMaster: master });
      setCurrentMaster(r.result.master);
      setState({ kind: 'show', story: laid.story, fragments: laid.fragments });
    } catch {
      // cancelled
    }
  };

  const acceptSelectionOptimization = (result: SelectionOptimization) => {
    setSummary(s => s && typeof s.stats === 'object'
      ? { ...s, stats: { ...s.stats, crossingsAfter: result.after.total, note: "selection re-optimized" } }
      : s);
    setSelOpt(null);
  };

  const revertSelectionOptimization = (previous: Drawn, previousMaster: string) => {
    setSelection(s => remapInteractions(s, previous.story));
    setCurrentMaster(previousMaster);
    setState({ kind: 'show', story: previous.story, fragments: previous.fragments });
    setSelOpt(null);
  };

  if (state.kind === 'ready' || state.kind === 'optimizing' || state.kind === 'optimize-error') {
    return <React.Fragment>
      <OptimizerSettings config={optConfig} setConfig={setOptConfig} health={health} />
      <SelectFile handler={masterFilesWithSource(onLoaded)} />
      {state.kind === 'optimizing'
        ? <OptimizingDialog kind="optimizing" instance={state.loaded.instance}
          description={describeOptimizerConfig(state.options)} timeout={state.options.timeout} onCancel={cancel}
          {...(job && job.solutions.length
            ? { progress: `best so far: ${job.solutions[job.solutions.length - 1]!.crossings} crossings (${job.solutions.length} solution${job.solutions.length === 1 ? "" : "s"})` }
            : {})} />
        : state.kind === 'optimize-error'
          ? <OptimizingDialog kind="error" instance={state.loaded.instance} msg={state.msg}
            {...(state.log ? { log: state.log } : {})}
            onBack={() => setState({ kind: 'ready' })}
            onShowUnoptimized={() => {
              setSummary({ fileName: state.loaded.instance.fileName, stats: 'skipped-by-user' });
              setCurrentMaster(state.loaded.raw);
              setState({ kind: 'processing', story: state.loaded.original });
            }} />
          : ""}
    </React.Fragment>;
  } if (state.kind === 'exploring') {
    if (!job) {
      return <p {...{ className: "explore-hint" }} style={{ margin: "1ex" }}>starting the solver…</p>;
    }
    const { loaded, options } = state;
    const mode = intermediateMode(options);
    return <ExploreSolutions instance={loaded.instance} job={job} inputMaster={loaded.raw}
      layout={master => computeLayout(master, mode)} oneDistance={config.oneDistance}
      drawing={mode.alignmentMode === 'strict-center'
        ? "drawn centered, without wiggle minimization"
        : `drawn with ${alignmentLabels[mode.alignmentMode]} alignment`}
      onStop={() => stopJob(job.id)} onBack={cancel}
      onContinue={(c, laid) => continueWith(loaded, options, c, laid)} />;
  } if (state.kind === 'show') {
    printMetrics(state.story, state.fragments);
    return <React.Fragment>
      {summary ? <OptimizationSummary fileName={summary.fileName} stats={summary.stats} onLoadAnother={loadAnother} /> : ""}
      <SettingsComponent config={config} setConfig={setConfig} />
      <SelectionToolbar tool={selectionTool} setTool={setSelectionTool} target={selectionTarget}
        setTarget={setSelectionTarget} selection={selection} setSelection={setSelection} />
      <SelectionOptimizerBar weight={optConfig.selectionWeight} setWeight={w => setOptConfig({ ...optConfig, selectionWeight: w })}
        margin={optConfig.selectionMargin} setMargin={m => setOptConfig({ ...optConfig, selectionMargin: m })}
        span={selection.span} layerTitle={l => state.story.layers[l]?.layerDescription ?? `${l}`}
        numCharacters={selectedCharacters(selection, state.story).length}
        busy={selOpt !== null && selOpt.kind !== 'error'} onOptimize={runSelectionOptimization} />
      <StorylineComponent fragments={state.fragments} oneDistance={config.oneDistance}
        selection={selection} onSelectionChange={setSelection} tool={selectionTool} target={selectionTarget} />
      <SelectionDetails selection={selection} story={state.story} names={names} />
      {selOpt === null ? ""
        : selOpt.kind === 'running'
          ? <SelectionOptimizerPanel state={{ kind: 'running', startedAt: selOpt.startedAt, cancel: resetSelOpt }} />
          : selOpt.kind === 'error'
            ? <SelectionOptimizerPanel state={{ kind: 'error', msg: selOpt.msg, ...(selOpt.log ? { log: selOpt.log } : {}), dismiss: () => setSelOpt(null) }} />
            : <SelectionOptimizerPanel state={{
              kind: 'preview', result: selOpt.result,
              accept: () => acceptSelectionOptimization(selOpt.result),
              revert: () => revertSelectionOptimization(selOpt.previous, selOpt.previousMaster),
            }} />}
    </React.Fragment>
  } else {
    return "";
  }
}
