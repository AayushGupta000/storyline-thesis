/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * From a .master file to a drawing: wiggle minimization (align) and geometry (justify).
 */

import { parseMaster } from "../io/sgb";
import { align } from "./Align";
import { UserConfig } from "./Config";
import { DrawingFrag, justifyLayers } from "./Justify";
import { Storyline, WithAlignedGroups, WithLayerDescriptions } from "./Storyline";

export type Laid = { story: Storyline<WithAlignedGroups, WithLayerDescriptions>, fragments: DrawingFrag[] };

/** The settings a layout depends on (the line distance only scales the finished drawing). */
export type LayoutConfig = Omit<UserConfig, 'oneDistance'>;

export const layoutConfig = ({ oneDistance: _0, ...rest }: UserConfig): LayoutConfig => rest;

export const computeLayout = async (master: string, config: LayoutConfig): Promise<Laid> => {
  const parsed = parseMaster(master);
  if (parsed.kind === 'error') { throw new Error(parsed.msg); }
  const story = await align(parsed.story, config.alignmentMode, config.gapRatio, config.alignContinuedMeetings);
  if (!story) { throw new Error("the wiggle minimization found no solution"); }
  const fragments = await justifyLayers(story, { blockHandling: config.blockHandling, layerStyle: config.layerWidth });
  return { story, fragments };
};
