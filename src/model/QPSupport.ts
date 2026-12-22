/* SPDX-FileCopyrightText: 2024 Tim Hegemann <hegemann@informatik.uni-wuerzburg.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import _ from "lodash"
import { matchByKind, unreachable } from "./Utils"

interface QPMethods<F extends QPMethods<F>> {
  readonly plus: <T extends QPTerm>(other: T) => T extends F ? F : QPQuadratic
  readonly minus: <T extends QPTerm>(other: T) => T extends F ? F : QPQuadratic
  readonly negate: () => F
  readonly scale: (other: number) => F
  readonly lessThanOrEqual: (other: QPTerm) => QPConstraint,
  readonly greaterThanOrEqual: (other: QPTerm) => QPConstraint,
  readonly equalTo: (other: QPTerm) => QPConstraint,
}

interface QPMethodsMulti {
  readonly squared: () => QPQuadratic
  readonly times: (other: QPLinear) => QPQuadratic
}

type QPLinear = { kind: 'linear', varIds: string[], a: number[], c: number } & QPMethods<QPLinear> & QPMethodsMulti;
type QPQuadratic = { kind: 'quadratic', varIds: string[], m: number[][], lin: QPLinear } & QPMethods<QPQuadratic>;

export type QPTerm = QPLinear | QPQuadratic;

export type QPConstraint = {
  kind: '<=' | '='
  left: QPTerm
  right: number
}

export const qpNum = (value: number): QPLinear => linear([], [], value);

export const qpVar = (id: string): QPLinear => linear([id], [1], 0);

const linear = (varIds: string[], a: number[], c: number): QPLinear => ({
  ...{ varIds, a, c },
  kind: 'linear',
  plus: other => other.kind === 'linear' ? plusL(linear(varIds, a, c), other) : plus(linear(varIds, a, c), other) as any,
  minus: other => other.kind === 'linear' ? plusL(linear(varIds, a, c), other.negate()) : plus(linear(varIds, a, c), other) as any,
  negate: () => linear(varIds, a.map(x => -x), -c),
  scale: other => linear(varIds, a.map(x => other * x), other * c),
  times: other => timesLin(linear(varIds, a, c), other),
  squared: () => timesLin(linear(varIds, a, c), linear(varIds, a, c)),
  lessThanOrEqual: other => constraint('<=', linear(varIds, a, c), other),
  greaterThanOrEqual: other => constraint('<=', other, linear(varIds, a, c)),
  equalTo: other => constraint('=', linear(varIds, a, c), other),
});

const quadratic = (varIds: string[], m: number[][], lin: QPLinear): QPQuadratic => ({
  ...{ varIds, m, lin },
  kind: 'quadratic',
  plus: other => plus(quadratic(varIds, m, lin), other),
  minus: other => plus(quadratic(varIds, m, lin), other.negate()),
  negate: () => quadratic(varIds, m.map(l => l.map(x => -x)), lin.negate()),
  scale: other => quadratic(varIds, m.map(l => l.map(x => other * x)), lin.scale(other)),
  lessThanOrEqual: other => constraint('<=', quadratic(varIds, m, lin), other),
  greaterThanOrEqual: other => constraint('<=', other, quadratic(varIds, m, lin)),
  equalTo: other => constraint('=', quadratic(varIds, m, lin), other),
})

const constraint = (kind: QPConstraint['kind'], left: QPTerm, right: QPTerm): QPConstraint =>
  ({ kind, left: left.minus(right), right: 0 });

const plus = (a: QPTerm, b: QPTerm): QPQuadratic => matchByKind(a, {
  linear: a => matchByKind(b, {
    linear: b => quadratic([], [], plusL(a, b)),
    quadratic: b => quadratic(b.varIds, b.m, plusL(b.lin, a)),
  }),
  quadratic: a => matchByKind(b, {
    linear: b => quadratic(a.varIds, a.m, plusL(a.lin, b)),
    quadratic: b => plusQ(a, b),
  }),
});

const plusL = (a: QPLinear, b: QPLinear): QPLinear => {
  const ids: string[] = [];
  const params: number[] = [];
  a.varIds.forEach((id, i) => {
    const inB = b.varIds.indexOf(id);
    ids.push(id);
    if (inB === -1) { params.push(a.a[i]!); }
    else { params.push(a.a[i]! + b.a[inB]!); }
  });
  b.varIds.forEach((id, i) => {
    const inA = a.varIds.indexOf(id);
    if (inA === -1) {
      ids.push(id);
      params.push(b.a[i]!);
    }
  });
  return linear(ids, params, a.c + b.c);
}

type QPQItem = ({ from: 'a', inA: number }
  | { from: 'b', inB: number }
  | { from: 'ab', inA: number, inB: number }
) & { id: string };

const qpqItems = (aIds: string[], bIds: string[]) => {
  const ids: QPQItem[] = [];
  aIds.forEach((id, inA) => {
    const inB = bIds.indexOf(id);
    if (inB === -1) { ids.push({ id, from: 'a', inA }); }
    else { ids.push({ id, from: 'ab', inA, inB }); }
  });
  bIds.forEach((id, inB) => {
    const inA = aIds.indexOf(id);
    if (inA === -1) { ids.push({ id, from: 'b', inB }); }
  });
  return ids;
}

const getM = (m: number[][], i: number, j: number) => j < i ? m[i]![j]! : m[j]![i]!;

const plusQ = (a: QPQuadratic, b: QPQuadratic): QPQuadratic => {
  const items = qpqItems(a.varIds, b.varIds);
  const m = items.map((i, idx) => _.take(items, idx + 1).map(j => {
    if (i.from === 'a' && j.from === 'b' || i.from === 'b' && j.from === 'a') { return 0; }
    if (i.from === 'ab' && j.from === 'ab') { return getM(a.m, i.inA, j.inA) + getM(b.m, i.inB, j.inB); }
    if (i.from === 'a' && j.from === 'a' || i.from === 'a' && j.from === 'ab' || i.from === 'ab' && j.from === 'a') {
      return getM(a.m, i.inA, j.inA);
    }
    if (i.from === 'b' && j.from === 'b' || i.from === 'b' && j.from === 'ab' || i.from === 'ab' && j.from === 'b') {
      return getM(b.m, i.inB, j.inB);
    }
    return unreachable();
  }));
  return quadratic(items.map(i => i.id), m, plusL(a.lin, b.lin));
}

const timesLin = (a: QPLinear, b: QPLinear): QPQuadratic => {
  const items = qpqItems(a.varIds, b.varIds);
  const m = items.map((i, num) => _.take(items, num + 1).map(j => {
    if (i.from === 'a' && j.from === 'a' || i.from === 'b' && j.from === 'b') { return 0; }
    if (i.from === 'ab' && j.from === 'ab') {
      if (i.id === j.id) { return a.a[i.inA]! * b.a[i.inB]!; }
      else return a.a[i.inA]! * b.a[j.inB]! + a.a[j.inA]! * b.a[i.inB]!;
    }
    if (i.from === 'a' && (j.from === 'b' || j.from === 'ab') || i.from === 'ab' && j.from === 'b') {
      return a.a[i.inA]! * b.a[j.inB]!;
    }
    if (i.from === 'b' && (j.from === 'a' || j.from === 'ab') || i.from === 'ab' && j.from === 'a') {
      return a.a[j.inA]! * b.a[i.inB]!;
    }
    return unreachable();
  }));
  const lin = plusL(a.scale(b.c), b.scale(a.c))
  return quadratic(items.map(i => i.id), m, lin.minus(linear([], [], a.c * b.c)))
}

const isZero = (t: QPTerm): boolean => matchByKind(t, {
  linear: l => l.c === 0 && l.a.every(x => x === 0),
  quadratic: q => isZero(q.lin) && q.m.every(r => r.every(x => x === 0)),
})

// REMEMBER: j <= i

export const stringify = (t: QPTerm | QPConstraint | string): string => typeof t === 'string' ? t : matchByKind(t, {
  linear: l => fmtL(l),
  quadratic: q => fmtQ(q),
  "<=": c => fmtC(c),
  "=": c => fmtC(c),
});

const fmtL = (l: QPLinear) => _.zip(l.varIds, l.a).reduce((s, [id, m]) => {
  if (m === 0 || m === undefined) { return s; }
  if (s === "" && m === 1) { return `${id}`; }
  if (s === "" && m === -1) { return `- ${id}`; }
  if (s === "") { return `${m} ${id}`; }
  if (m === 1) { return `${s} + ${id}`; }
  if (m === -1) { return `${s} - ${id}`; }
  if (m < 0) { return `${s} - ${-m} ${id}`; }
  else { return `${s} + ${m} ${id}`; }
}, l.c !== 0 || l.a.every(x => x === 0) ? `${l.c}` : "");

const fmtQ = (q: QPQuadratic) => {
  const quadraticPart = q.varIds
    .flatMap((a, i) => _.take(q.varIds, i + 1).map((b, j) => [a, b, q.m[i]![j]!] as const))
    .reduce((s, [a, b, m]) => {
      if (m === 0 || m === undefined) { return s; }
      const vars = a === b ? `${a} ^ 2` : `${a} * ${b}`;
      if (s === "" && m === 1) { return vars; }
      if (s === "" && m === -1) { return `- ${vars}`; }
      if (s === "") { return `${m} ${vars}`; }
      if (m === 1) { return `${s} + ${vars}` }
      if (m === -1) { return `${s} - ${vars}`; }
      if (m < 0) { return `${s} - ${-m} ${vars}`; }
      else { return `${s} + ${m} ${vars}` }
    }, "");
  if (isZero(q.lin)) { return `[ ${quadraticPart} ] / 2`; }
  else { return `${fmtL(q.lin.scale(0.5))} + [ ${quadraticPart} ] / 2`; }
}

const splitConst = (t: QPTerm): [QPTerm, number] => matchByKind(t, {
  linear: l => [linear(l.varIds, l.a, 0), l.c],
  quadratic: q => [quadratic(q.varIds, q.m, linear(q.lin.varIds, q.lin.a, 0)), q.lin.c],
});

const fmtC = (c: QPConstraint) => {
  const [term, num] = splitConst(c.left);
  return `${stringify(term)} ${c.kind} ${c.right - num}`;
}

export type Bound = { lb: number, id: string, ub: number };

export const fmtQP = (
  cs: QPConstraint[],
  obj: QPTerm | string,
  mode: 'max' | 'min',
  bounds: Bound[] = [],
  general: string[] = [],
  binary: string[] = [],
) => {
  const base = `${mode === 'max' ? "Maximize" : "Minimize"}
obj: ${stringify(obj)}
Subject To
${cs.map(stringify).join("\n")}`
  const _bounds = bounds.map(({ lb, id, ub }) => `${lb} <= ${id} <= ${ub}`).join("\n");
  return base
    + (_.isEmpty(bounds) ? "" : `\nBounds\n${_bounds}`)
    + (_.isEmpty(general) ? "" : `\nGeneral\n${general.join(" ")}`)
    + (_.isEmpty(binary) ? "" : `\nBinary\n${binary.join(" ")}`)
    + "\nEnd";
}

