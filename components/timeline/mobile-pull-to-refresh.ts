export const MOBILE_TIMELINE_MAX_WIDTH = 639;
/** How far the finger travels before a release reloads. The page has then moved about one gap. */
export const PULL_TO_REFRESH_THRESHOLD = 100;
/** The height of the gap while a reload runs. */
export const TIMELINE_RELOAD_GAP = 72;

const DIRECTION_LOCK_DISTANCE = 8;
/** The page never moves further than this, however long the pull. */
const MAX_PULL_OFFSET = 140;

export type PullToRefreshState =
  | Readonly<{ phase: "idle" }>
  | Readonly<{
      phase: "tracking" | "pulling";
      startX: number;
      startY: number;
      distance: number;
    }>;

export const IDLE_PULL_TO_REFRESH_STATE: PullToRefreshState = { phase: "idle" };

export function beginPullToRefresh({
  isMobile,
  isAtScrollTop,
  isModalOpen,
  startedOnInteractiveElement,
  x,
  y,
}: Readonly<{
  isMobile: boolean;
  isAtScrollTop: boolean;
  isModalOpen: boolean;
  startedOnInteractiveElement: boolean;
  x: number;
  y: number;
}>): PullToRefreshState {
  if (!isMobile || !isAtScrollTop || isModalOpen || startedOnInteractiveElement) {
    return IDLE_PULL_TO_REFRESH_STATE;
  }

  return { phase: "tracking", startX: x, startY: y, distance: 0 };
}

export function continuePullToRefresh(
  state: PullToRefreshState,
  point: Readonly<{ x: number; y: number }>,
): PullToRefreshState {
  if (state.phase === "idle") {
    return state;
  }

  const deltaX = point.x - state.startX;
  const deltaY = point.y - state.startY;

  if (Math.abs(deltaX) > DIRECTION_LOCK_DISTANCE && Math.abs(deltaX) >= Math.abs(deltaY)) {
    return IDLE_PULL_TO_REFRESH_STATE;
  }

  if (deltaY <= DIRECTION_LOCK_DISTANCE) {
    return deltaY < 0 ? IDLE_PULL_TO_REFRESH_STATE : { ...state, distance: 0 };
  }

  return {
    ...state,
    phase: "pulling",
    distance: deltaY,
  };
}

/** How far the page moves for a finger distance: close to the finger at first, then with growing resistance. */
export function pullToRefreshOffset(distance: number): number {
  const travel = Math.max(0, distance - DIRECTION_LOCK_DISTANCE);
  return MAX_PULL_OFFSET * (1 - Math.exp(-travel / MAX_PULL_OFFSET));
}

export function releasePullToRefresh(state: PullToRefreshState): Readonly<{
  shouldRefresh: boolean;
}> {
  return {
    shouldRefresh:
      state.phase === "pulling" && state.distance >= PULL_TO_REFRESH_THRESHOLD,
  };
}

export function claimPullToRefreshRequest(
  state: PullToRefreshState,
  isRefreshInFlight: boolean,
): Readonly<{
  shouldRefresh: boolean;
  isRefreshInFlight: boolean;
}> {
  const { shouldRefresh } = releasePullToRefresh(state);

  if (!shouldRefresh || isRefreshInFlight) {
    return { shouldRefresh: false, isRefreshInFlight };
  }

  return { shouldRefresh: true, isRefreshInFlight: true };
}
