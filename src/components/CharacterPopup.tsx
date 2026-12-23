/* SPDX-License-Identifier: AGPL-3.0-or-later */

import React from "react";
import { cls } from "../model/Utils";
import "./CharacterPopup.css";

/** Colors of characters that were given one; all others are drawn in `defaultColor`. */
export type CharacterColors = ReadonlyMap<string, string>;

export const defaultColor = "#000000";

/** The dark colors of PKColors.css, without yellow (hardly visible on white). */
const palette: readonly (readonly [name: string, color: string])[] = [
  ["black", defaultColor], ["gray", "#808080"], ["red", "#e31a1c"], ["orange", "#ff7f00"], ["brown", "#a65628"],
  ["green", "#33a02c"], ["cyan", "#1b9e77"], ["blue", "#1f78b4"], ["purple", "#6a3d9a"], ["pink", "#f781bf"],
];

/** Where the popup is, relative to its container: next to a click, on the side where there is space. */
export type PopupPosition = { left: number, top: number, /** `top` is where it ends */ above: boolean };

const WIDTH = 190, MAX_HEIGHT = 190; // with a name of three lines
const GAP = 14;

/** `container` contains the popup, `visible` is the part of the page it should stay in (both in client coordinates). */
export const popupPosition = (clientX: number, clientY: number, container: DOMRect, visible: DOMRect): PopupPosition => {
  const right = Math.min(visible.right, window.innerWidth);
  const x = clientX + GAP + WIDTH <= right ? clientX + GAP : Math.max(0, clientX - GAP - WIDTH);
  const above = clientY + GAP + MAX_HEIGHT > window.innerHeight && clientY - GAP - MAX_HEIGHT >= 0;
  return { left: x - container.left, top: clientY + (above ? -GAP : GAP) - container.top, above };
};

type Props = {
  name: string,
  color: string,
  setColor: (color: string) => void,
  position: PopupPosition,
};

export const CharacterPopup = React.forwardRef<HTMLDivElement, Props>(({ name, color, setColor, position: { left, top, above } }, ref) =>
  <div ref={ref} {...cls("character-popup")}
    style={{ left, top, width: WIDTH, transform: above ? "translateY(-100%)" : undefined }} role="dialog" aria-label={`character ${name}`}>
    <strong {...cls("character-popup-name")}>{name}</strong>
    <div {...cls("character-popup-colors")}>
      {palette.map(([label, c]) =>
        <button key={c} type="button" title={label} aria-label={label} aria-pressed={c === color}
          style={{ backgroundColor: c }} onClick={() => setColor(c)} />)}
    </div>
    <label {...cls("character-popup-custom")}>
      other color <input type="color" value={color} onChange={ev => setColor(ev.target.value)} />
    </label>
  </div>);
