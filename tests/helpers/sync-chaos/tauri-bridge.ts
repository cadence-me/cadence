/**
 * The desktop code calls Tauri's `invoke`. The simulator runs two Macs in one process, so
 * the mocked `invoke` forwards to whichever Mac is acting. Steps never overlap.
 */
type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const idle: Invoke = (command) => Promise.reject(`No simulated Mac is active for ${command}.`);

export const tauriBridge: { invoke: Invoke } = { invoke: idle };

export function releaseTauriBridge() { tauriBridge.invoke = idle; }
