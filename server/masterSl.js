// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Conversion between NarratiViz .master files and the .sl format read by the
// Gurobi crossing-minimization solver (storyline_sl).
//
// Follows the same rules as master2sl.js / sl2master.js from the ILP repository:
//  - layers with fewer than two characters are not passed to the solver,
//  - a layer equal (as a set of groups) to the previously emitted layer is not
//    passed to the solver and later reuses that layer's ordering,
//  - characters get .sl indices 1..n in order of first appearance.
// Unlike those scripts, everything that is not a layer's group list (comments,
// group descriptions, the character preamble, layer titles, active lists) is
// preserved verbatim when writing the optimized master file.

'use strict';

class ConversionError extends Error { }

const splitLines = text => text.replace(/\r\n?/g, '\n').split('\n');
const isBlank = line => line.trim().length === 0;
const isComment = line => line.trimStart().startsWith('*');

/** Parse the parts of a master file that matter for crossing minimization. */
function parseMaster(text) {
  const lines = splitLines(text);
  const characters = []; // codes in preamble order
  const layers = [];     // { lineIndex, head, groups: string[][], tail }

  let i = 0;
  while (i < lines.length && (isBlank(lines[i]) || isComment(lines[i]))) i++;
  for (; i < lines.length && !isBlank(lines[i]); i++) {
    if (isComment(lines[i])) continue;
    characters.push(lines[i].trim().split(/\s+/)[0]);
  }
  const known = new Set(characters);
  if (characters.length === 0) throw new ConversionError('master file has no character definitions');

  for (; i < lines.length; i++) {
    const line = lines[i];
    if (isBlank(line) || isComment(line)) continue;
    const parts = line.split(':');
    if (parts.length !== 3) throw new ConversionError(`line ${i + 1}: expected "title : groups : active"`);
    const groups = parts[1].split(';')
      .map(g => g.split(',').map(s => s.trim()).filter(s => s.length > 0))
      .filter(g => g.length > 0);
    const seen = new Set();
    for (const code of groups.flat()) {
      if (!known.has(code)) throw new ConversionError(`line ${i + 1}: unknown character "${code}"`);
      if (seen.has(code)) throw new ConversionError(`line ${i + 1}: character "${code}" appears twice`);
      seen.add(code);
    }
    layers.push({ lineIndex: i, head: parts[0], groups, tail: parts[2] });
  }
  if (layers.length === 0) throw new ConversionError('master file has no layers');
  return { lines, characters, layers };
}

const groupKey = g => [...g].sort().join(',');
const layerKey = groups => groups.map(groupKey).sort().join(';');
const orderKey = groups => groups.map(g => g.join(',')).join(';');

/**
 * Build the .sl instance. Returns the .sl text plus the bookkeeping needed to
 * map the solver's result back onto the master file.
 *
 * With `keepOrders`, a repeated layer is only left out if it is also ordered like the one before
 * it. Then the .sl layers describe the current layout exactly, which matters if it is the starting
 * point (window.js); a complete optimization does not need it, as an optimal solution exists in which
 * repeated layers are ordered equally.
 */
function masterToSl(master, { keepOrders = false } = {}) {
  const { layers } = master;

  // A character must be present in every layer between its first and last appearance.
  const first = new Map(), last = new Map();
  layers.forEach((l, t) => l.groups.flat().forEach(c => {
    if (!first.has(c)) first.set(c, t);
    last.set(c, t);
  }));
  layers.forEach((l, t) => {
    const present = new Set(l.groups.flat());
    for (const [c, f] of first) {
      if (f < t && last.get(c) > t && !present.has(c)) {
        throw new ConversionError(
          `character "${c}" is missing in layer "${l.head.trim()}" although it appears before and after it; ` +
          'the ILP solver requires characters to be present without gaps');
      }
    }
  });

  const slIndex = new Map(); // code -> 1-based index
  const slCode = [null];     // index -> code
  const layerToSl = [];      // master layer -> sl layer (0-based) or -1
  const slLines = [];
  const slLayerGroups = []; // per sl layer: the groups (character codes) as in the master file
  let numGroups = 0;
  let lastKey = null;

  for (const layer of layers) {
    const nChars = layer.groups.reduce((s, g) => s + g.length, 0);
    if (nChars < 2) { layerToSl.push(-1); continue; }
    const key = (keepOrders ? orderKey : layerKey)(layer.groups);
    if (key === lastKey) { layerToSl.push(slLines.length - 1); continue; }
    slLayerGroups.push(layer.groups);

    let line = `${layer.groups.length} `;
    for (const g of layer.groups) {
      const ids = g.map(c => {
        if (!slIndex.has(c)) { slIndex.set(c, slCode.length); slCode.push(c); }
        return slIndex.get(c);
      });
      line += ` ${g.length} ${ids.join(' ')} `;
    }
    slLines.push(line.trimEnd());
    layerToSl.push(slLines.length - 1);
    numGroups += layer.groups.length;
    lastKey = key;
  }

  const sl = `${slCode.length - 1} ${slLines.length} ${numGroups}\n` + slLines.map(l => l + '\n').join('');
  return { sl, numSlLayers: slLines.length, numChars: slCode.length - 1, slCode, slIndex, layerToSl, slLayerGroups };
}

/**
 * Decode a Gurobi .sol file (written through the SolFiles parameter) into, per .sl layer,
 * the ordered list of groups. Mirrors storylines::getResult: for every pair a<b of active
 * characters of layer t there is a variable ord_t_a_b (0-based indices); a value of 1
 * places b before a. Each layer is sorted by the number of characters placed before.
 * Returns null if the file is not a complete solution of the full instance (still being
 * written, or written by a sub-model of a start heuristic).
 */
function decodeSol(text, conv) {
  const objMatch = /# Objective value = ([-\d.eE+]+)/.exec(text);
  const ord = new Map();
  for (const line of splitLines(text)) {
    if (!line.startsWith('ord_')) continue;
    const [name, value] = line.split(/\s+/);
    const v = Number(value);
    if (value === undefined || Number.isNaN(v)) return null; // truncated line
    ord.set(name, v);
  }
  const result = [];
  let pairs = 0;
  for (let t = 0; t < conv.numSlLayers; t++) {
    const chars = conv.slLayerGroups[t].flat().map(c => conv.slIndex.get(c) - 1).sort((a, b) => a - b);
    const before = new Map(chars.map(c => [c, 0]));
    for (let i = 0; i < chars.length; i++) {
      for (let j = i + 1; j < chars.length; j++) {
        // the solver names the variable by the order of its active-character list; accept both
        let [a, b] = [chars[i], chars[j]];
        let v = ord.get(`ord_${t}_${a}_${b}`);
        if (v === undefined) { [a, b] = [b, a]; v = ord.get(`ord_${t}_${a}_${b}`); }
        if (v === undefined) return null;
        pairs++;
        if (v > 0.5) before.set(b, before.get(b) + 1); // a is placed before b
        else before.set(a, before.get(a) + 1);
      }
    }
    const order = [...chars].sort((a, b) => before.get(a) - before.get(b)).map(i => conv.slCode[i + 1]);
    // split the order back into the layer's groups; a valid solution keeps every group contiguous
    const groupOf = new Map();
    conv.slLayerGroups[t].forEach((g, gi) => g.forEach(c => groupOf.set(c, gi)));
    const groups = [];
    for (const c of order) {
      const last = groups[groups.length - 1];
      if (last && groupOf.get(last[0]) === groupOf.get(c)) last.push(c);
      else groups.push([c]);
    }
    if (groups.length !== conv.slLayerGroups[t].length) return null;
    result.push(groups);
  }
  if (pairs !== ord.size) return null; // variables of another (sub-)model
  return { groups: result, objective: objMatch ? Number(objMatch[1]) : null };
}

/** Parse a solver result .sl into, per layer, the ordered list of groups (character codes). */
function parseSlResult(text, slCode) {
  const lines = splitLines(text).filter(l => !isBlank(l));
  return lines.slice(1).map((line, t) => {
    const ints = line.trim().split(/\s+/).map(Number);
    if (ints.some(Number.isNaN)) throw new ConversionError(`solver result line ${t + 2} is malformed`);
    let k = 0;
    const n = ints[k++];
    const groups = [];
    for (let g = 0; g < n; g++) {
      const size = ints[k++];
      const group = [];
      for (let j = 0; j < size; j++) {
        const code = slCode[ints[k++]];
        if (code === undefined) throw new ConversionError(`solver result references unknown character index`);
        group.push(code);
      }
      groups.push(group);
    }
    return groups;
  });
}

/**
 * Write the solver's orderings back into the master file. Every master layer
 * keeps its head (title) and tail (active characters); only the group list is
 * replaced by the optimized ordering of the corresponding .sl layer.
 */
function applySlResult(master, conv, resultText) {
  return applyLayerGroups(master, conv, parseSlResult(resultText, conv.slCode));
}

/**
 * Same as applySlResult, for orderings that are already decoded (per .sl layer: groups of codes).
 * With `onlySl`, master layers whose .sl layer is not accepted by it are left untouched.
 */
function applyLayerGroups(master, conv, result, onlySl = null) {
  if (result.length !== conv.numSlLayers) {
    throw new ConversionError(`solver returned ${result.length} layers, expected ${conv.numSlLayers}`);
  }
  const lines = [...master.lines];
  const optimizedLayers = master.layers.map((layer, t) => {
    const s = conv.layerToSl[t];
    if (s === -1 || (onlySl && !onlySl(s))) return layer.groups;
    const groups = result[s];
    if (layerKey(groups) !== layerKey(layer.groups)) {
      throw new ConversionError(`solver result for layer "${layer.head.trim()}" does not match the input groups`);
    }
    lines[layer.lineIndex] = `${layer.head}: ${groups.map(g => g.join(',')).join(';')} : ${layer.tail.trim()}`;
    return groups;
  });
  return { master: lines.join('\n'), optimizedLayers };
}

/** Crossings between consecutive layers, counted over characters present in both. */
function countCrossings(layerGroups) {
  let total = 0;
  for (let t = 0; t + 1 < layerGroups.length; t++) {
    const a = layerGroups[t].flat();
    const posB = new Map(layerGroups[t + 1].flat().map((c, i) => [c, i]));
    const common = a.filter(c => posB.has(c)).map(c => posB.get(c));
    for (let i = 0; i < common.length; i++)
      for (let j = i + 1; j < common.length; j++)
        if (common[i] > common[j]) total++;
  }
  return total;
}

module.exports = { ConversionError, parseMaster, masterToSl, applySlResult, applyLayerGroups, decodeSol, countCrossings };
