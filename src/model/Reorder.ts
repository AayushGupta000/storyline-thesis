/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Changing the vertical order of characters by hand: dragging the selected characters past their
 * neighbours on one layer; the other layers of the selection follow with as few crossings as possible.
 * Groups always stay contiguous.
 */

import { blocks2SLine } from "../components/DrawingUtils";
import { DrawingFrag, meetingWidth } from "./Justify";
import { countCrossings } from "./Metrics";
import { isEmptySelection, parseInteractionKey, Selection } from "./Selection";
import { Storyline, WithAlignedGroups } from "./Storyline";
import { matchByKind } from "./Utils";

type Story = Storyline<WithAlignedGroups>;
type Group = Story['layers'][number]['groups'][number];

/** Per layer: its groups from top to bottom, each with its characters from top to bottom. */
export type Orders = ReadonlyMap<number, string[][]>;

/** The characters to move, for each layer that takes part. */
export type MovedOn = ReadonlyMap<number, ReadonlySet<string>>;

/** Put the moved characters directly above/below these characters. */
export type MoveTarget = { anchor: readonly string[], side: 'above' | 'below' };

/** Where the drag started: a moved character on a layer. */
export type Grab = { layer: number, char: string };

export type Reordering = {
  /** only the layers whose order changes */
  orders: Orders,
  /** the storyline with the new orders, with provisional y-coordinates */
  story: Story,
  /** change in the number of crossings of the whole storyline */
  crossings: number,
};

const eps = 1e-6;

/** Selected characters move on all layers of the selection's span, selected interactions only on their own layer. */
export const movedOn = (sel: Selection, story: Story): MovedOn => {
  const result = new Map<number, Set<string>>();
  if (sel.span === null || isEmptySelection(sel)) { return result; }
  for (let t = sel.span[0]; t <= sel.span[1]; t++) {
    const present = story.layers[t]?.groups.flatMap(g => g.charactersOrdered).filter(c => sel.characters.has(c)) ?? [];
    if (present.length > 0) { result.set(t, new Set(present)); }
  }
  for (const key of sel.interactions) {
    const { layer, topChar } = parseInteractionKey(key);
    const members = story.layers[layer]?.groups.find(g => g.charactersOrdered[0] === topChar)?.charactersOrdered ?? [];
    if (members.length > 0) { result.set(layer, new Set([...result.get(layer) ?? [], ...members])); }
  }
  return result;
};

/**
 * What the grabbed character was dragged past, `dy` line distances below its place (negative: above).
 * If its whole group moves, it passes other groups; otherwise it can only pass the other members of its group.
 * Something is passed when its center is reached. Returns null if nothing was passed.
 */
export const moveTarget = (groups: readonly Group[], moved: ReadonlySet<string>, grabbed: string, dy: number): MoveTarget | null => {
  const isMoved = (c: string) => moved.has(c);
  const own = groups.findIndex(g => g.charactersOrdered.includes(grabbed));
  if (own === -1) { return null; }
  const group = groups[own]!;
  const center = (g: Group) => g.atY + (g.charactersOrdered.length - 1) / 2;

  type Item = { index: number, y: number, chars: string[] };
  let from: { index: number, y: number };
  let others: Item[];
  if (group.charactersOrdered.every(isMoved)) {
    from = { index: own, y: center(group) };
    others = groups.map((g, index) => ({ index, y: center(g), chars: g.charactersOrdered.filter(c => !isMoved(c)) }))
      .filter(o => o.chars.length > 0);
  } else {
    const index = group.charactersOrdered.indexOf(grabbed);
    from = { index, y: group.atY + index };
    others = group.charactersOrdered.map((c, index) => ({ index, y: group.atY + index, chars: [c] }))
      .filter(o => !isMoved(o.chars[0]!));
  }

  const y = from.y + dy;
  if (dy < 0) { // the topmost one that was passed
    const passed = others.find(o => o.index < from.index && o.y >= y - eps);
    return passed ? { anchor: passed.chars, side: 'above' } : null;
  }
  const passed = others.filter(o => o.index > from.index && o.y <= y + eps).pop();
  return passed ? { anchor: passed.chars, side: 'below' } : null;
};

/** Insert `items` directly above/below position `at` of `list`. */
const insertAt = <T>(list: readonly T[], at: number, side: MoveTarget['side'], items: readonly T[]) => {
  const i = side === 'above' ? at : at + 1;
  return [...list.slice(0, i), ...items, ...list.slice(i)];
};

/**
 * Move the characters next to the anchor. Groups that move as a whole are placed next to the anchor's group;
 * moved members of other groups go next to the anchor if it is in the same group, and otherwise to the edge
 * of their group that is closer to it. Returns null if the anchor is not present.
 */
export const reorderLayer = (groups: readonly string[][], moved: ReadonlySet<string>, { anchor, side }: MoveTarget): string[][] | null => {
  const isMoved = (c: string) => moved.has(c);
  const anchors = new Set(anchor.filter(c => !isMoved(c)));
  const isAnchor = (c: string) => anchors.has(c);
  /** the anchor's outermost item on the side where the characters go */
  const locate = <T>(list: readonly T[], test: (t: T) => boolean) => {
    const hits = list.flatMap((t, i) => test(t) ? [i] : []);
    return (side === 'above' ? hits[0] : hits[hits.length - 1]) ?? -1;
  };

  const whole = groups.filter(g => g.every(isMoved));
  const rest = groups.filter(g => !g.every(isMoved));
  const at = locate(rest, g => g.some(isAnchor));
  if (at === -1) { return null; }

  const inner = rest.map((g, i) => {
    const members = g.filter(isMoved);
    if (members.length === 0) { return g; }
    const others = g.filter(c => !isMoved(c));
    const pos = locate(others, isAnchor);
    if (pos !== -1) { return insertAt(others, pos, side, members); }
    return i > at ? [...members, ...others] : [...others, ...members];
  });
  return insertAt(inner, at, side, whole);
};

const sameOrder = (a: readonly string[][], b: readonly string[][]) =>
  a.length === b.length && a.every((g, i) => g.length === b[i]!.length && g.every((c, j) => c === b[i]![j]));

/** The groups in a new order, stacked into the space they already occupy (with the same gaps, from top to bottom). */
const restack = (groups: readonly Group[], order: readonly string[][]): Group[] => {
  let y = groups[0]?.atY ?? 0;
  return order.map((chars, i) => {
    const group = groups.find(g => g.charactersOrdered.includes(chars[0]!))!;
    const [here, next] = [groups[i]!, groups[i + 1]];
    const atY = y;
    y += chars.length + (next ? next.atY - here.atY - here.charactersOrdered.length : 0);
    return { ...group, characters: chars, charactersOrdered: chars, atY };
  });
};

/** `items` as one block at every place of `others` that is not against the direction of the drag for any of them. */
const placesFor = <T>(list: readonly T[], isItem: (t: T) => boolean, side: MoveTarget['side']): T[][] => {
  const others = list.filter(t => !isItem(t));
  const items = list.filter(isItem);
  let [first, last] = [0, others.length];
  let before = 0; // number of others in front of the current one
  for (const t of list) {
    if (!isItem(t)) { before++; }
    else if (side === 'below') { first = Math.max(first, before); }
    else { last = Math.min(last, before); }
  }
  const result: T[][] = [];
  for (let i = first; i <= last; i++) { result.push([...others.slice(0, i), ...items, ...others.slice(i)]); }
  return result;
};

/**
 * The orders to choose from on a layer that follows the drag; the first one is the current order. Groups that
 * move as a whole form one block. Moved members of other groups can take any place in their group if nothing
 * else moves on this layer; otherwise they stay or go to the edge of their group (so there are at most about
 * twice as many orders as groups).
 */
export const candidateOrders = (groups: readonly string[][], moved: ReadonlySet<string>, side: MoveTarget['side']): string[][][] => {
  const isMoved = (c: string) => moved.has(c);
  const isWhole = (g: string[]) => g.every(isMoved);
  const current = groups.map(g => g);
  const split = groups.filter(g => g.some(isMoved) && !isWhole(g));
  const anyWhole = groups.some(isWhole);
  if (split.length === 0) { return [current, ...placesFor(current, isWhole, side)]; }
  if (split.length === 1 && !anyWhole) {
    return [current, ...placesFor(split[0]!, isMoved, side).map(g => groups.map(h => h === split[0] ? g : h))];
  }
  const atEdge = groups.map(g => {
    if (!split.includes(g)) { return g; }
    const [members, others] = [g.filter(isMoved), g.filter(c => !isMoved(c))];
    return side === 'above' ? [...members, ...others] : [...others, ...members];
  });
  return [current, ...[current, atEdge].flatMap(gs => anyWhole ? placesFor(gs, isWhole, side) : [gs])];
};

const popCount = (x: number) => {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};

const positions = (order: readonly string[][]) => new Map(order.flat().map((c, i) => [c, i]));

/** For each order, one bit per pair: whether its first character is above the second one. */
const pairBits = (orders: readonly ReadonlyMap<string, number>[], pairs: readonly (readonly [string, string])[]) =>
  orders.map(pos => {
    const bits = new Int32Array(Math.ceil(pairs.length / 32));
    pairs.forEach(([a, b], i) => { if (pos.get(a)! < pos.get(b)!) { bits[i >> 5]! |= 1 << (i & 31); } });
    return bits;
  });

// what counts when choosing the orders: crossings, then following the drag, then moving little
const CROSSING = 1e10, FOLLOW = 1e5;

/**
 * Choose an order for every layer from `first` on with the fewest crossings, by dynamic programming over the
 * layers (`options` of a layer that is fixed has one element). `extra` is added for each choice.
 * Only pairs with a moved character are counted: the order of all others is the same in all options.
 */
const cheapestOrders = (options: readonly string[][][][], movedChars: readonly ReadonlySet<string>[], extra: (i: number, pos: ReadonlyMap<string, number>) => number) => {
  const pos = options.map(os => os.map(positions));
  let costs = pos[0]!.map(p => extra(0, p));
  const from: number[][] = [];
  for (let i = 1; i < options.length; i++) {
    const [left, right] = [pos[i - 1]!, pos[i]!];
    const common = [...left[0]!.keys()].filter(c => right[0]!.has(c));
    const involved = common.map(c => movedChars[i - 1]!.has(c) || movedChars[i]!.has(c));
    const pairs: (readonly [string, string])[] = [];
    common.forEach((a, j) => {
      for (let k = j + 1; k < common.length; k++) { if (involved[j] || involved[k]) { pairs.push([a, common[k]!]); } }
    });
    const [bitsL, bitsR] = [pairBits(left, pairs), pairBits(right, pairs)];
    const back: number[] = [];
    costs = bitsR.map((r, k) => {
      let [best, arg] = [Infinity, 0];
      bitsL.forEach((l, j) => {
        let crossings = 0;
        for (let w = 0; w < r.length; w++) { crossings += popCount(l[w]! ^ r[w]!); }
        const cost = costs[j]! + CROSSING * crossings;
        if (cost < best) { [best, arg] = [cost, j]; }
      });
      back.push(arg);
      return best + extra(i, right[k]!);
    });
    from.push(back);
  }
  let k = costs.indexOf(Math.min(...costs));
  const chosen = [options[options.length - 1]![k]!];
  for (let i = options.length - 2; i >= 0; i--) { k = from[i]![k]!; chosen.unshift(options[i]![k]!); }
  return chosen;
};

/**
 * The new orders of all layers that take part, or null if nothing changes. On the layer where the drag started
 * the characters go where they were dragged; on the others they take the places with the fewest crossings,
 * but never against the direction of the drag. Among equally good places, they follow the drag, i.e. pass the
 * same characters.
 */
export const planReordering = (story: Story, moved: MovedOn, grab: Grab, target: MoveTarget): Reordering | null => {
  const orderOf = (t: number) => story.layers[t]!.groups.map(g => g.charactersOrdered);
  const none: ReadonlySet<string> = new Set();
  const before = orderOf(grab.layer);
  const dropped = reorderLayer(before, moved.get(grab.layer)!, target);
  if (dropped === null) { return null; }

  const [oldPos, newPos] = [positions(before), positions(dropped)];
  const isAbove = (pos: ReadonlyMap<string, number>, c: string) => pos.get(c)! < pos.get(grab.char)!;
  const passed = before.flat().filter(c => !moved.get(grab.layer)!.has(c) && isAbove(oldPos, c) !== isAbove(newPos, c));

  // the layers that take part, and the fixed ones next to and between them
  const taking = [...moved.keys()];
  const first = Math.max(0, Math.min(...taking) - 1);
  const last = Math.min(story.layers.length - 1, Math.max(...taking) + 1);
  const layers = Array.from({ length: last - first + 1 }, (_0, i) => first + i);
  const current = layers.map(orderOf);
  const movedChars = layers.map(t => moved.get(t) ?? none);
  const options = layers.map((t, i) => t === grab.layer ? [dropped]
    : moved.has(t) ? candidateOrders(current[i]!, movedChars[i]!, target.side) : [current[i]!]);

  const currentPos = current.map(positions);
  const chosen = cheapestOrders(options, movedChars, (i, pos) => {
    let [notPassed, distance] = [0, 0];
    for (const c of movedChars[i]!) {
      const p = pos.get(c)!;
      distance += Math.abs(p - currentPos[i]!.get(c)!);
      for (const x of passed) {
        const q = pos.get(x);
        if (q !== undefined && !movedChars[i]!.has(x) && (q < p) !== (target.side === 'below')) { notPassed++; }
      }
    }
    return FOLLOW * notPassed + distance;
  });

  const orders = new Map(layers.flatMap((t, i) => sameOrder(current[i]!, chosen[i]!) ? [] : [[t, chosen[i]!] as const]));
  if (orders.size === 0) { return null; }
  const next: Story = {
    ...story, layers: story.layers.map((l, t) => orders.has(t) ? { ...l, groups: restack(l.groups, orders.get(t)!) } : l),
  };
  return { orders, story: next, crossings: countCrossings(next) - countCrossings(story) };
};

/**
 * The drawing with the y-coordinates of `story`, which differ on the `changed` layers. Only for showing it while dragging: nothing
 * moves horizontally, and the changed curves are plain S-curves that may touch each other.
 */
export const previewFragments = (frags: DrawingFrag[], { changed, story }: { changed: ReadonlySet<number>, story: Story }): DrawingFrag[] => {
  const ys = new Map<number, Map<string, number>>();
  changed.forEach(t => ys.set(t, new Map(
    story.layers[t]!.groups.flatMap(g => g.charactersOrdered.map((c, i) => [c, g.atY + i] as const)))));

  return frags.map(f => matchByKind<DrawingFrag, DrawingFrag['kind'], DrawingFrag>(f, {
    "char-init": ci => ({ ...ci, pos: { ...ci.pos, y: ys.get(ci.layer)?.get(ci.char.id) ?? ci.pos.y } }),
    "char-line": cl => {
      if (!ys.has(cl.layer) && !ys.has(cl.layer - 1)) { return cl; }
      const y0 = ys.get(cl.layer - 1)?.get(cl.char.id) ?? cl.pos.y;
      const y1 = ys.get(cl.layer)?.get(cl.char.id) ?? cl.pos.y + cl.sLine.dy;
      const [dx, dy] = [cl.dx - meetingWidth, y1 - y0];
      const sLine = Math.abs(dy) > eps ? blocks2SLine(dx, dy, 0, 0) : { dx, dy: 0, r1: 0, r2: 0 };
      return { ...cl, pos: { ...cl.pos, y: y0 }, sLine };
    },
    // keeps its topmost character, which identifies it in the selection
    meeting: m => {
      const group = ys.has(m.layer) ? story.layers[m.layer]!.groups.find(g => g.charactersOrdered.includes(m.topChar)) : undefined;
      return group ? { ...m, pos: { ...m.pos, y: group.atY } } : m;
    },
  }));
};

const isBlank = (line: string) => line.trim().length === 0;
const isComment = (line: string) => line.trimStart().startsWith("*");

/**
 * Write new orders into a .master file (the same way as server/masterSl.js): only the group lists of
 * these layers are replaced, everything else is kept as it is.
 */
export const applyOrders = (master: string, orders: Orders): string => {
  const parts = master.split(/(\r\n|\r|\n)/); // lines at even, line breaks at odd positions
  let i = 0;
  const line = () => parts[i]!;
  while (i < parts.length && (isBlank(line()) || isComment(line()))) { i += 2; }
  while (i < parts.length && !isBlank(line())) { i += 2; } // characters
  let layer = 0;
  for (; i < parts.length; i += 2) {
    if (isBlank(line()) || isComment(line())) { continue; }
    const order = orders.get(layer++);
    if (!order) { continue; }
    const [head, , tail] = line().split(":");
    if (head === undefined || tail === undefined) { throw new Error(`layer ${layer} of the file could not be rewritten`); }
    parts[i] = `${head}: ${order.map(g => g.join(",")).join(";")} : ${tail.trim()}`;
  }
  return parts.join("");
};
