/* SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Computes layouts off the main thread: HiGHS solves synchronously and would otherwise freeze the page.
 */

import { computeLayout, Laid, LayoutConfig } from "./model/Layout";

export type LayoutRequest = { key: string, master: string, config: LayoutConfig };
export type LayoutResponse = { key: string } & ({ kind: 'pass', laid: Laid } | { kind: 'error', msg: string });

// the page's tsconfig has no "webworker" lib; this is all that is needed of the worker scope
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<LayoutRequest>) => void) | null,
  postMessage: (msg: LayoutResponse) => void,
};

scope.onmessage = async ({ data: { key, master, config } }) => {
  try {
    scope.postMessage({ key, kind: 'pass', laid: await computeLayout(master, config) });
  } catch (err) {
    console.error(err);
    scope.postMessage({ key, kind: 'error', msg: err instanceof Error ? err.message : String(err) });
  }
};
