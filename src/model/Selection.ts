/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Selection of characters and interactions (meetings) in the drawn storyline.
 * Interactions are identified by their layer index and the id of their topmost character,
 * which is unique per layer (see the 'meeting' DrawingFrag).
 */

export type Selection = { characters: ReadonlySet<string>, interactions: ReadonlySet<string> };

export const emptySelection: Selection = { characters: new Set(), interactions: new Set() };

export const interactionKey = (layer: number, topChar: string) => `${layer}:${topChar}`;

export const parseInteractionKey = (key: string) => {
  const i = key.indexOf(":");
  return { layer: parseInt(key.substring(0, i)), topChar: key.substring(i + 1) };
};

export const isEmptySelection = (s: Selection) => s.characters.size === 0 && s.interactions.size === 0;

export type SelectionTool = 'off' | 'box' | 'lasso';
export type SelectionTarget = 'characters' | 'interactions' | 'both';
export type SelectionCombine = 'replace' | 'add' | 'subtract';

export const combineSelection = (base: Selection, hits: Selection, mode: SelectionCombine): Selection => {
  if (mode === 'replace') { return hits; }
  const op = (b: ReadonlySet<string>, h: ReadonlySet<string>) =>
    mode === 'add' ? new Set([...b, ...h]) : new Set([...b].filter(x => !h.has(x)));
  return { characters: op(base.characters, hits.characters), interactions: op(base.interactions, hits.interactions) };
};

// --- geometry ------------------------------------------------------------------

export type Pt = readonly [number, number];
export type Region = { kind: 'box', a: Pt, b: Pt } | { kind: 'lasso', pts: Pt[] };
export type BBox = { x0: number, y0: number, x1: number, y1: number };

export const bboxOf = (pts: readonly Pt[]): BBox => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
};

export const regionBBox = (r: Region): BBox => r.kind === 'box' ? bboxOf([r.a, r.b]) : bboxOf(r.pts);

const bboxOverlap = (a: BBox, b: BBox) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

/** Ray-casting point-in-polygon test (polygon implicitly closed). */
const inPolygon = (x: number, y: number, poly: readonly Pt[]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) { inside = !inside; }
  }
  return inside;
};

export const inRegion = (x: number, y: number, r: Region, bb: BBox) => {
  if (x < bb.x0 || x > bb.x1 || y < bb.y0 || y > bb.y1) { return false; }
  return r.kind === 'box' || inPolygon(x, y, r.pts);
};

/** Sampled geometry of one drawn element: points along its outline and its bounding box. */
export type Sampled = { id: string, xs: Float64Array, ys: Float64Array, bbox: BBox };

/** A character (an open curve) is hit if any point of it lies inside the region. */
export const curveHit = (s: Sampled, r: Region, bb: BBox) => {
  if (!bboxOverlap(s.bbox, bb)) { return false; }
  for (let i = 0; i < s.xs.length; i++) { if (inRegion(s.xs[i]!, s.ys[i]!, r, bb)) { return true; } }
  return false;
};

/** An interaction (a filled shape) is hit if the region and the shape overlap. */
export const shapeHit = (s: Sampled, r: Region, bb: BBox) => {
  if (!bboxOverlap(s.bbox, bb)) { return false; }
  if (r.kind === 'box') { return true; } // the shapes are rectangles with rounded ends
  if (curveHit(s, r, bb)) { return true; }
  // lasso drawn entirely inside the shape
  return r.pts.some(([x, y]) => x >= s.bbox.x0 && x <= s.bbox.x1 && y >= s.bbox.y0 && y <= s.bbox.y1);
};
