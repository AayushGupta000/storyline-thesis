/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * From a .master file to a drawing: wiggle minimization (align) and geometry (justify).
 */

import { parseMaster } from "../io/sgb";
import { align } from "./Align";
import { UserConfig } from "./Config";
import { DrawingFrag, justifyLayers } from "./Justify";
import { applyPositions, AutoLayer, Positions } from "./Position";
import { Storyline, WithAlignedGroups, WithLayerDescriptions } from "./Storyline";

type Aligned = Storyline<WithAlignedGroups, WithLayerDescriptions>;

/** `auto`: where the groups would be without the positions set by hand. */
export type Laid = { story: Aligned, fragments: DrawingFrag[], auto: AutoLayer[] };

/** The settings a layout depends on (the line distance only scales the finished drawing). */
export type LayoutConfig = Omit<UserConfig, 'oneDistance'> & { positions: Positions };

export const layoutConfig = ({ oneDistance: _0, ...rest }: UserConfig, positions: Positions): LayoutConfig => ({ ...rest, positions });

/** The last result: changing positions by hand does not need a new alignment. */
let lastAligned: { key: string, story: Aligned } | null = null;

const alignMaster = async (master: string, config: LayoutConfig): Promise<Aligned> => {
  const key = JSON.stringify([config.alignmentMode, config.gapRatio, config.alignContinuedMeetings, master]);
  if (lastAligned?.key === key) { return lastAligned.story; }
  const parsed = parseMaster(master);
  if (parsed.kind === 'error') { throw new Error(parsed.msg); }
  const story = await align(parsed.story, config.alignmentMode, config.gapRatio, config.alignContinuedMeetings);
  if (!story) { throw new Error("the wiggle minimization found no solution"); }
  lastAligned = { key, story };
  return story;
};

export const computeLayout = async (master: string, config: LayoutConfig): Promise<Laid> => {
  const { story, auto } = applyPositions(await alignMaster(master, config), config.positions, config.gapRatio);
  const fragments = await justifyLayers(story, { blockHandling: config.blockHandling, layerStyle: config.layerWidth });
  return { story, fragments, auto };
};
