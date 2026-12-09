/* SPDX-FileCopyrightText: 2024 Tim Hegemann <hegemann@informatik.uni-wuerzburg.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React, { useEffect, useRef, useState } from "react";
import { cls, matchByKind, pushMMap, unimplemented, windows2 } from "../model/Utils";
import {
  combineSelection, curveHit, emptySelection, interactionKey, isEmptySelection, Pt, Region, regionBBox, Sampled,
  Selection, SelectionCombine, SelectionTarget, SelectionTool, shapeHit,
} from "../model/Selection";
import "./Selection.css";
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
};

type Drag = { region: Region, base: Selection, combine: SelectionCombine, startClient: Pt, moved: boolean };

export const StorylineComponent = ({
  fragments, oneDistance, selection = emptySelection, onSelectionChange, tool = 'off', target = 'both',
}: Props) => {
  // console.log(JSON.stringify(story));
  // const justified = justifyLayers(story, { layerStyle, blockHandling });
  // console.log(`number of meeting frags: ${justified.filter(j => j.kind === 'meeting').length}`)
  const [x, y, w, h] = bbox(fragments.flatMap(corners), oneDistance);
  const svgRef = useRef<SVGSVGElement>(null);
  const samplesRef = useRef<{ chars: Sampled[], meetings: Sampled[] } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [dragRegion, setDragRegion] = useState<Region | null>(null);
  const active = tool !== 'off' && onSelectionChange !== undefined;

  // geometry changes with every new layout -> resample lazily on the next selection
  useEffect(() => { samplesRef.current = null; }, [fragments, oneDistance]);

  useEffect(() => {
    if (!active) { return; }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') { return; }
      if (dragRef.current) { onSelectionChange(dragRef.current.base); dragRef.current = null; setDragRegion(null); }
      else { onSelectionChange(emptySelection); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onSelectionChange]);

  const toSvg = (ev: React.PointerEvent): Pt => {
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(svgRef.current!.getScreenCTM()!.inverse());
    return [p.x, p.y];
  };

  const hits = (region: Region): Selection => {
    if (!samplesRef.current) { samplesRef.current = sampleDrawing(svgRef.current!, oneDistance); }
    const { chars, meetings } = samplesRef.current;
    const bb = regionBBox(region);
    return {
      characters: new Set(target === 'interactions' ? [] : chars.filter(s => curveHit(s, region, bb)).map(s => s.id)),
      interactions: new Set(target === 'characters' ? [] : meetings.filter(s => shapeHit(s, region, bb)).map(s => s.id)),
    };
  };

  const onPointerDown = (ev: React.PointerEvent<SVGSVGElement>) => {
    if (!active || ev.button !== 0) { return; }
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    const p = toSvg(ev);
    dragRef.current = {
      region: tool === 'box' ? { kind: 'box', a: p, b: p } : { kind: 'lasso', pts: [p] },
      base: selection,
      combine: ev.shiftKey ? 'add' : (ev.altKey || ev.ctrlKey || ev.metaKey) ? 'subtract' : 'replace',
      startClient: [ev.clientX, ev.clientY],
      moved: false,
    };
  };

  const onPointerMove = (ev: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) { return; }
    const p = toSvg(ev);
    if (!drag.moved && Math.hypot(ev.clientX - drag.startClient[0], ev.clientY - drag.startClient[1]) < 4) { return; }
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

  const onPointerUp = () => {
    const drag = dragRef.current;
    if (!drag) { return; }
    dragRef.current = null;
    setDragRegion(null);
    // a plain click (no drag) on the drawing clears the selection
    if (!drag.moved && drag.combine === 'replace') { onSelectionChange!(emptySelection); }
  };

  return <div className="storyline-container">
    <svg ref={svgRef} viewBox={`${x - 10} ${y - 10} ${w + 20} ${h + 20}`} width={w + 30}
      {...cls({ "storyline-selecting": active })}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      {drawFrags(oneDistance, fragments, selection)}
      {dragRegion ? drawRegion(dragRegion) : ""}
    </svg>
  </div>;
}

const drawRegion = (r: Region) => r.kind === 'box'
  ? <rect {...cls("selection-region")} x={Math.min(r.a[0], r.b[0])} y={Math.min(r.a[1], r.b[1])}
    width={Math.abs(r.b[0] - r.a[0])} height={Math.abs(r.b[1] - r.a[1])} />
  : <polygon {...cls("selection-region")} points={r.pts.map(p => p.join(",")).join(" ")} />;

/** Sample the rendered character and interaction paths (in SVG user units). */
const sampleDrawing = (svg: SVGSVGElement, oneDistance: number) => {
  const step = Math.max(1, oneDistance / 8);
  const sample = (el: SVGPathElement, id: string): Sampled => {
    const len = el.getTotalLength();
    const n = Math.max(2, Math.ceil(len / step) + 1);
    const xs = new Float64Array(n), ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = el.getPointAtLength((len * i) / (n - 1));
      xs[i] = p.x; ys[i] = p.y;
    }
    const b = el.getBBox();
    return { id, xs, ys, bbox: { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height } };
  };
  return {
    chars: [...svg.querySelectorAll<SVGPathElement>("path[data-char]")].map(el => sample(el, el.dataset["char"]!)),
    meetings: [...svg.querySelectorAll<SVGPathElement>("path[data-interaction]")]
      .map(el => sample(el, el.dataset["interaction"]!)),
  };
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

const drawFrags = (oneDistance: number, frags: DrawingFrag[], selection: Selection = emptySelection) => {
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
    {chars.map(([id, frags]) =>
      <path key={id} data-char={id} d={frags.join(" ")} stroke="black" strokeWidth={3} fill="none"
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
