/* SPDX-FileCopyrightText: 2024 Tim Hegemann <hegemann@informatik.uni-wuerzburg.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { cls, matchByKind, pushMMap, unimplemented, windows2 } from "../model/Utils";
import {
  combineSelection, curveHit, DragMode, emptySelection, interactionKey, isEmptySelection, LayerExtent, LayerSpan, layersUnder, parseInteractionKey, Pt, Region,
  regionBBox, Sampled, Selection, SelectionCombine, SelectionTarget, SelectionTool, shapeHit,
} from "../model/Selection";
import { CharacterColors, CharacterPopup, defaultColor, PopupPosition, popupPosition } from "./CharacterPopup";
import "./Selection.css";
import { LayerShifts, noShifts, PlacedLayer, placeLayers } from "../model/LayerPlacement";
import { Grab, movedOn, moveTarget, Orders, planReordering, previewFragments, Reordering } from "../model/Reorder";
import { AutoLayer, Placement, planPlacement, Positions } from "../model/Position";
import { corners, DrawingFrag, JustifyConfig, justifyLayers, Pos, SLine } from "../model/Justify";
import { Storyline, WithAlignedGroups, WithLayerDescriptions } from "../model/Storyline";
import { scaleSLine, sLine2svg } from "./DrawingUtils";
import xxStory from "../static/story.json";
import xxMeta from "../static/meta.json";

const xStory = xxStory as Storyline<WithAlignedGroups, WithLayerDescriptions>;
const xMeta = xxMeta as {
  chars: {
    [index: string]: {
      "wagon-type": string,
      "start-station": string,
    }
  },
  meetings: {
    [index: string]: {
      "departure-station": string,
      "departure-time": string,
      "arrival-station": string,
      "arrival-time": string,
      "trip-number": string,
    }
  }
}

type Props = {
  fragments: DrawingFrag[],
  oneDistance: number,
  selection?: Selection,
  onSelectionChange?: (s: Selection) => void,
  tool?: SelectionTool,
  target?: SelectionTarget,
  /** the user started drawing a region or moving a layer */
  onDragStart?: () => void,
  layerShifts?: LayerShifts,
  /** layers can be moved only if this is given */
  onLayerShiftsChange?: (s: LayerShifts) => void,
  /** the storyline that `fragments` shows; needed for changing its order */
  story?: Storyline<WithAlignedGroups>,
  /** the automatic positions of its groups; needed for changing its positions */
  auto?: readonly AutoLayer[],
  dragMode?: DragMode,
  /** the order can be changed by dragging the selection only if this is given */
  onReorder?: ((orders: Orders) => void) | undefined,
  /** the positions can be changed by dragging the selection only if this is given */
  onPlace?: ((positions: Positions) => void) | undefined,
  /** why the order cannot be changed at the moment, shown to users who try */
  moveBlocked?: string | null,
  /** a new layout is being computed, `fragments` still shows the previous one */
  outdated?: boolean,
  names?: ReadonlyMap<string, string>,
  colors?: CharacterColors,
  /** clicking a character opens a popup with its name and color only if this is given */
  onColorChange?: (char: string, color: string) => void,
};

const noColors: CharacterColors = new Map();

type Drag = { region: Region, base: Selection, combine: SelectionCombine, startClient: Pt, moved: boolean };

/** A layer being moved: `grabX` is where it was grabbed (in SVG user units), `shift` its shift at that time. */
type LayerDrag = { layer: number, grabX: number, shift: number, startClientX: number, moved: boolean };

/**
 * The selection being moved up or down; `startY` is where it was grabbed (in SVG user units).
 * `blocked`: it stays where it is, for this reason.
 */
type MoveDrag = {
  grab: Grab, start: Pt, startY: number, startClientY: number, moved: boolean, blocked: string | null,
  /** the result for the place the pointer was at last; most pointer movements do not change the place */
  last?: { place: string, plan: MovePlan | null },
};

/** What dropping the selection does; `changed` are the layers where `story` differs from the drawing. */
type MovePlan = { story: Storyline<WithAlignedGroups>, changed: ReadonlySet<number>, label: string, commit: () => void };

/** What is shown for it: the resulting order (null: unchanged). Once `dropped`, until its layout is there. */
type MoveDraft = { plan: MovePlan | null, pointer: Pt, flipLabel: boolean, dropped: boolean, blocked: string | null };

/** How close to a selected line or interaction (in screen pixels) the pointer has to be to grab it. */
const GRAB_DISTANCE = 8, GRAB_DISTANCE_INTERACTION = 4;

/** Positions close to one that makes a line straight are adjusted to it (in screen pixels). */
const SNAP_DISTANCE = 6;

/** Space needed for the text next to the pointer (in screen pixels, roughly). */
const LABEL_WIDTH = 330;

/** Space around the drawing; at the top and bottom the layer handles stick out into it. */
const padX = 10, padY = 20;

const StorylineDrawing = ({
  fragments: layoutFragments, oneDistance, selection = emptySelection, onSelectionChange, tool = 'off', target = 'both',
  onDragStart, layerShifts = noShifts, onLayerShiftsChange, story, auto, dragMode = 'order', onReorder, onPlace, moveBlocked = null, outdated = false,
  names, colors = noColors, onColorChange,
}: Props) => {
  const layerDragRef = useRef<LayerDrag | null>(null);
  // while a layer is being moved: the shifts so far, and the width of the drawing before
  const [layerDraft, setLayerDraft] = useState<{ layer: number, shifts: LayerShifts, minWidth: number } | null>(null);
  const shifts = layerDraft?.shifts ?? layerShifts;
  const { fragments, layers } = useMemo(() => placeLayers(layoutFragments, shifts), [layoutFragments, shifts]);
  // console.log(JSON.stringify(story));
  // const justified = justifyLayers(story, { layerStyle, blockHandling });
  // console.log(`number of meeting frags: ${justified.filter(j => j.kind === 'meeting').length}`)
  const [xDrawn, y, wDrawn, h] = bbox(fragments.flatMap(corners), oneDistance);
  // moving layers must not move the origin, and the drawing does not shrink (and scroll) under the pointer
  const [x] = bbox(layoutFragments.flatMap(corners), oneDistance);
  const w = Math.max(xDrawn + wDrawn - x, layerDraft?.minWidth ?? 0);
  const svgRef = useRef<SVGSVGElement>(null);
  const samplesRef = useRef<{ chars: Sampled[], meetings: Sampled[] } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [dragRegion, setDragRegion] = useState<Region | null>(null);
  const active = tool !== 'off' && onSelectionChange !== undefined;
  // pressing on something selected drags it up or down, pressing anywhere else starts a new selection
  const movable = active && story !== undefined && !isEmptySelection(selection);
  const canMove = (dragMode === 'order' ? onReorder : onPlace) !== undefined;
  const [hovered, setHovered] = useState(false); // the pointer is over something that would be dragged
  const moveDragRef = useRef<MoveDrag | null>(null);
  const [moveDraft, setMoveDraft] = useState<MoveDraft | null>(null);
  const [popup, setPopup] = useState<{ char: string, position: PopupPosition } | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const extents = useMemo(() => layerExtents(fragments, oneDistance), [fragments, oneDistance]);

  // geometry changes with every new layout -> resample lazily on the next selection
  useEffect(() => { samplesRef.current = null; }, [fragments, oneDistance]);

  const moves = useMemo(() => movable ? movedOn(selection, story) : new Map<number, ReadonlySet<string>>(), [movable, selection, story]);
  const band = useMemo(() => selection.span && !isEmptySelection(selection) ? spanBand(extents, selection.span) : null, [extents, selection]);
  // after dropping, the preview stays until the new layout replaces it
  const plan = moveDraft && (!moveDraft.dropped || outdated) ? moveDraft.plan : null;
  const shownFragments = useMemo(() => plan ? previewFragments(fragments, plan) : fragments, [fragments, plan]);
  useEffect(() => { if (moveDraft?.dropped && !outdated) { setMoveDraft(null); } }, [moveDraft, outdated]);
  // the drawing was replaced or may not be changed any more: forget about a move that is underway
  useEffect(() => {
    if (moveDragRef.current) { moveDragRef.current = null; setMoveDraft(null); }
  }, [layoutFragments, movable, canMove, dragMode]);

  // the popup belongs to a place in the drawing: close it when that changes, or when something else is pressed
  useEffect(() => setPopup(null), [fragments, oneDistance, active]);
  useEffect(() => {
    if (!popup) { return; }
    const onDown = (ev: PointerEvent) => { if (!popupRef.current?.contains(ev.target as Node)) { setPopup(null); } };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [popup]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') { return; }
      if (popup) { setPopup(null); return; }
      if (layerDragRef.current) { layerDragRef.current = null; setLayerDraft(null); return; }
      if (moveDragRef.current) { moveDragRef.current = null; setMoveDraft(null); return; }
      if (!active) { return; }
      if (dragRef.current) { onSelectionChange(dragRef.current.base); dragRef.current = null; setDragRegion(null); }
      else { onSelectionChange(emptySelection); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onSelectionChange, popup]);

  const toSvg = (ev: React.PointerEvent): Pt => {
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(svgRef.current!.getScreenCTM()!.inverse());
    return [p.x, p.y];
  };

  const samples = () => samplesRef.current ??= sampleDrawing(svgRef.current!, fragments, oneDistance);

  const hits = (region: Region): Selection => {
    const { chars, meetings } = samples();
    const bb = regionBBox(region);
    return {
      characters: new Set(target === 'interactions' ? [] : chars.filter(s => curveHit(s, region, bb)).map(s => s.id)),
      interactions: new Set(target === 'characters' ? [] : meetings.filter(s => shapeHit(s, region, bb)).map(s => s.id)),
      span: layersUnder(extents, bb.x0, bb.x1),
    };
  };

  const pixel = () => 1 / (svgRef.current!.getScreenCTM()?.a ?? 1); // in SVG user units

  const meetingAt = ([px, py]: Pt, accept: (id: string) => boolean): string | null => {
    const m = GRAB_DISTANCE_INTERACTION * pixel();
    return samples().meetings.find(({ id, bbox: b }) =>
      accept(id) && px >= b.x0 - m && px <= b.x1 + m && py >= b.y0 - m && py <= b.y1 + m)?.id ?? null;
  };

  const closestChar = ([px, py]: Pt, accept: (id: string) => boolean): { id: string, distance: number } | null => {
    let [id, distance]: [string | null, number] = [null, GRAB_DISTANCE * pixel()];
    for (const s of samples().chars) {
      const b = s.bbox;
      if (!accept(s.id) || px < b.x0 - distance || px > b.x1 + distance || py < b.y0 - distance || py > b.y1 + distance) { continue; }
      for (let i = 0; i < s.xs.length; i++) {
        const d = Math.hypot(s.xs[i]! - px, s.ys[i]! - py);
        if (d <= distance) { distance = d; id = s.id; }
      }
    }
    return id === null ? null : { id, distance };
  };

  /** What a click at p selects: an interaction, or the closest line on the layers next to p; empty if nothing is there. */
  const clickedAt = (p: Pt): Selection => {
    const meeting = target === 'characters' ? null : meetingAt(p, () => true);
    if (meeting !== null) {
      const { layer } = parseInteractionKey(meeting);
      return { characters: new Set(), interactions: new Set([meeting]), span: [layer, layer] };
    }
    const all = target === 'interactions' ? null : closestChar(p, () => true);
    if (!all) { return emptySelection; }
    // where lines meet, prefer the one that is selected already
    const selected = closestChar(p, id => selection.characters.has(id));
    const id = selected && selected.distance <= all.distance + 1.5 * pixel() ? selected.id : all.id;
    return { characters: new Set([id]), interactions: new Set(), span: layersUnder(extents, p[0], p[0]) };
  };

  const openPopup = (char: string, ev: React.PointerEvent) => {
    const container = svgRef.current!.parentElement!;
    const position = popupPosition(ev.clientX, ev.clientY,
      container.parentElement!.getBoundingClientRect(), container.getBoundingClientRect());
    setPopup({ char, position });
  };

  const onClick = (p: Pt, combine: SelectionCombine, ev: React.PointerEvent) => {
    const clicked = clickedAt(p);
    const [char] = clicked.characters;
    if (char !== undefined && combine === 'replace' && onColorChange) { onDragStart?.(); openPopup(char, ev); }
    if (isEmptySelection(clicked)) { // next to everything: clear the selection
      if (combine === 'replace') { onSelectionChange!(emptySelection); }
      return;
    }
    const isSelected = band !== null && p[0] >= band[0] && p[0] <= band[1]
      && [...clicked.characters].every(c => selection.characters.has(c))
      && [...clicked.interactions].every(i => selection.interactions.has(i));
    if (isSelected && combine !== 'subtract') { return; }
    onDragStart?.();
    onSelectionChange!(combineSelection(selection, clicked, combine));
  };

  /**
   * The selected interaction or character under the pointer, on the closest layer where it can be moved.
   * Characters can only be grabbed where they move, i.e. within the span. With a modifier key the
   * selection is changed instead.
   */
  const grabAt = (ev: React.PointerEvent): Grab | null => {
    if (!movable || !band || combineMode(ev) !== 'replace') { return null; }
    const p = toSvg(ev);
    const px = p[0];
    const meeting = meetingAt(p, id => selection.interactions.has(id));
    if (meeting !== null) {
      const { layer, topChar } = parseInteractionKey(meeting);
      return { layer, char: topChar };
    }
    if (px < band[0] || px > band[1]) { return null; }
    const char = closestChar(p, id => selection.characters.has(id))?.id;
    if (char === undefined) { return null; }
    let grab: Grab | null = null;
    let distance = Infinity;
    for (const { layer, x: center } of layers) {
      const d = Math.abs(center * oneDistance - px);
      if (d < distance && moves.get(layer)?.has(char)) { distance = d; grab = { layer, char }; }
    }
    return grab;
  };

  const onMoveDrag = (ev: React.PointerEvent, drag: MoveDrag) => {
    if (!drag.moved) {
      if (Math.abs(ev.clientY - drag.startClientY) < 3) { return; }
      drag.moved = true;
      if (drag.blocked === null) { onDragStart?.(); }
    }
    const pointer = toSvg(ev);
    const visible = svgRef.current!.parentElement!.getBoundingClientRect(); // the drawing may be scrolled
    const flipLabel = visible.right - ev.clientX < LABEL_WIDTH && ev.clientX - visible.left > LABEL_WIDTH;
    if (drag.blocked !== null) { setMoveDraft({ plan: null, pointer, flipLabel, dropped: false, blocked: drag.blocked }); return; }
    const plan = (dragMode === 'order' ? planOrder : planPosition)(drag, (pointer[1] - drag.startY) / oneDistance);
    setMoveDraft({ plan, pointer, flipLabel, dropped: false, blocked: null });
  };

  const planPosition = (drag: MoveDrag, dy: number): MovePlan | null => {
    const placement = planPlacement(story!, auto!, moves, drag.grab, dy, SNAP_DISTANCE * pixel() / oneDistance);
    const place = `${placement?.dy ?? 0}`;
    if (drag.last?.place !== place) {
      drag.last = {
        place, plan: placement && { ...placement, label: describePlacement(placement), commit: () => onPlace!(placement.positions) },
      };
    }
    return drag.last.plan;
  };

  const planOrder = (drag: MoveDrag, dy: number): MovePlan | null => {
    const { layer, char } = drag.grab;
    const target = moveTarget(story!.layers[layer]!.groups, moves.get(layer)!, char, dy);
    const place = target ? `${target.side} ${target.anchor.join(",")}` : "";
    if (drag.last?.place !== place) {
      const r = target && planReordering(story!, moves, drag.grab, target);
      drag.last = {
        place, plan: r && { story: r.story, changed: new Set(r.orders.keys()), label: describeReordering(r), commit: () => onReorder!(r.orders) },
      };
    }
    return drag.last.plan;
  };

  const onPointerDown = (ev: React.PointerEvent<SVGSVGElement>) => {
    if (!active || ev.button !== 0) { return; }
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    const p = toSvg(ev);
    const grab = grabAt(ev);
    setHovered(grab !== null);
    if (grab) {
      const blocked = canMove ? null : (dragMode === 'order' ? moveBlocked : null) ?? "wait until the new layout is there";
      moveDragRef.current = { grab, start: p, startY: p[1], startClientY: ev.clientY, moved: false, blocked };
      return;
    }
    dragRef.current = {
      region: tool === 'box' ? { kind: 'box', a: p, b: p } : { kind: 'lasso', pts: [p] },
      base: selection,
      combine: combineMode(ev),
      startClient: [ev.clientX, ev.clientY],
      moved: false,
    };
  };

  const onPointerMove = (ev: React.PointerEvent<SVGSVGElement>) => {
    if (moveDragRef.current) { onMoveDrag(ev, moveDragRef.current); return; }
    const drag = dragRef.current;
    if (!drag) {
      if (!layerDragRef.current) { setHovered(grabAt(ev) !== null); }
      return;
    }
    const p = toSvg(ev);
    if (!drag.moved && Math.hypot(ev.clientX - drag.startClient[0], ev.clientY - drag.startClient[1]) < 4) { return; }
    if (!drag.moved) { onDragStart?.(); }
    drag.moved = true;
    if (drag.region.kind === 'box') {
      drag.region = { kind: 'box', a: drag.region.a, b: p };
    } else {
      const last = drag.region.pts[drag.region.pts.length - 1]!;
      const minStep = 3 / (svgRef.current!.getScreenCTM()?.a ?? 1); // ~3 screen pixels
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < minStep) { return; }
      drag.region = { kind: 'lasso', pts: [...drag.region.pts, p] };
    }
    setDragRegion(drag.region);
    onSelectionChange!(combineSelection(drag.base, hits(drag.region), drag.combine));
  };

  const onPointerCancel = () => { // what was selected so far stays
    moveDragRef.current = null;
    dragRef.current = null;
    setMoveDraft(null);
    setDragRegion(null);
  };

  const onPointerUp = (ev: React.PointerEvent) => {
    if (moveDragRef.current) {
      const { moved, start } = moveDragRef.current;
      moveDragRef.current = null;
      if (!moved) { onClick(start, 'replace', ev); return; } // may be closer to something that is not selected
      setMoveDraft(d => d?.plan ? { ...d, dropped: true } : null);
      if (moveDraft?.plan) { setHovered(false); moveDraft.plan.commit(); }
      return;
    }
    const drag = dragRef.current;
    if (!drag) { return; }
    dragRef.current = null;
    setDragRegion(null);
    if (!drag.moved) { onClick(drag.region.kind === 'box' ? drag.region.a : drag.region.pts[0]!, drag.combine, ev); }
  };

  const onLayerDown = (ev: React.PointerEvent, { layer, shift }: PlacedLayer) => {
    if (ev.button !== 0) { return; }
    if (grabAt(ev)) { return; } // a selected line next to the layer's line is moved instead
    ev.preventDefault();
    ev.stopPropagation(); // do not select
    ev.currentTarget.setPointerCapture(ev.pointerId);
    layerDragRef.current = { layer, shift, grabX: toSvg(ev)[0], startClientX: ev.clientX, moved: false };
  };

  const onLayerMove = (ev: React.PointerEvent) => {
    const drag = layerDragRef.current;
    if (!drag) { return; }
    if (!drag.moved) {
      if (Math.abs(ev.clientX - drag.startClientX) < 3) { return; }
      drag.moved = true;
      onDragStart?.();
    }
    const shift = drag.shift + (toSvg(ev)[0] - drag.grabX) / oneDistance;
    setLayerDraft(d => ({ layer: drag.layer, shifts: new Map(layerShifts).set(drag.layer, shift), minWidth: d?.minWidth ?? w }));
  };

  const onLayerUp = () => {
    const drag = layerDragRef.current;
    layerDragRef.current = null;
    if (!drag?.moved || !layerDraft) { return; }
    // Only the dragged layer is remembered (where it ended up, not where the pointer was):
    // the layers it pushed return to their places when it is moved back.
    const shift = layers.find(l => l.layer === drag.layer)?.shift ?? 0;
    const result = new Map(layerShifts);
    if (Math.abs(shift) < 1e-6) { result.delete(drag.layer); } else { result.set(drag.layer, shift); }
    setLayerDraft(null);
    onLayerShiftsChange!(result);
  };

  // room for what is being dragged beyond the drawing; at the top without moving the drawing under the pointer
  const [yShown, hShown] = useMemo(() => {
    if (!plan) { return [y, h]; }
    const [, y1, , h1] = bbox(shownFragments.flatMap(corners), oneDistance);
    return [Math.min(y, y1), Math.max(y + h, y1 + h1) - Math.min(y, y1)];
  }, [plan, shownFragments, oneDistance, y, h]);
  const [top, height] = [yShown - padY, hShown + 2 * padY];
  const grabbable = movable && (hovered || moveDraft !== null);
  return <div className="storyline-frame"><div className="storyline-container" onScroll={() => setPopup(null)}
    style={{ marginTop: (yShown - y) * (w + 30) / (w + 2 * padX) }}>
    <svg ref={svgRef} data-target={target} viewBox={`${x - padX} ${top} ${w + 2 * padX} ${height}`} width={w + 30}
      {...cls({ "storyline-selecting": active, "storyline-grab": grabbable && canMove, "storyline-grab-blocked": grabbable && !canMove })}
      onPointerLeave={() => { if (!moveDragRef.current) { setHovered(false); } }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}>
      {band ? <rect {...cls("selection-span")} x={band[0]} y={top} width={band[1] - band[0]} height={height} /> : ""}
      {onLayerShiftsChange ? layers.map(l =>
        <g key={l.layer} data-layer={l.layer} {...cls("layer-handle", { "layer-handle-dragged": layerDraft?.layer === l.layer })}
          onPointerDown={ev => onLayerDown(ev, l)} onPointerMove={onLayerMove} onPointerUp={onLayerUp} onPointerCancel={onLayerUp}>
          <title>drag to move this layer</title>
          <line {...cls("layer-handle-line")} x1={l.x * oneDistance} x2={l.x * oneDistance} y1={top} y2={top + height} />
          <line {...cls("layer-handle-grip")} x1={l.x * oneDistance} x2={l.x * oneDistance} y1={top} y2={top + height} />
        </g>) : ""}
      {band ? <clipPath id="selection-band"><rect x={band[0]} y={top} width={band[1] - band[0]} height={height} /></clipPath> : ""}
      {drawFrags(oneDistance, shownFragments, selection, grabbable && canMove, colors)}
      {dragRegion ? drawRegion(dragRegion) : ""}
      {moveDraft && !moveDraft.dropped ? drawMoveLabel(moveDraft, dragMode) : ""}
    </svg>
  </div>
    {popup && onColorChange ? <CharacterPopup ref={popupRef} name={names?.get(popup.char) ?? popup.char} position={popup.position}
      color={colors.get(popup.char) ?? defaultColor} setColor={c => onColorChange(popup.char, c)} /> : ""}
  </div>;
}

/** Memoized: the page re-renders several times per second while a solver is running. */
export const StorylineComponent = React.memo(StorylineDrawing);

/** Horizontal extent of every layer, from its meeting shapes (scaled to SVG user units). */
const layerExtents = (frags: DrawingFrag[], s: number): LayerExtent[] => {
  const byLayer = new Map<number, { x0: number, x1: number }>();
  frags.forEach(f => {
    if (f.kind !== 'meeting') { return; }
    const e = byLayer.get(f.layer);
    const [x0, x1] = [f.pos.x * s, (f.pos.x + f.dx) * s];
    byLayer.set(f.layer, e ? { x0: Math.min(e.x0, x0), x1: Math.max(e.x1, x1) } : { x0, x1 });
  });
  return [...byLayer.entries()].sort(([a], [b]) => a - b).map(([layer, e]) => ({ layer, ...e }));
};

/** Horizontal range of the layers of the selection's span; drawn as a light band. */
const spanBand = (extents: LayerExtent[], [first, last]: LayerSpan): Pt | null => {
  const inSpan = extents.filter(e => e.layer >= first && e.layer <= last);
  if (inSpan.length === 0) { return null; }
  const pad = 6;
  return [Math.min(...inSpan.map(e => e.x0)) - pad, Math.max(...inSpan.map(e => e.x1)) + pad];
};

const combineMode = (ev: React.PointerEvent): SelectionCombine =>
  ev.shiftKey ? 'add' : (ev.altKey || ev.ctrlKey || ev.metaKey) ? 'subtract' : 'replace';

const describeReordering = ({ crossings: n }: Reordering) =>
  n === 0 ? "same number of crossings" : `${n > 0 ? "+" : "\u2212"}${Math.abs(n)} crossing${Math.abs(n) === 1 ? "" : "s"}`;

const describePlacement = ({ dy, snapped }: Placement) => {
  const distance = Math.abs(dy).toFixed(1);
  return `${distance} line${distance === "1.0" ? "" : "s"} ${dy < 0 ? "up" : "down"}`
    + (snapped === 'straight' ? " · straight" : snapped === 'automatic' ? " · automatic position" : "");
};

/** What dropping the selection here would do, next to the pointer (to its left near the right edge). */
const drawMoveLabel = ({ plan, pointer: [px, py], flipLabel, blocked }: MoveDraft, mode: DragMode) =>
  <text {...cls("move-label")} x={flipLabel ? px - 16 : px + 16} y={py - 10} textAnchor={flipLabel ? "end" : "start"}>
    {blocked ?? plan?.label ?? `same ${mode}`}
  </text>;

const drawRegion = (r: Region) => r.kind === 'box'
  ? <rect {...cls("selection-region")} x={Math.min(r.a[0], r.b[0])} y={Math.min(r.a[1], r.b[1])}
    width={Math.abs(r.b[0] - r.a[0])} height={Math.abs(r.b[1] - r.a[1])} />
  : <polygon {...cls("selection-region")} points={r.pts.map(p => p.join(",")).join(" ")} />;

/**
 * Sample the drawn characters and interactions (in SVG user units) for hit-testing.
 * Computed from the layout fragments rather than the rendered paths: getPointAtLength on a whole
 * character path costs time proportional to its number of segments, which made the first selection
 * on large drawings take minutes. Horizontal stretches and meeting outlines are sampled directly;
 * only the short S-curves go through a scratch path element (two arcs each, so that stays cheap and
 * matches the rendered geometry exactly).
 */
const sampleDrawing = (svg: SVGSVGElement, frags: DrawingFrag[], s: number) => {
  const step = Math.max(1, s / 8);
  const scratch = document.createElementNS("http://www.w3.org/2000/svg", "path");
  scratch.setAttribute("visibility", "hidden");
  svg.appendChild(scratch);

  type Acc = { xs: number[], ys: number[] };
  const chars = new Map<string, Acc>();
  const acc = (id: string) => { let a = chars.get(id); if (!a) { a = { xs: [], ys: [] }; chars.set(id, a); } return a; };
  const line = (a: Acc, x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let i = 0; i <= n; i++) { a.xs.push(x0 + (x1 - x0) * i / n); a.ys.push(y0 + (y1 - y0) * i / n); }
  };
  const meetings: Sampled[] = [];

  try {
    frags.forEach(frag => matchByKind(frag, {
      "char-init": ci => line(acc(ci.char.id), ci.pos.x * s, ci.pos.y * s, (ci.pos.x + ci.dx) * s, ci.pos.y * s),
      "char-line": cl => {
        const a = acc(cl.char.id);
        const sl = scaleSLine(cl.sLine, s);
        const [x0, y0] = [cl.pos.x * s, cl.pos.y * s];
        const curve = sLine2svg(sl);
        if (curve.startsWith("a")) {
          scratch.setAttribute("d", `M ${x0} ${y0} ${curve}`);
          const len = scratch.getTotalLength();
          const n = Math.max(2, Math.ceil(len / step));
          for (let i = 0; i <= n; i++) { const p = scratch.getPointAtLength(len * i / n); a.xs.push(p.x); a.ys.push(p.y); }
        } else if (sl.dx > 0) {
          line(a, x0, y0, x0 + sl.dx, y0);
        }
        line(a, x0 + sl.dx, y0 + sl.dy, (cl.pos.x + cl.dx) * s, y0 + sl.dy);
      },
      meeting: m => {
        if (!(m.dy > 0)) { return; } // single characters are not interactions
        const a: Acc = { xs: [], ys: [] };
        const [cx, top, r, h] = [(m.pos.x + m.dx / 2) * s, m.pos.y * s, m.dx * s / 3, m.dy * s];
        const arc = (cy: number, from: number) => {
          for (let i = 0; i <= 12; i++) { const t = from + Math.PI * i / 12; a.xs.push(cx + r * Math.cos(t)); a.ys.push(cy + r * Math.sin(t)); }
        };
        arc(top, Math.PI);      // upper cap
        line(a, cx + r, top, cx + r, top + h);
        arc(top + h, 0);        // lower cap
        line(a, cx - r, top + h, cx - r, top);
        meetings.push(toSampled(interactionKey(m.layer, m.topChar), a.xs, a.ys));
      },
    }));
  } finally {
    scratch.remove();
  }
  return { chars: [...chars.entries()].map(([id, a]) => toSampled(id, a.xs, a.ys)), meetings };
};

const toSampled = (id: string, xs: number[], ys: number[]): Sampled => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    x0 = Math.min(x0, xs[i]!); x1 = Math.max(x1, xs[i]!); y0 = Math.min(y0, ys[i]!); y1 = Math.max(y1, ys[i]!);
  }
  return { id, xs: Float64Array.from(xs), ys: Float64Array.from(ys), bbox: { x0, y0, x1, y1 } };
};

// export const FakeStoryComponent = ({ }: {}) => {
//   const oneDistance = 40
//   const justified = justifyLayers(xStory, { layerStyle: 'condensed', blockHandling: 'continuous' });
//   const [x, y, w, h] = bbox(justified.flatMap(corners), oneDistance);
//   return <svg viewBox={`${x - 100} ${y - 100} ${w + 300} ${h + 300}`} width={w + 200}>
//     <defs>
//       <filter id="solid">
//         <feFlood floodColor="white" result="bg" />
//         <feComposite in="SourceGraphic" operator="over" />
//       </filter>
//     </defs>
//     {/* {annotateLayers(oneDistance, justified, y - 100, y + h + 200)} */}
//     {drawFrags(oneDistance, justified)}
//     {/* {annotateFrags(oneDistance, justified)} */}
//   </svg>;
// }

const bbox = (pts: (readonly [number, number])[], s: number = 1) => {
  const xmin = Math.min(...pts.map(p => p[0]));
  const ymin = Math.min(...pts.map(p => p[1]));
  const xmax = Math.max(...pts.map(p => p[0]));
  const ymax = Math.max(...pts.map(p => p[1]));
  return [xmin * s, ymin * s, (xmax - xmin) * s, (ymax - ymin) * s] as const;
}

/** `showGrip`: highlight the part of the selection that dragging moves (within the band of its span). */
const drawFrags = (oneDistance: number, frags: DrawingFrag[], selection: Selection = emptySelection, showGrip = false,
  colors: CharacterColors = noColors) => {
  const pathFrags: Map<string, string[]> = new Map();
  const meetingFrags: { key: string, selectable: boolean, d: string }[] = [];
  const s = oneDistance;

  frags.forEach(frag => matchByKind(frag, {
    "char-init": ci => pushMMap(pathFrags, ci.char.id, `M ${ci.pos.x * s} ${ci.pos.y * s} h ${ci.dx * s}`),
    "char-line": cl => pushMMap(pathFrags, cl.char.id, sLine2svg(scaleSLine(cl.sLine, s)), `h ${(cl.dx - cl.sLine.dx) * s}`),
    meeting: m => meetingFrags.push({
      key: interactionKey(m.layer, m.topChar),
      selectable: m.dy > 0, // a group of a single character is drawn as a dot but is not an interaction
      d: meeting([(m.pos.x + m.dx / 2) * s, m.pos.y * s], m.dx * s / 3, m.dy * s),
    }),
  }));

  // highlighting only; the geometry is unchanged. Selected characters are drawn last (on top).
  const anySelected = !isEmptySelection(selection);
  const chars = [...pathFrags.entries()];
  chars.sort(([a], [b]) => +selection.characters.has(a) - +selection.characters.has(b));

  return <React.Fragment>
    {showGrip ? <g {...cls("sel-grip")} clipPath="url(#selection-band)">
      {chars.filter(([id]) => selection.characters.has(id)).map(([id, frags]) => <path key={id} d={frags.join(" ")} />)}
      {meetingFrags.filter(m => selection.interactions.has(m.key)).map(m => <path key={'m' + m.key} d={m.d} />)}
    </g> : ""}
    {chars.map(([id, frags]) =>
      <path key={id} data-char={id} d={frags.join(" ")} stroke={defaultColor} strokeWidth={3} fill="none"
        style={colors.has(id) ? { stroke: colors.get(id) } : undefined} // also while it is selected
        {...cls({ "sel-char": selection.characters.has(id), "sel-dimmed": anySelected && !selection.characters.has(id) })} />
    )}
    {meetingFrags.map(({ key, selectable, d }) =>
      <path key={'m' + key} {...(selectable ? { "data-interaction": key } : {})} d={d} stroke="black" strokeWidth={1} fill="white"
        {...cls({ "sel-meeting": selection.interactions.has(key), "sel-dimmed": anySelected && !selection.interactions.has(key) })} />
    )}
    {/* {mkContinuedMeetings(frags, oneDistance)} */}
  </React.Fragment>
}

const meeting = (top: readonly [number, number], r: number, h: number) =>
  `M ${top[0] - r} ${top[1]} a ${r} ${r} 0 0 1 ${2 * r} 0 v ${h} a ${r} ${r} 0 0 1 ${-2 * r} 0 v ${-h}`;

// TODO:
//  - terminal annotations
//  - width dependent annotations
const SMALL_MEETING = 64;
const LARGE_MEETING = 128;

const mkContinuedMeetings = (frags: DrawingFrag[], s: number) => {
  const mFrags: React.JSX.Element[] = [];
  const aFrags: React.JSX.Element[] = [];

  const departures = new Map<string, DrawingFrag & { kind: 'meeting' }>();
  const arrivals = new Map<string, Pos>();

  const r = 0.25 * s;

  const addMeeting = (id: string, dep: DrawingFrag & { kind: 'meeting' }, i: number) => {
    const arrival = arrivals.get(id);
    if (arrival === undefined) { throw new Error("next trip started but arrival is undefined") }
    const h = dep.dy * s;
    const path = `M${dep.pos.x * s} ${dep.pos.y * s} a${r} ${r} 0 0 1 ${r} ${-r}`
      + ` H${arrival.x * s + r} a${r} ${r} 0 0 1 ${r} ${r} v${h} a${r} ${r} 0 0 1 ${-r} ${r}`
      + ` H${dep.pos.x * s + r} a${r} ${r} 0 0 1 ${-r} ${-r} v${-h} z`
    mFrags.push(<path key={'m' + i} d={path} stroke="black" strokeWidth={1} fill="white" />);
    const width = (arrival.x - dep.pos.x) * s;
    const mMeta = xMeta.meetings[meetingId(dep)]!;
    const text = width >= LARGE_MEETING ?
      `${mMeta["departure-station"]} ${mMeta["trip-number"]} ${mMeta["arrival-station"]}` :
      width >= SMALL_MEETING ? `${mMeta["departure-station"]} ${mMeta["trip-number"]}` :
        mMeta["trip-number"];
    const cls = width >= LARGE_MEETING ? 'm-large' : width >= SMALL_MEETING ? 'm-mid' : 'm-small';
    aFrags.push(
      <text key={`${i}mt`} className={cls} x={dep.pos.x * s + 7} y={(dep.pos.y + dep.dy / 2) * s + 6}>{text}</text>
    );
    if (width < SMALL_MEETING) {
      aFrags.push(<text key={`${i}ma`} className={cls} x={dep.pos.x * s} y={dep.pos.y * s - 12} textAnchor="middle">
        {mMeta["departure-station"]}
      </text>);
    }
  }

  frags.forEach((frag, i) => matchByKind(frag, {
    "char-init": () => { },
    "char-line": () => { },
    meeting: m => {
      const mMeta = xMeta.meetings[meetingId(m)];
      const departure = departures.get(m.topChar);
      if (mMeta !== undefined) {
        if (departure !== undefined) { addMeeting(m.topChar, departure, i); }
        departures.set(m.topChar, m);
      } else {
        arrivals.set(m.topChar, m.pos);
      }
      // const fill = xMeta.meetings[meetingId(m)] === undefined ? "white" : "lightblue"
      // const path = meeting([(m.pos.x + m.dx / 2) * s, m.pos.y * s], m.dx * s / 3, m.dy * s);
      // mFrags.push(<path key={'m' + i} d={path} stroke="black" strokeWidth={1} fill={fill} />);
    }
  }));
  departures.entries().forEach(([id, dep], j) => {
    addMeeting(id, dep, frags.length + j);
    const mMeta = xMeta.meetings[meetingId(dep)];
    const arrival = arrivals.get(id);
    if (arrival === undefined) { throw new Error("next trip started but arrival is undefined") }
    if ((arrival.x - dep.pos.x) * s < LARGE_MEETING) {
      aFrags.push(<text key={'a' + j} x={arrival.x * s + 2 * r + 5} y={(dep.pos.y + dep.dy / 2) * s + 6}>
        {mMeta?.["arrival-station"]}
      </text>);
    }
  });

  return [...mFrags, ...aFrags];
}

const meetingId = (m: DrawingFrag & { kind: 'meeting' }) => `${xStory.layers[m.layer]?.layerDescription}_${m.topChar}`;

const annotateLayers = (oneDistance: number, frags: DrawingFrag[], ymin: number, ymax: number) => {
  const s = oneDistance;
  const layers: { x: number, text: string }[] = [];
  frags.forEach(frag => matchByKind(frag, {
    "char-init": () => { },
    "char-line": () => { },
    meeting: m => layers[m.layer] = { x: m.pos.x, text: xStory.layers[m.layer]!.layerDescription },
  }));
  return <React.Fragment>
    {[...windows2(layers)].flatMap(([{ x: x1, text: key }, { x: x2, text: _1 }], i) => {
      if (i % 2 === 1) {
        return [<rect key={key} x={x1 * s} y={ymin} width={(x2 - x1) * s} height={ymax - ymin} stroke="none" fill="lightblue" opacity={0.25} />];
      } else { return []; }
    })}
    {layers.map(({ x, text }, i) => <text key={text} x={x * s + 3} y={ymax - 60 + (i % 2) * 20}>{mkNice(text)}</text>)}
  </React.Fragment>
}

const mkNice = (s: String) => `${s.substring(2, 4)}:${s.substring(5, 7)}`
// 1d01h40m
// 01234567
