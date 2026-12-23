/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Selection of characters and interactions (meetings) in the drawn storyline.
 * Interactions are identified by their layer index and the id of their topmost character,
 * which is unique per layer (see the 'meeting' DrawingFrag).
 */

/** Inclusive range of layer indices, ordered: [first, last]. */
export type LayerSpan = readonly [number, number];

/**
 * `span` is the range of layers covered horizontally by the regions that built the selection
 * (the part of the drawing a selection-priority optimization works on).
 */
export type Selection = {
  characters: ReadonlySet<string>,
  interactions: ReadonlySet<string>,
  span: LayerSpan | null,
};

export const emptySelection: Selection = { characters: new Set(), interactions: new Set(), span: null };

export const interactionKey = (layer: number, topChar: string) => `${layer}:${topChar}`;

export const parseInteractionKey = (key: string) => {
  const i = key.indexOf(":");
  return { layer: parseInt(key.substring(0, i)), topChar: key.substring(i + 1) };
};

export const isEmptySelection = (s: Selection) => s.characters.size === 0 && s.interactions.size === 0;

/** What dragging the selection up or down changes. */
export type DragMode = 'order' | 'position';

export type SelectionTool = 'off' | 'box' | 'lasso';
export type SelectionTarget = 'characters' | 'interactions' | 'both';
export type SelectionCombine = 'replace' | 'add' | 'subtract';

const hullSpan = (a: LayerSpan | null, b: LayerSpan | null): LayerSpan | null =>
  a === null ? b : b === null ? a : [Math.min(a[0], b[0]), Math.max(a[1], b[1])];

export const combineSelection = (base: Selection, hits: Selection, mode: SelectionCombine): Selection => {
  if (mode === 'replace') { return hits; }
  const op = (b: ReadonlySet<string>, h: ReadonlySet<string>) =>
    mode === 'add' ? new Set([...b, ...h]) : new Set([...b].filter(x => !h.has(x)));
  const result = { characters: op(base.characters, hits.characters), interactions: op(base.interactions, hits.interactions) };
  // adding widens the span; removing keeps it (unless nothing is left)
  const span = mode === 'add' ? hullSpan(base.span, hits.span) : base.span;
  return { ...result, span: result.characters.size + result.interactions.size === 0 ? null : span };
};

/** Horizontal extent of each layer in the drawing (SVG user units), indexed by layer. */
export type LayerExtent = { layer: number, x0: number, x1: number };

/**
 * The layers "under" a horizontal range: from the last layer starting at or before x0 to the first
 * layer ending at or after x1, so a region drawn between two layers covers the transition between them.
 */
export const layersUnder = (extents: readonly LayerExtent[], x0: number, x1: number): LayerSpan | null => {
  if (extents.length === 0) { return null; }
  let lo = extents[0]!.layer, hi = extents[extents.length - 1]!.layer;
  for (const e of extents) { if (e.x0 <= x0) { lo = e.layer; } }
  for (let i = extents.length - 1; i >= 0; i--) { if (extents[i]!.x1 >= x1) { hi = extents[i]!.layer; } }
  return lo <= hi ? [lo, hi] : [hi, lo];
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
