/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Changing the vertical position of groups by hand without changing their order: what is dragged moves up or
 * down on its layers and pushes its neighbours along, everything else stays where the alignment put it.
 */

import { Grab, MovedOn } from "./Reorder";
import { Storyline, WithAlignedGroups } from "./Storyline";

type Groups = readonly WithAlignedGroups[];

/**
 * How far the user moved the groups of a layer from their automatic positions (in line distances, positive: down),
 * by layer and order (see `layerKey`). So they are used again wherever the layer is ordered like this, and a
 * layer with a new order is placed automatically.
 */
export type Positions = Readonly<Record<string, readonly number[]>>;

export const noPositions: Positions = {};

/** The automatic positions of a layer's groups, and the smallest distance from each to the next one (top to top). */
export type AutoLayer = { y: number[], distance: number[] };

export type Placement = {
  /** how far the grabbed group moves (in line distances, positive: down) */
  dy: number,
  /** what `dy` was adjusted to, if anything */
  snapped: 'straight' | 'automatic' | null,
  /** the changed layers */
  changed: ReadonlySet<number>,
  /** the storyline with the new positions */
  story: Storyline<WithAlignedGroups>,
  /** to be added with `addPositions` */
  positions: Positions,
};

const eps = 1e-6;

const layerKey = (layer: number, groups: Groups) => `${layer} ${groups.map(g => g.charactersOrdered.join(",")).join(";")}`;

const autoLayer = (groups: Groups, gapRatio: number): AutoLayer => ({
  y: groups.map(g => g.atY),
  // some alignments use smaller gaps than the gap ratio
  distance: groups.slice(1).map((next, i) => {
    const size = groups[i]!.charactersOrdered.length;
    return Math.min(size - 1 + gapRatio, next.atY - groups[i]!.atY);
  }),
});

/** Move an automatically aligned storyline to the positions set by hand. */
export const applyPositions = <S extends Storyline<WithAlignedGroups>>(story: S, positions: Positions, gapRatio: number): { story: S, auto: AutoLayer[] } => {
  const auto = story.layers.map(l => autoLayer(l.groups, gapRatio));
  const layers = story.layers.map((layer, t) => {
    const offsets = positions[layerKey(t, layer.groups)];
    if (!offsets) { return layer; }
    let lowest = -Infinity; // the gaps may have become larger since then
    const groups = layer.groups.map((g, i) => {
      const atY = Math.max(lowest, g.atY + offsets[i]!);
      lowest = atY + (auto[t]!.distance[i] ?? 0);
      return { ...g, atY };
    });
    return { ...layer, groups };
  });
  return { story: { ...story, layers }, auto };
};

/** Move some groups of a layer by dy; the others make way as far as necessary. */
const moveGroups = (ys: readonly number[], distance: readonly number[], isMoved: readonly boolean[], dy: number): number[] => {
  const result = ys.map((y, i) => isMoved[i] ? y + dy : y);
  if (dy > 0) {
    for (let i = 1; i < result.length; i++) { result[i] = Math.max(result[i]!, result[i - 1]! + distance[i - 1]!); }
  } else {
    for (let i = result.length - 2; i >= 0; i--) { result[i] = Math.min(result[i]!, result[i + 1]! - distance[i]!); }
  }
  return result;
};

/**
 * Move the selection by about `dy` on all its layers; groups always move as a whole. `dy` is adjusted by up to
 * `snapDistance` if that makes a grabbed line straight where the moved part ends, or returns the grabbed group
 * to its automatic position. Returns null if nothing moves.
 */
export const planPlacement = (
  story: Storyline<WithAlignedGroups>, auto: readonly AutoLayer[], moved: MovedOn, grab: Grab, dy: number, snapDistance: number,
): Placement | null => {
  const isMoved = new Map([...moved].map(([t, chars]) =>
    [t, story.layers[t]!.groups.map(g => g.charactersOrdered.some(c => chars.has(c)))] as const));
  const find = (layer: number, char: string) => {
    const groups = story.layers[layer]?.groups ?? [];
    const i = groups.findIndex(g => g.charactersOrdered.includes(char));
    return i === -1 ? null : { index: i, y: groups[i]!.atY + groups[i]!.charactersOrdered.indexOf(char), moves: isMoved.get(layer)?.[i] ?? false };
  };

  const own = find(grab.layer, grab.char);
  if (!own) { return null; }
  const group = story.layers[grab.layer]!.groups[own.index]!;
  const candidates: { dy: number, snapped: Placement['snapped'] }[] = [
    { dy: 0, snapped: null },
    { dy: auto[grab.layer]!.y[own.index]! - group.atY, snapped: 'automatic' },
  ];
  for (const char of group.charactersOrdered.filter(c => moved.get(grab.layer)!.has(c))) {
    for (const t of moved.keys()) {
      const here = find(t, char);
      if (!here?.moves) { continue; }
      for (const next of [find(t - 1, char), find(t + 1, char)]) {
        if (next && !next.moves) { candidates.push({ dy: next.y - here.y, snapped: 'straight' }); }
      }
    }
  }
  const closest = candidates.reduce((a, b) => Math.abs(b.dy - dy) < Math.abs(a.dy - dy) - eps ? b : a);
  const { dy: by, snapped } = Math.abs(closest.dy - dy) <= snapDistance ? closest : { dy: Math.round(dy * 10) / 10, snapped: null };
  if (Math.abs(by) < eps) { return null; }

  const positions: Record<string, readonly number[]> = {};
  const layers = [...story.layers];
  isMoved.forEach((flags, t) => {
    const layer = layers[t]!;
    const ys = moveGroups(layer.groups.map(g => g.atY), auto[t]!.distance, flags, by);
    layers[t] = { ...layer, groups: layer.groups.map((g, i) => ({ ...g, atY: ys[i]! })) };
    positions[layerKey(t, layer.groups)] = ys.map((y, i) => y - auto[t]!.y[i]!);
  });
  return { dy: by, snapped, changed: new Set(isMoved.keys()), story: { ...story, layers }, positions };
};

/** Layers that are back at their automatic positions are not listed any more. */
export const addPositions = (positions: Positions, added: Positions): Positions =>
  Object.fromEntries(Object.entries({ ...positions, ...added }).filter(([, offsets]) => offsets.some(o => Math.abs(o) > eps)));
