// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Local backend for NarratiViz-ILP.
//  - serves the production build (../build)
//  - POST /api/jobs:           minimizes crossings of a .master instance with the
//    Gurobi-based storyline_sl solver, in the background
//  - POST /api/selection-jobs: re-optimizes the layers around a selection (window.js)
//    with gurobi_cl, in the background
//  - GET, DELETE /api/jobs/<id>: poll either kind of job for the solutions found so far; stop it
//  - POST /api/optimize:       like /api/jobs, but answers with the final result
//  - GET  /api/health:         reports whether the solver binary can be found
//
// No dependencies besides Node.js. On Windows the (Linux) solver binary is run
// through WSL; when this server itself runs on Linux the binary is run directly.
//
// Environment variables:
//   PORT          port to listen on (default 8771)
//   SOLVER_PATH   path to storyline_sl (default ../../revisiting_ilps_code/Source Code/build/storyline_sl)
//   WSL_DISTRO    WSL distribution to use (default: WSL's default distribution)
//   WORK_DIR      where per-job working directories are created (default: OS temp dir)
//   KEEP_TMP=1    keep the per-job working directories for debugging

'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const {
  ConversionError, parseMaster, masterToSl, applySlResult, applyLayerGroups, decodeSol, countCrossings,
} = require('./masterSl');
const { buildWindowModel, decodeWindowSol, windowStats, applyWindow } = require('./window');

const PORT = parseInt(process.env.PORT || '8771', 10);
const BUILD_DIR = path.resolve(__dirname, '..', 'build');
const SOLVER_PATH = process.env.SOLVER_PATH ||
  path.resolve(__dirname, '..', '..', 'revisiting_ilps_code', 'Source Code', 'build', 'storyline_sl');
const WORK_DIR = process.env.WORK_DIR || os.tmpdir();
const USE_WSL = process.platform === 'win32';
const WSL_PREFIX = process.env.WSL_DISTRO ? ['-d', process.env.WSL_DISTRO] : [];

// Gurobi installation used for the selection-window models (solved with its command-line tool)
const GUROBI_HOME = process.env.GUROBI_HOME || '/opt/gurobi1303/linux64';
const GUROBI_CL = `${GUROBI_HOME}/bin/gurobi_cl`;

const FORMULATIONS = ['STANDARD', 'CALLBACK', 'LAZY', 'QUADRATIC', 'QUADRATICLAZY', 'EXPERIMENTAL',
  'EXPERIMENTALLAZY', 'QUADRATICEXPERIMENTAL', 'QUADRATICEXPERIMENTALLAZY'];
const HEURISTICS = { none: 0, barycenter: 1, 'iterated-ilp': 2 };

const toSolverPath = p => {
  if (!USE_WSL || p.startsWith('/')) return p.replace(/\\/g, '/');
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  if (!m) throw new Error(`cannot translate path for WSL: ${p}`);
  return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
};

const solverExists = () => {
  if (!USE_WSL || !SOLVER_PATH.startsWith('/')) return fs.existsSync(SOLVER_PATH);
  return spawnSync('wsl.exe', [...WSL_PREFIX, '-e', 'test', '-x', SOLVER_PATH]).status === 0;
};

// ---------------------------------------------------------------------------
// solver invocation

const int = (v, lo, hi, dflt) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : dflt;
};

/** Validate client options and translate them to storyline_sl command-line flags. */
function solverArgs(o = {}) {
  const formulation = FORMULATIONS.includes(o.formulation) ? o.formulation : 'EXPERIMENTALLAZY';
  const heuristic = HEURISTICS[o.heuristic] ?? 0;
  const args = ['--solver', formulation, '--timeout', String(int(o.timeout, 1, 86400, 300)),
    '--seed', String(int(o.seed, 0, 2 ** 31 - 1, 0)), '--heuristic', String(heuristic), '--result-to-sl'];
  if (o.removeSymmetries) args.push('--removesymmetries');
  if (o.rounding) args.push('--rounding');
  if (heuristic === 2) {
    args.push('--stepsize', String(int(o.stepsize, 1, 10000, 5)));
    if (o.variableIntervalsize) args.push('--variable-intervalsize');
    else args.push('--intervalsize', String(int(o.intervalsize, 1, 10000, 30)));
  }
  return { formulation, args };
}

/** Run storyline_sl on `<dir>/instance.sl`. Resolves with stdout+stderr; rejects if the run is cancelled. */
function runSolver(dir, args, signal) {
  const slFile = toSolverPath(path.join(dir, 'instance.sl'));
  return runProcess(dir, SOLVER_PATH.startsWith('/') ? SOLVER_PATH : toSolverPath(SOLVER_PATH), [slFile, ...args], {}, signal);
}

/**
 * Run a (Linux) program with working directory `dir`, through WSL on Windows. The command line must
 * contain the name of `dir` (e.g. an absolute input path) so that a cancelled run can be found by pkill.
 */
function runProcess(dir, exe, args, env, signal) {
  const envArgs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const [cmd, cmdArgs, opts] = USE_WSL
    ? ['wsl.exe', [...WSL_PREFIX, '--cd', dir, '-e', ...(envArgs.length ? ['env', ...envArgs] : []), exe, ...args], {}]
    : [exe, args, { cwd: dir, env: { ...process.env, ...env } }];

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { ...opts, windowsHide: true });
    let output = '';
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    const onAbort = () => {
      child.kill();
      // killing wsl.exe does not reliably stop the Linux process; the job dir name is unique
      if (USE_WSL) spawn('wsl.exe', [...WSL_PREFIX, '-e', 'pkill', '-f', path.basename(dir)], { windowsHide: true });
      reject(new Error('cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', err => { signal.removeEventListener('abort', onAbort); reject(err); });
    child.on('close', code => {
      signal.removeEventListener('abort', onAbort);
      resolve({ code, output });
    });
  });
}

const tail = (s, n = 40) => s.split(/\r?\n/).filter(l => l.trim()).slice(-n).join('\n');

// ---------------------------------------------------------------------------
// jobs: one solver run each. Gurobi writes every new incumbent to inter_<n>.sol
// (SolFiles parameter, set through gurobi.env in the job directory), which we
// decode and expose while the solver is still running.

const jobs = new Map();
const SOLUTION_POLL_MS = 200;
// a client that stops polling for this long has gone away (browsers let hidden tabs poll only once a minute)
const ABANDONED_AFTER_MS = 90_000;
const FORGET_AFTER_MS = 15 * 60_000;

const solFileNumber = f => parseInt(/^inter_(\d+)\.sol$/.exec(f)[1], 10);

/**
 * Watches a job directory for complete intermediate solutions. `decode` turns the text of a .sol file into
 * a solution ({ master, crossings, objective, ... }), or null if it is incomplete or not worth listing.
 */
function solutionWatcher(dir, decode, startedAt, onSolution) {
  const handled = new Map(); // file -> signature already processed
  const pending = new Map(); // file -> signature seen once; processed when unchanged on the next scan
  let lastMaster = null;

  const scan = (final = false) => {
    let files;
    try { files = fs.readdirSync(dir).filter(f => /^inter_\d+\.sol$/.test(f)); } catch { return; }
    files.sort((a, b) => solFileNumber(a) - solFileNumber(b));
    for (const f of files) {
      let st;
      try { st = fs.statSync(path.join(dir, f)); } catch { continue; }
      const sig = `${st.size}:${st.mtimeMs}`;
      if (handled.get(f) === sig) continue;
      if (!final && pending.get(f) !== sig) { pending.set(f, sig); continue; } // may still be written
      pending.delete(f);
      handled.set(f, sig);
      let text;
      try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { handled.delete(f); continue; }
      const solution = decode(text);
      if (!solution || solution.master === lastMaster) continue;
      lastMaster = solution.master;
      // several solutions may be picked up by one scan, so use the time the file was written
      const foundAt = Math.max(0, Math.min(Date.now(), st.mtimeMs) - startedAt) / 1000;
      onSolution({ ...solution, foundAt });
    }
  };
  return { scan };
}

function noSolutionMessage(output, code, args) {
  const timeLimit = args[args.indexOf('--timeout') + 1];
  const errorCode = /Error code = (\d+)/.exec(output)?.[1];
  if (/Best objective -/.test(output) || errorCode === '10005') {
    return `Gurobi found no feasible solution within the time limit of ${timeLimit} s, so there is nothing to display. ` +
      'Try a longer time limit, or turn symmetry breaking off (on large instances Gurobi often finds a first solution sooner without it).';
  }
  if (/HostID mismatch|No Gurobi license|license.*expired/i.test(output) || errorCode === '10009') {
    return 'Gurobi license problem - see the solver log below.';
  }
  return `the solver did not produce a solution (exit code ${code}${errorCode ? `, Gurobi error ${errorCode}` : ''}).`;
}

function createJob(fields) {
  const job = {
    id: crypto.randomUUID(),
    status: 'running', // running | done | stopped | error
    solutions: [],
    result: null,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
    lastPoll: Date.now(),
    controller: new AbortController(),
    ...fields,
  };
  jobs.set(job.id, job);
  console.log(`job ${job.id.slice(0, 8)}: ${job.fileName} [${job.formulation}] started`);
  return job;
}

const addSolution = (job, solution) => job.solutions.push({ index: job.solutions.length, ...solution });

/**
 * Run a job's solver in a fresh working directory, listing the intermediate solutions while it runs.
 *  - prepare(dir):             write the solver's input files
 *  - run(dir):                 run the solver, resolves with { code, output }
 *  - decode(text):             see solutionWatcher
 *  - finish(dir, code, output): read the final result, returns job.result; throws if there is none
 */
async function executeJob(job, { prefix, prepare, run, decode, finish }) {
  const dir = fs.mkdtempSync(path.join(WORK_DIR, prefix));
  const watcher = solutionWatcher(dir, decode, job.startedAt, sol => addSolution(job, sol));
  let timer = null;
  try {
    prepare(dir);
    timer = setInterval(() => watcher.scan(false), SOLUTION_POLL_MS);
    const { code, output } = await run(dir);
    clearInterval(timer);
    watcher.scan(true);
    job.result = finish(dir, code, output);
    job.status = 'done';
    console.log(`job ${job.id.slice(0, 8)}: done, ${job.crossingsBefore} -> ${job.result.stats.crossingsAfter} crossings, ` +
      `${job.solutions.length} solutions, ${job.result.stats.wallTime}s`);
  } catch (err) {
    if (timer) clearInterval(timer);
    if (job.controller.signal.aborted) {
      watcher.scan(true);
      job.status = 'stopped';
      console.log(`job ${job.id.slice(0, 8)}: stopped with ${job.solutions.length} solutions`);
    } else {
      job.status = 'error';
      job.error = { msg: err.message, log: err.log };
      console.log(`job ${job.id.slice(0, 8)}: failed: ${err.log ? err.message : err.stack}`);
    }
  } finally {
    job.finishedAt = Date.now();
    if (!process.env.KEEP_TMP) {
      // after a stop the Linux process may need a moment to exit and release its files
      const remove = () => {
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
        catch (err) { console.log(`  warning: could not remove ${dir}: ${err.message}`); }
      };
      if (job.status === 'stopped') setTimeout(remove, 2000); else remove();
    }
  }
}

/** Validate and convert the instance, then start the solver in the background. Throws ConversionError synchronously. */
function startJob(body) {
  const master = parseMaster(String(body.master ?? ''));
  const conv = masterToSl(master);
  const { formulation, args } = solverArgs(body.options);
  const job = createJob({
    fileName: String(body.fileName ?? 'instance'),
    formulation,
    timeLimit: Number(args[args.indexOf('--timeout') + 1]),
    crossingsBefore: countCrossings(master.layers.map(l => l.groups)),
  });

  if (conv.numSlLayers === 0) {
    const text = master.lines.join('\n');
    addSolution(job, { crossings: job.crossingsBefore, objective: null, foundAt: 0, master: text });
    job.result = { stats: { skipped: true, crossingsBefore: job.crossingsBefore, crossingsAfter: job.crossingsBefore } };
    job.status = 'done';
    job.finishedAt = Date.now();
    job.done = Promise.resolve();
    return job;
  }

  job.done = executeJob(job, {
    prefix: 'nvilp-',
    prepare: dir => {
      fs.writeFileSync(path.join(dir, 'instance.sl'), conv.sl);
      fs.writeFileSync(path.join(dir, 'gurobi.env'), 'SolFiles inter\n');
    },
    run: dir => runSolver(dir, args, job.controller.signal),
    decode: text => {
      const decoded = decodeSol(text, conv);
      if (!decoded) return null; // incomplete, or a sub-model's solution
      const applied = applyLayerGroups(master, conv, decoded.groups);
      return { crossings: countCrossings(applied.optimizedLayers), objective: decoded.objective, master: applied.master };
    },
    finish: (dir, code, output) => {
      const resultFile = `${job.formulation}_instance.sl`;
      const files = fs.readdirSync(dir);
      if (!files.includes(resultFile)) {
        throw Object.assign(new Error(noSolutionMessage(output, code, args)), { log: tail(output) });
      }
      let solverStats = {};
      const jsonFile = files.find(f => f.endsWith('.json'));
      if (jsonFile) { try { solverStats = JSON.parse(fs.readFileSync(path.join(dir, jsonFile), 'utf8')); } catch { } }

      const applied = applySlResult(master, conv, fs.readFileSync(path.join(dir, resultFile), 'utf8'));
      const crossingsAfter = countCrossings(applied.optimizedLayers);
      // Gurobi's reported final solution may be a different ordering with the same number of crossings
      // as the last intermediate one; only list it if it is actually better (or nothing was listed yet).
      const best = job.solutions[job.solutions.length - 1];
      if (!best || crossingsAfter < best.crossings) {
        addSolution(job, {
          crossings: crossingsAfter, objective: solverStats.crossings ?? null,
          foundAt: (Date.now() - job.startedAt) / 1000, master: applied.master,
        });
      }
      const gap = typeof solverStats.gap === 'number' ? solverStats.gap : null;
      const timedOut = solverStats.timeout === 'True';
      return {
        stats: {
          formulation: job.formulation,
          crossingsBefore: job.crossingsBefore,
          crossingsAfter: job.solutions[job.solutions.length - 1].crossings,
          solverCrossings: typeof solverStats.crossings === 'number' ? Math.round(solverStats.crossings) : null,
          lowerBound: typeof solverStats.lowerbound === 'number' ? solverStats.lowerbound : null,
          gap,
          optimal: !timedOut && gap !== null && gap < 1e-4,
          timedOut,
          solverTime: typeof solverStats.time === 'number' ? solverStats.time : null,
          wallTime: (Date.now() - job.startedAt) / 1000,
          bbNodes: solverStats.bbnodes ?? null,
          numCharacters: conv.numChars,
          numSolverLayers: conv.numSlLayers,
          args,
        },
        log: tail(output, 15),
      };
    },
  });
  return job;
}

/**
 * Selection-priority re-optimization: solve only a window of layers (see window.js).
 * body: { master, characters: string[], span: [first, last] (master layer indices),
 *         margin, weight: 1 | 3 | 10 | 'strict', timeLimit, seed }
 * The job lists only solutions that improve the weighted objective, compared to the current layout and
 * to each other. Besides the crossings of the whole drawing, each has the number of prioritized crossings
 * (`selected`) and of all crossings that the window can influence (`local`).
 */
function startSelectionJob(body) {
  const master = parseMaster(String(body.master ?? ''));
  const model = buildWindowModel(master, {
    characters: Array.isArray(body.characters) ? body.characters : [],
    span: Array.isArray(body.span) && body.span.length === 2 ? body.span.map(Number) : [0, 0],
    margin: body.margin, weight: body.weight,
  });
  const timeLimit = int(body.timeLimit, 1, 3600, 60);
  const seed = int(body.seed, 0, 2 ** 31 - 1, 0);
  const before = windowStats(master.layers.map(l => l.groups), model);
  const job = createJob({
    fileName: `selection, layers ${model.window.free.join('-')}, W=${model.window.W}, ${model.size.binaries} binaries`,
    formulation: 'selection window',
    timeLimit,
    crossingsBefore: before.total,
    selectedBefore: before.selected,
    localBefore: before.local,
  });

  const weighted = s => model.window.W * s.selected + (s.total - s.selected);
  let best = weighted(before);
  /** The solution in a .sol file, or null unless it beats everything seen so far. */
  const improvement = text => {
    const applied = applyWindow(master, model, decodeWindowSol(text, model));
    const { total, selected, local } = windowStats(applied.optimizedLayers, model);
    const cost = weighted({ total, selected });
    if (cost >= best) return null;
    best = cost;
    return { crossings: total, selected, local, objective: null, master: applied.master };
  };

  job.done = executeJob(job, {
    prefix: 'nvwin-',
    prepare: dir => {
      fs.writeFileSync(path.join(dir, 'window.lp'), model.lp);
      fs.writeFileSync(path.join(dir, 'start.mst'), model.start);
    },
    run: dir => runProcess(dir, GUROBI_CL, [
      `TimeLimit=${timeLimit}`, `Seed=${seed}`, 'MIPGap=0', 'MIPGapAbs=0.5', 'SolFiles=inter',
      'ResultFile=window.sol', 'InputFile=start.mst', toSolverPath(path.join(dir, 'window.lp')),
    ], { LD_LIBRARY_PATH: `${GUROBI_HOME}/lib` }, job.controller.signal),
    decode: text => {
      try { return improvement(text); } catch { return null; } // incomplete file
    },
    finish: (dir, code, output) => {
      const solFile = path.join(dir, 'window.sol');
      if (!fs.existsSync(solFile)) {
        throw Object.assign(new Error(`gurobi_cl did not produce a solution (exit code ${code})`), { log: tail(output) });
      }
      const last = improvement(fs.readFileSync(solFile, 'utf8'));
      if (last) addSolution(job, { ...last, foundAt: (Date.now() - job.startedAt) / 1000 });
      return {
        stats: {
          formulation: job.formulation,
          crossingsBefore: before.total,
          crossingsAfter: job.solutions[job.solutions.length - 1]?.crossings ?? before.total,
          optimal: /Optimal solution found/.test(output),
          timedOut: /Time limit reached/.test(output),
          wallTime: (Date.now() - job.startedAt) / 1000,
        },
        log: tail(output, 15),
      };
    },
  });
  return job;
}

const jobView = (job, from) => ({
  id: job.id,
  status: job.status,
  fileName: job.fileName,
  formulation: job.formulation,
  timeLimit: job.timeLimit,
  crossingsBefore: job.crossingsBefore,
  selectedBefore: job.selectedBefore,
  localBefore: job.localBefore,
  elapsed: ((job.finishedAt ?? Date.now()) - job.startedAt) / 1000,
  totalSolutions: job.solutions.length,
  solutions: job.solutions.slice(from),
  stats: job.result?.stats ?? null,
  error: job.error,
});

// stop jobs nobody watches any more, forget old ones
setInterval(() => {
  const now = Date.now();
  for (const job of jobs.values()) {
    if (job.status === 'running' && job.watched && now - job.lastPoll > ABANDONED_AFTER_MS) {
      console.log(`job ${job.id.slice(0, 8)}: no longer polled, stopping`);
      job.controller.abort();
    }
    if (job.finishedAt && now - job.finishedAt > FORGET_AFTER_MS) jobs.delete(job.id);
  }
}, 5000).unref();

/** One-shot optimization (used by POST /api/optimize, e.g. for scripting). */
async function optimize(body, signal) {
  const job = startJob(body);
  const onAbort = () => job.controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  await job.done;
  signal.removeEventListener('abort', onAbort);
  if (job.status === 'done') {
    return { master: job.solutions[job.solutions.length - 1].master, stats: job.result.stats, log: job.result.log };
  }
  if (job.status === 'stopped') throw new Error('cancelled');
  throw Object.assign(new Error(job.error.msg), { log: job.error.log });
}

// ---------------------------------------------------------------------------
// HTTP

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.ico': 'image/x-icon', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png',
};

const sendJson = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

function readJsonBody(req, res, handler) {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return sendJson(res, 400, { ok: false, error: 'invalid JSON body' }); }
    handler(body);
  });
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.normalize(path.join(BUILD_DIR, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(BUILD_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end(fs.existsSync(BUILD_DIR) ? 'not found' : 'build/ missing - run "npm run build" first');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');

  if (pathname === '/api/health' && req.method === 'GET') {
    const exists = solverExists();
    return sendJson(res, 200, { ok: exists, solver: SOLVER_PATH, viaWsl: USE_WSL, formulations: FORMULATIONS });
  }

  // start a job; both answer { ok, job }
  //   POST /api/jobs            { master, fileName, options }
  //   POST /api/selection-jobs  see startSelectionJob
  const start = { '/api/jobs': startJob, '/api/selection-jobs': startSelectionJob }[pathname];
  if (start && req.method === 'POST') {
    return readJsonBody(req, res, body => {
      try {
        const job = start(body);
        job.watched = true;
        sendJson(res, 200, { ok: true, job: jobView(job, 0) });
      } catch (err) {
        console.log(`  rejected: ${err instanceof ConversionError ? err.message : err.stack}`);
        sendJson(res, err instanceof ConversionError ? 422 : 500, { ok: false, error: err.message });
      }
    });
  }

  // poll a job: GET /api/jobs/<id>?from=<number of solutions already received>; stop it: DELETE
  const jobMatch = /^\/api\/jobs\/([0-9a-f-]+)$/.exec(pathname);
  if (jobMatch) {
    const job = jobs.get(jobMatch[1]);
    if (!job) return sendJson(res, 404, { ok: false, error: 'unknown job' });
    if (req.method === 'GET') {
      job.lastPoll = Date.now();
      const from = Math.max(0, parseInt(new URL(req.url, 'http://x').searchParams.get('from') ?? '0', 10) || 0);
      return sendJson(res, 200, { ok: true, job: jobView(job, from) });
    }
    if (req.method === 'DELETE') {
      if (job.status === 'running') job.controller.abort();
      return job.done.then(() => sendJson(res, 200, { ok: true, job: jobView(job, job.solutions.length) }));
    }
  }

  // one-shot optimization, answers when the solver has finished
  if (pathname === '/api/optimize' && req.method === 'POST') {
    return readJsonBody(req, res, async body => {
      const controller = new AbortController();
      // client went away before we answered -> stop the solver
      res.on('close', () => { if (!res.writableFinished) controller.abort(); });
      try {
        const result = await optimize(body, controller.signal);
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        if (controller.signal.aborted) return;
        sendJson(res, err instanceof ConversionError ? 422 : 500, { ok: false, error: err.message, log: err.log });
      }
    });
  }

  if (req.method === 'GET') return serveStatic(req, res);
  res.writeHead(405); res.end();
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`NarratiViz-ILP running at http://127.0.0.1:${PORT}/`);
    console.log(`solver: ${SOLVER_PATH}${USE_WSL ? ' (via WSL)' : ''}`);
  });
}

module.exports = { server, optimize, startJob, startSelectionJob, jobView };
