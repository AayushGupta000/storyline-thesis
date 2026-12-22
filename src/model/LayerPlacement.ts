/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Moving layers horizontally in a finished layout.
 */

import { DrawingFrag, meetingWidth } from "./Justify";
import { matchByKind } from "./Utils";

/** How far the user moved each layer from its place in the layout (in line distances); layers not listed were not moved. */
export type LayerShifts = ReadonlyMap<number, number>;

export const noShifts: LayerShifts = new Map();

/** `x`: center of the layer; `shift`: its actual distance from its place in the layout. */
export type PlacedLayer = { layer: number, x: number, shift: number };

const eps = 1e-6;
/** Space between two layers without any curves (same as in the layouts). */
const minGap = 0.3;

const isCurved = (f: DrawingFrag & { kind: 'char-line' }) => Math.abs(f.sLine.dy) > eps;

/**
 * Apply the shifts, from left to right. The curves between two layers keep their shape, so a layer cannot get
 * closer to its predecessor than their width: it is pushed to the right instead. Additional space is filled
 * with straight lines in front of the layer (like in the layouts with uniform layer width).
 */
export const placeLayers = (frags: DrawingFrag[], shifts: LayerShifts): { fragments: DrawingFrag[], layers: PlacedLayer[] } => {
  const base = new Map<number, { left: number, curves: number }>();
  frags.forEach(f => {
    const l = base.get(f.layer) ?? { left: f.pos.x + f.dx - meetingWidth, curves: minGap };
    if (f.kind === 'char-line' && isCurved(f)) { l.curves = Math.max(l.curves, f.sLine.dx); }
    base.set(f.layer, l);
  });

  const layers: PlacedLayer[] = [];
  const shiftOf = new Map<number, number>();
  let prev: { left: number, shift: number } | null = null;
  for (const [layer, { left, curves }] of [...base.entries()].sort(([a], [b]) => a - b)) {
    // the smallest possible shift; the first layer does not move to the left of the drawing
    const lowest: number = prev === null ? 0
      : prev.shift - Math.max(0, left - (prev.left + meetingWidth) - curves);
    const shift = Math.max(lowest, shifts.get(layer) ?? 0);
    layers.push({ layer, x: left + shift + meetingWidth / 2, shift });
    shiftOf.set(layer, shift);
    prev = { left, shift };
  }
  if (layers.every(l => Math.abs(l.shift) < eps)) { return { fragments: frags, layers }; }

  const fragments = frags.map(f => {
    const shift = shiftOf.get(f.layer)!;
    const moved = { ...f, pos: { ...f.pos, x: f.pos.x + shift } };
    return matchByKind<DrawingFrag, DrawingFrag['kind'], DrawingFrag>(moved, {
      "char-init": ci => ci,
      meeting: m => m,
      "char-line": cl => { // starts at the previous layer
        const before = shiftOf.get(cl.layer - 1) ?? 0;
        const dx = cl.dx + shift - before;
        return {
          ...cl, dx, pos: { ...cl.pos, x: cl.pos.x - shift + before },
          sLine: isCurved(cl) ? cl.sLine : { ...cl.sLine, dx: dx - meetingWidth },
        };
      },
    });
  });
  return { fragments, layers };
};
