import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";

import type { Bridge, ConnectHost } from "./contract";
import { createWriter, initialState, receiveResult, type ActionResult, type ViewSource, type ViewState, type Write } from "./model";

export type View<Data> = Readonly<{
  source: ViewSource<Data>;
  state: ViewState<Data>;
  /** True while a call is in flight. */
  busy: boolean;
  /** True while no call may start: one is in flight, or the server asked the view to wait. */
  disabled: boolean;
  readOnly: boolean;
  update(patch: Partial<ViewState<Data>>): void;
  /** Runs one action against the host. Resolves to null when another action holds the view. */
  run(action: (bridge: Bridge, state: ViewState<Data>) => Promise<ActionResult<Data>>): Promise<ActionResult<Data> | null>;
  send(write: Write): Promise<ActionResult<Data> | null>;
}>;

/** One view's connection, state and calls. `source` and `connect` must not change between renders. */
export function useView<Data>(source: ViewSource<Data>, connect: ConnectHost): View<Data> {
  const [state, setState] = useState<ViewState<Data>>(initialState);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);

  // The latest state for event handlers, which outlive the render that made them.
  const stateRef = useRef<ViewState<Data>>(state);
  const inFlightRef = useRef(false);
  const bridgeRef = useRef<Bridge | null>(null);
  const waitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const performWrite = useMemo(() => createWriter(source), [source]);

  const commit = useCallback((next: ViewState<Data>) => {
    stateRef.current = next;
    setState(next);
  }, []);
  const update = useCallback((patch: Partial<ViewState<Data>>) => commit({ ...stateRef.current, ...patch }), [commit]);

  useEffect(() => {
    let active = true;
    connect({
      onResult: (result) => { if (active) commit(receiveResult(source, stateRef.current, result)); },
      onCancelled: () => { if (active && !stateRef.current.data) update({ phase: "unavailable" }); },
    }).then(
      (connected) => { bridgeRef.current = connected; },
      () => { if (active) update({ phase: "unavailable" }); },
    );
    return () => {
      active = false;
      if (waitTimerRef.current) clearTimeout(waitTimerRef.current);
    };
  }, [source, connect, commit, update]);

  const run: View<Data>["run"] = async (action) => {
    if (!bridgeRef.current || inFlightRef.current || waiting) return null;
    inFlightRef.current = true;
    setBusy(true);
    let result: ActionResult<Data>;
    try {
      result = await action(bridgeRef.current, stateRef.current);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
    commit(result.state);
    if (result.outcome === "rate_limited") {
      // Honor the server's wait: controls stay off until it ends, then the notice leaves.
      const shown = result.state.notice;
      setWaiting(true);
      waitTimerRef.current = setTimeout(() => {
        setWaiting(false);
        if (stateRef.current.notice === shown) update({ notice: null });
      }, (result.retryAfterSeconds ?? 60) * 1000);
    }
    return result;
  };

  return {
    source, state, busy, disabled: busy || waiting, readOnly: state.canWrite === false, update, run,
    send: (write) => run((bridge, current) => performWrite(bridge, current, write)),
  };
}
