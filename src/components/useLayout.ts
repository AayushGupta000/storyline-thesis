/* SPDX-License-Identifier: AGPL-3.0-or-later */

import { useEffect, useRef, useState } from "react";
import { Laid, LayoutConfig } from "../model/Layout";
import type { LayoutRequest, LayoutResponse } from "../layout.worker";

/** Something the user asked for replaces a layout that has been running for this long (restarting costs time, too). */
const PATIENCE_MS = 400;
const CACHE_SIZE = 60;

type Running = { worker: Worker, key: string, startedAt: number };

/** One worker computing one layout at a time; only the most recently wanted one is kept waiting. */
class LayoutQueue {
  private worker: Worker | null = null;
  private running: Running | null = null;
  private next: LayoutRequest | null = null;
  private impatience: ReturnType<typeof setTimeout> | undefined;

  constructor(private onDone: (r: LayoutResponse) => void) { }

  /** With `urgent`, a different layout that is still being computed is abandoned if it takes long. */
  want(req: LayoutRequest | null, urgent: boolean) {
    clearTimeout(this.impatience);
    if (req && this.running?.key === req.key) { this.next = null; return; }
    this.next = req;
    if (!req) { return; }
    if (!this.running) { this.startNext(); return; }
    if (urgent) {
      this.impatience = setTimeout(() => { this.restart(); this.startNext(); },
        Math.max(0, this.running.startedAt + PATIENCE_MS - Date.now()));
    }
  }

  clear() {
    this.next = null;
    this.restart();
  }

  /** Stops the worker (a new one is created when needed); the waiting request is kept. */
  private restart() {
    clearTimeout(this.impatience);
    this.worker?.terminate();
    this.worker = null;
    this.running = null;
  }

  private startNext() {
    const req = this.next;
    if (!req) { return; }
    this.next = null;
    const worker = this.worker ?? new Worker(new URL("../layout.worker.ts", import.meta.url));
    this.worker = worker;
    this.running = { worker, key: req.key, startedAt: Date.now() };
    worker.onmessage = ({ data }: MessageEvent<LayoutResponse>) => this.finished(data);
    worker.onerror = ev => { // e.g. HiGHS ran out of memory: the worker is not usable any more
      this.restart();
      this.finished({ key: req.key, kind: 'error', msg: ev.message || "the layout computation crashed" });
    };
    worker.postMessage(req);
  }

  private finished(r: LayoutResponse) {
    clearTimeout(this.impatience);
    this.running = null;
    this.onDone(r);
    this.startNext();
  }
}

export type LayoutState = {
  /** the most recent finished layout; may belong to an earlier request while `computing` */
  shown: { master: string, laid: Laid } | null,
  computing: boolean,
  error: string | null,
};

/**
 * Lay out `master` in a background worker. Until the result arrives the previous drawing stays available.
 * `urgent`: the request comes from the user, so do not wait long for an outdated layout to finish.
 */
export const useLayout = (master: string | null, config: LayoutConfig, urgent: boolean): LayoutState => {
  const key = master === null ? null : `${JSON.stringify(config)}\n${master}`;
  const cache = useRef(new Map<string, LayoutResponse>());
  const queue = useRef<LayoutQueue | null>(null);
  const [, setFinished] = useState(0); // re-render when something was added to the cache
  const last = useRef<LayoutState['shown']>(null);
  const lastConfig = useRef(config);

  useEffect(() => {
    const q = new LayoutQueue(r => {
      cache.current.set(r.key, r);
      if (cache.current.size > CACHE_SIZE) { cache.current.delete(cache.current.keys().next().value!); }
      setFinished(n => n + 1);
    });
    queue.current = q;
    return () => q.clear();
  }, []);

  useEffect(() => {
    const configChanged = JSON.stringify(lastConfig.current) !== JSON.stringify(config);
    lastConfig.current = config;
    if (key === null) { // no drawing any more
      queue.current!.clear();
      cache.current.clear();
      return;
    }
    const cached = cache.current.get(key);
    if (cached) { // the oldest entries are dropped first, so move it to the end
      cache.current.delete(key);
      cache.current.set(key, cached);
    }
    queue.current!.want(cached ? null : { key, master: master!, config }, urgent || configChanged);
  }, [key]);

  const result = key === null ? undefined : cache.current.get(key);
  if (key === null) { last.current = null; }
  else if (result?.kind === 'pass' && last.current?.laid !== result.laid) { last.current = { master: master!, laid: result.laid }; }
  return {
    shown: last.current,
    computing: key !== null && !result,
    error: result?.kind === 'error' ? result.msg : null,
  };
};
