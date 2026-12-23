/* SPDX-License-Identifier: AGPL-3.0-or-later */

import React from "react";
import { cls } from "../model/Utils";
import { SelectButton } from "./InputWidgets";
import { DragMode, emptySelection, isEmptySelection, parseInteractionKey, Selection, SelectionTarget, SelectionTool } from "../model/Selection";
import { Storyline, WithAlignedGroups, WithLayerDescriptions } from "../model/Storyline";
import "./Selection.css";

type Props = {
  tool: SelectionTool, setTool: (t: SelectionTool) => void,
  target: SelectionTarget, setTarget: (t: SelectionTarget) => void,
  selection: Selection, setSelection: (s: Selection) => void,
  story: Storyline<WithAlignedGroups, WithLayerDescriptions>,
  names: ReadonlyMap<string, string>,
  dragMode: DragMode, setDragMode: (m: DragMode) => void,
  layersMoved: boolean, onResetLayers: () => void,
  positionsChanged: boolean, onResetPositions: () => void,
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const SelectionToolbar = ({
  tool, setTool, target, setTarget, selection, setSelection, dragMode, setDragMode,
  layersMoved, onResetLayers, positionsChanged, onResetPositions,
}:
  Omit<Props, 'story' | 'names'>) =>
  <div {...cls("selection-toolbar")}>
    <span {...cls("selection-toolbar-label")}>select</span>
    <SelectButton<SelectionTool> value={tool} labels={{ off: "off", box: "box", lasso: "lasso" }} setValue={setTool} />
    <SelectButton<SelectionTarget> value={target}
      labels={{ characters: "characters", interactions: "interactions", both: "both" }} setValue={setTarget} />
    <span {...cls("selection-summary")}>
      {isEmptySelection(selection) ? "nothing selected"
        : `${plural(selection.characters.size, "character")}, ${plural(selection.interactions.size, "interaction")} selected`}
    </span>
    <button disabled={isEmptySelection(selection)} onClick={() => setSelection(emptySelection)}>clear</button>
    <button disabled={!layersMoved} onClick={onResetLayers} title="undo moving layers by their gray lines">reset layers</button>
    <div {...cls("selection-toolbar-group")}>
      <span {...cls("selection-toolbar-label")}>dragging changes</span>
      <SelectButton<DragMode> value={dragMode} labels={{ order: "order", position: "position" }} setValue={setDragMode} />
    </div>
    <button disabled={!positionsChanged} onClick={onResetPositions}
      title="move everything back up or down to its automatic position">reset positions</button>
    {tool !== 'off'
      ? <span {...cls("selection-hint", "selection-tool-hint")}>
        {isEmptySelection(selection) ? "click a line or interaction, or drag on the drawing, to select"
          : `drag selected lines or interactions up or down to ${dragMode === 'order' ? "reorder" : "move them, keeping the order"} · click or drag elsewhere to select again`}
        {" · shift adds · alt/ctrl removes · esc clears"}
      </span> : ""}
  </div>;

/** Lists the selected characters and interactions (rendered below the drawing so it does not shift it). */
export const SelectionDetails = ({ selection, story, names }: Pick<Props, 'selection' | 'story' | 'names'>) => {
  const name = (id: string) => names.get(id) ?? id;
  const interactions = [...selection.interactions].map(key => {
    const { layer, topChar } = parseInteractionKey(key);
    const l = story.layers[layer];
    const group = l?.groups.find(g => g.charactersOrdered[0] === topChar);
    return { key, layer, title: l?.layerDescription ?? `${layer}`, members: group?.charactersOrdered ?? [topChar] };
  }).sort((a, b) => a.layer - b.layer);
  const characters = [...selection.characters].map(name).sort((a, b) => a.localeCompare(b));

  return isEmptySelection(selection) ? "" :
    <details {...cls("selection-details")}>
      <summary>selected items</summary>
      {characters.length ? <div>characters: {characters.join(", ")}</div> : ""}
      {interactions.length ? <ul>
        {interactions.map(i => <li key={i.key}>layer {i.title}: {i.members.map(name).join(", ")}</li>)}
      </ul> : ""}
    </details>;
};
