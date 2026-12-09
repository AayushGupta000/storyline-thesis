/* SPDX-FileCopyrightText: 2024 Tim Hegemann <hegemann@informatik.uni-wuerzburg.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React, { useEffect, useRef, useState } from "react";
import { align } from "../model/Align";
import { Storyline, WithAlignedGroups, WithLayerDescriptions, WithRealizedGroups } from "../model/Storyline";
import { DrawingFrag, justifyLayers } from "../model/Justify";
import { StorylineComponent } from "./StorylineComponent";
import { masterFilesWithSource, parseMaster, SelectFile } from "./StorylineFromFile";
import { defaultConfig, UserConfig } from "../model/Config";
import { SettingsComponent } from "./SettingsComponent";
import { printMetrics } from "../model/Metrics";
import { MasterStoryline } from "../io/sgb";
import { BackendHealth, checkBackend, JobView, OptimizationStats, pollJob, startJob, stopJob } from "../io/optimizer";
import { Candidate, ExploreSolutions, JobProgress, Laid } from "./ExploreSolutions";
import { describeOptimizerConfig, loadOptimizerConfig, OptimizerConfig, saveOptimizerConfig } from "../model/OptimizerConfig";
import { OptimizerSettings } from "./OptimizerSettings";
import { InstanceInfo, OptimizationSummary, OptimizingDialog } from "./OptimizingDialog";
import { SelectionDetails, SelectionToolbar } from "./SelectionToolbar";
import { emptySelection, Selection, SelectionTarget, SelectionTool } from "../model/Selection";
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
    setNames(new Map([...original.characterDescriptions].map(([id, c]) => [id, c.name.trim()])));
    if (!optConfig.enabled) {
      setSummary({ fileName, stats: 'disabled' });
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

  const computeLayout = async (master: string): Promise<Laid | null> => {
    const parsed = parseMaster(master);
    if (parsed.kind === 'error') { return null; }
    const aligned = await align(parsed.story, config.alignmentMode, config.gapRatio, config.alignContinuedMeetings);
    const fragments = await justifyLayers(aligned!, { blockHandling: config.blockHandling, layerStyle: config.layerWidth });
    return { story: aligned!, fragments };
  };

  /** Continue from the intermediate-solutions page with the chosen candidate. */
  const continueWith = (loaded: Loaded, c: Candidate, laid: Laid | null) => {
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
    if (laid) {
      setState({ kind: 'show', story: laid.story, fragments: laid.fragments });
    } else {
      const parsed = parseMaster(c.master);
      setState({ kind: 'processing', story: parsed.kind === 'pass' ? parsed.story : loaded.original });
    }
  };

  const loadAnother = () => {
    setSummary(null);
    setSelection(emptySelection);
    setState({ kind: 'ready' });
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
              setState({ kind: 'processing', story: state.loaded.original });
            }} />
          : ""}
    </React.Fragment>;
  } if (state.kind === 'exploring') {
    if (!job) {
      return <p {...{ className: "explore-hint" }} style={{ margin: "1ex" }}>starting the solver…</p>;
    }
    const loaded = state.loaded;
    return <ExploreSolutions instance={loaded.instance} job={job} inputMaster={loaded.raw}
      layout={computeLayout} oneDistance={config.oneDistance}
      onStop={() => stopJob(job.id)} onBack={cancel}
      onContinue={(c, laid) => continueWith(loaded, c, laid)} />;
  } if (state.kind === 'show') {
    printMetrics(state.story, state.fragments);
    return <React.Fragment>
      {summary ? <OptimizationSummary fileName={summary.fileName} stats={summary.stats} onLoadAnother={loadAnother} /> : ""}
      <SettingsComponent config={config} setConfig={setConfig} />
      <SelectionToolbar tool={selectionTool} setTool={setSelectionTool} target={selectionTarget}
        setTarget={setSelectionTarget} selection={selection} setSelection={setSelection} />
      <StorylineComponent fragments={state.fragments} oneDistance={config.oneDistance}
        selection={selection} onSelectionChange={setSelection} tool={selectionTool} target={selectionTarget} />
      <SelectionDetails selection={selection} story={state.story} names={names} />
    </React.Fragment>
  } else {
    return "";
  }
}
