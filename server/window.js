// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Selection-priority re-optimization ("mode A"): re-solve the crossing ILP only on a window of
// layers around a selected span, keeping every other layer exactly as it is.
//
// Objective (per crossing between two consecutive layers, at least one of them inside the window):
//   weight W  if the crossing involves a selected character and both layers lie inside the span,
//   weight 1  otherwise (window layers outside the span, the margin, and the two transitions to
//             the fixed layers right before and after the window).
// W = 'strict' picks a weight larger than the number of all other crossing terms, which makes the
// objective lexicographic: first the fewest selected crossings, then the fewest other crossings.
//
// The model is the textbook linear-ordering formulation (one binary per pair of characters per
// layer, transitivity as lazy constraints, contiguous groups as equalities). It is written as an
// LP file and solved by gurobi_cl, starting from the current layout (so the result is never worse
// under the objective, even when the time limit is hit).

'use strict';

const { ConversionError, masterToSl, applyLayerGroups, countCrossings } = require('./masterSl');

const WEIGHTS = { 1: 1, 3: 3, 10: 10, strict: 'strict' };

/** Crossings between consecutive layers t, t+1 with from <= t < to, restricted to pairs accepted by `pairOk`. */
function countCrossingsIn(layerGroups, from, to, pairOk) {
  let total = 0;
  for (let t = Math.max(0, from); t < Math.min(to, layerGroups.length - 1); t++) {
    const a = layerGroups[t].flat();
    const posB = new Map(layerGroups[t + 1].flat().map((c, i) => [c, i]));
    const common = a.filter(c => posB.has(c));
    for (let i = 0; i < common.length; i++)
      for (let j = i + 1; j < common.length; j++)
        if (posB.get(common[i]) > posB.get(common[j]) && pairOk(common[i], common[j])) total++;
  }
  return total;
}

/**
 * Build the window model.
 * @param master   parsed master file (parseMaster)
 * @param request  { characters: string[] (codes), span: [first, last] master layer indices,
 *                   margin: number of master layers, weight: 1 | 3 | 10 | 'strict' }
 */
function buildWindowModel(master, request) {
  const conv = masterToSl(master);
  const L = master.layers.length;
  const clamp = t => Math.max(0, Math.min(L - 1, t));
  const [s0, s1] = [clamp(Math.min(...request.span)), clamp(Math.max(...request.span))];
  const margin = Math.max(0, Math.min(1000, Math.floor(Number(request.margin) || 0)));
  const weight = WEIGHTS[request.weight] ?? 'strict';

  // master layer range -> .sl layer range (layers with < 2 characters have no .sl layer)
  const slRange = (from, to) => {
    const ids = conv.layerToSl.slice(clamp(from), clamp(to) + 1).filter(s => s !== -1);
    return ids.length ? [Math.min(...ids), Math.max(...ids)] : null;
  };
  let span = slRange(s0, s1);
  if (!span) throw new ConversionError('the selected layers contain no layer with two or more characters');
  if (span[0] === span[1]) { // a single layer: prioritize the transitions into and out of it
    span = [Math.max(0, span[0] - 1), Math.min(conv.numSlLayers - 1, span[1] + 1)];
  }
  const free = slRange(s0 - margin, s1 + margin);
  const F0 = Math.min(free[0], span[0]), F1 = Math.max(free[1], span[1]);
  // the master layers that make up the (possibly widened) span, for reporting
  const masterSpan = [conv.layerToSl.indexOf(span[0]), conv.layerToSl.lastIndexOf(span[1])];

  const selected = new Set((request.characters ?? []).map(String).filter(c => conv.slIndex.has(c)));
  if (selected.size === 0) throw new ConversionError('no selected character appears in a layer the solver sees');

  const idx = c => conv.slIndex.get(c);              // 1-based .sl index
  const isFree = t => t >= F0 && t <= F1;
  // current top-to-bottom order (codes). Consecutive equal master layers share one .sl layer but
  // may be ordered differently in the file; for the fixed layer before the window use the copy
  // that is adjacent to it (the window itself is rewritten completely).
  const order = t => t < F0
    ? master.layers[conv.layerToSl.lastIndexOf(t)].groups.flat()
    : conv.slLayerGroups[t].flat();
  const v = (t, a, b) => `x_${t}_${a}_${b}`;          // a < b (indices); 1 = a above b

  // a literal "a above b" in a free layer as [name, coef, constant]
  const above = (t, ca, cb) => {
    const [a, b] = [idx(ca), idx(cb)];
    return a < b ? [v(t, a, b), 1, 0] : [v(t, b, a), -1, 1];
  };
  const fmtTerms = terms => {
    let s = '';
    for (const [name, coef] of terms) {
      if (coef === 0) continue;
      s += `${coef < 0 ? ' - ' : ' + '}${Math.abs(coef) === 1 ? '' : Math.abs(coef) + ' '}${name}`;
    }
    return s.length ? s.replace(/^ \+ /, '') : '0 dummy0';
  };

  const binaries = [];
  const constraints = [];
  const lazy = [];
  const start = [];

  for (let t = F0; t <= F1; t++) {
    const chars = order(t);
    const ids = chars.map(idx).sort((p, q) => p - q);
    const pos = new Map(chars.map((c, i) => [idx(c), i]));
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const name = v(t, ids[i], ids[j]);
      binaries.push(name);
      start.push(`${name} ${pos.get(ids[i]) < pos.get(ids[j]) ? 1 : 0}`);
    }
    // transitivity: 0 <= x_ab + x_bc - x_ac <= 1 for a < b < c
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) for (let k = j + 1; k < ids.length; k++) {
      const e = `${v(t, ids[i], ids[j])} + ${v(t, ids[j], ids[k])} - ${v(t, ids[i], ids[k])}`;
      lazy.push(`${e} <= 1`, `${e} >= 0`);
    }
    // contiguous groups: every outside character is on the same side of all members
    const groups = conv.slLayerGroups[t];
    for (const g of groups) {
      if (g.length < 2) continue;
      const inG = new Set(g);
      for (const c of chars) {
        if (inG.has(c)) continue;
        const [n0, k0, c0] = above(t, g[0], c);
        for (let m = 1; m < g.length; m++) {
          const [n1, k1, c1] = above(t, g[m], c);
          // k0*n0 + c0 = k1*n1 + c1
          constraints.push(`${fmtTerms([[n0, k0], [n1, -k1]])} = ${c1 - c0}`);
        }
      }
    }
  }

  // crossing terms on every transition that touches a free layer
  const terms = []; // { priority, lin: [name, coef][], constant }
  let nY = 0;
  const firstT = Math.max(0, F0 - 1), lastT = Math.min(conv.numSlLayers - 2, F1);
  for (let t = firstT; t <= lastT; t++) {
    const next = new Set(order(t + 1));
    const common = order(t).filter(c => next.has(c));
    const posNow = new Map(order(t).map((c, i) => [c, i]));
    const posNext = new Map(order(t + 1).map((c, i) => [c, i]));
    const inSpan = t >= span[0] && t + 1 <= span[1];
    for (let i = 0; i < common.length; i++) for (let j = i + 1; j < common.length; j++) {
      const [ca, cb] = [common[i], common[j]];
      const priority = inSpan && (selected.has(ca) || selected.has(cb));
      if (isFree(t) && isFree(t + 1)) {
        const y = `y${nY++}`;
        const [n0, k0, c0] = above(t, ca, cb);
        const [n1, k1, c1] = above(t + 1, ca, cb);
        // y >= |above_t - above_t+1|
        constraints.push(`${fmtTerms([[y, 1], [n0, -k0], [n1, k1]])} >= ${c0 - c1}`);
        constraints.push(`${fmtTerms([[y, 1], [n0, k0], [n1, -k1]])} >= ${c1 - c0}`);
        terms.push({ priority, lin: [[y, 1]], constant: 0 });
      } else {
        // one side fixed: the crossing is the free literal or its complement
        const fixedT = isFree(t) ? t + 1 : t;
        const freeT = isFree(t) ? t : t + 1;
        const fixedPos = fixedT === t ? posNow : posNext;
        const fixedAbove = fixedPos.get(ca) < fixedPos.get(cb) ? 1 : 0;
        const [n, k, c] = above(freeT, ca, cb);
        // crossing = |fixedAbove - (k*n + c)|
        terms.push(fixedAbove
          ? { priority, lin: [[n, -k]], constant: 1 - c }
          : { priority, lin: [[n, k]], constant: c });
      }
    }
  }
  const nPriority = terms.filter(x => x.priority).length;
  const W = weight === 'strict' ? terms.length - nPriority + 1 : weight;

  const obj = new Map();
  for (const term of terms) {
    const w = term.priority ? W : 1;
    for (const [name, coef] of term.lin) obj.set(name, (obj.get(name) ?? 0) + w * coef);
  }
  const yNames = Array.from({ length: nY }, (_, i) => `y${i}`);

  const lp = [
    '\\ NarratiViz-ILP selection window',
    'Minimize',
    ` obj: ${fmtTerms([...obj])}`,
    'Subject To',
    ...constraints.map((c, i) => ` g${i}: ${c}`),
    ...(lazy.length ? ['Lazy Constraints', ...lazy.map((c, i) => ` t${i}: ${c}`)] : []),
    'Bounds',
    ...yNames.map(y => ` 0 <= ${y} <= 1`),
    ' dummy0 = 0',
    'Binaries',
    ...chunk(binaries, 8).map(names => ` ${names.join(' ')}`),
    'End',
    '',
  ].join('\n');

  return {
    conv, lp, start: start.join('\n') + '\n',
    window: { span, free: [F0, F1], masterSpan, margin, weight, W },
    selected,
    size: { layers: F1 - F0 + 1, binaries: binaries.length, constraints: constraints.length, lazy: lazy.length },
  };
}

const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Decode gurobi_cl's result file into per-.sl-layer groups (unchanged outside the window). */
function decodeWindowSol(text, model) {
  const { conv, window: { free: [F0, F1] } } = model;
  const val = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('x_')) continue;
    const [name, value] = line.trim().split(/\s+/);
    val.set(name, Number(value));
  }
  const result = conv.slLayerGroups.map(g => g.map(x => [...x]));
  for (let t = F0; t <= F1; t++) {
    const groups = conv.slLayerGroups[t];
    const chars = groups.flat();
    const ids = chars.map(c => conv.slIndex.get(c)).sort((p, q) => p - q);
    const before = new Map(ids.map(i => [i, 0]));
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const x = val.get(`x_${t}_${ids[i]}_${ids[j]}`);
      if (x === undefined) throw new Error(`solution is missing x_${t}_${ids[i]}_${ids[j]}`);
      if (x > 0.5) before.set(ids[j], before.get(ids[j]) + 1); else before.set(ids[i], before.get(ids[i]) + 1);
    }
    const ordered = [...ids].sort((p, q) => before.get(p) - before.get(q)).map(i => conv.slCode[i]);
    const groupOf = new Map();
    groups.forEach((g, gi) => g.forEach(c => groupOf.set(c, gi)));
    const out = [];
    for (const c of ordered) {
      const last = out[out.length - 1];
      if (last && groupOf.get(last[0]) === groupOf.get(c)) last.push(c); else out.push([c]);
    }
    if (out.length !== groups.length) throw new Error(`solution splits a group in solver layer ${t}`);
    result[t] = out;
  }
  return result;
}

/** Crossing statistics of a master's layers for a window model (master-level layer indices). */
function windowStats(layers, model) {
  const [s0, s1] = model.window.masterSpan;
  const [m0, m1] = [model.conv.layerToSl.indexOf(model.window.free[0]), model.conv.layerToSl.lastIndexOf(model.window.free[1])];
  const sel = model.selected;
  return {
    total: countCrossings(layers),
    selected: countCrossingsIn(layers, s0, s1, (a, b) => sel.has(a) || sel.has(b)),
    // every transition with at least one layer inside the window; all others are constant
    local: countCrossingsIn(layers, m0 - 1, m1 + 1, () => true),
  };
}

/** Write a decoded window solution into the master file, touching only the layers inside the window. */
function applyWindow(master, model, groups) {
  const [F0, F1] = model.window.free;
  return applyLayerGroups(master, model.conv, groups, s => s >= F0 && s <= F1);
}

module.exports = { buildWindowModel, decodeWindowSol, windowStats, applyWindow, countCrossingsIn };
