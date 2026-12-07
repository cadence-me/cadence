import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COMPLETION_CHIME_BLOCKED_EVENT,
  COMPLETION_CHIME_PLAYED_EVENT,
  shouldPlayCompletionChime,
  shouldPlayCompletionChimeForStatusSuccess,
} from "../lib/ui/completion-feedback";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("completion feedback", () => {
  it.each([
    ["unresolved", "completed", true],
    ["not_completed", "completed", true],
    ["unresolved", "not_completed", false],
    ["completed", "completed", false],
    ["unresolved", null, false],
    ["completed", "unresolved", false],
  ] as const)("chimes for a %s -> %s submission: %s", (currentStatus, nextStatus, expected) => {
    expect(shouldPlayCompletionChime({ currentStatus, nextStatus })).toBe(expected);
  });

  it.each([
    ["unresolved -> completed confirmed", { currentStatus: "unresolved", submittedStatus: "completed" }, "completed", true],
    ["not completed -> completed confirmed", { currentStatus: "not_completed", submittedStatus: "completed" }, "completed", true],
    ["already completed resubmitted", { currentStatus: "completed", submittedStatus: "completed" }, "completed", false],
    ["completed intent the server did not confirm", { currentStatus: "unresolved", submittedStatus: "completed" }, "not_completed", false],
    ["completed intent with no server status", { currentStatus: "unresolved", submittedStatus: "completed" }, undefined, false],
    ["no captured user intent", null, "completed", false],
    ["resolved occurrence submitted as unresolved", { currentStatus: "completed", submittedStatus: "unresolved" }, "unresolved", false],
  ] as const)("chimes after a status success for %s: %s", (_case, intent, serverNextStatus, expected) => {
    expect(shouldPlayCompletionChimeForStatusSuccess(serverNextStatus === undefined ? { intent } : { intent, serverNextStatus })).toBe(expected);
  });

  it("preloads the completion chime only once per module instance", async () => {
    const { MockAudio } = installAudioMocks({ mediaPlay: "resolve" });
    const { preloadCompletionChime } = await loadFeedback();

    preloadCompletionChime();
    preloadCompletionChime();

    expect(MockAudio.instances).toHaveLength(1);
    expect(MockAudio.instances[0]?.load).toHaveBeenCalledTimes(1);
  });

  it("primes Web Audio synchronously inside the user gesture", async () => {
    const { MockAudioContext, dispatchEvent } = installAudioMocks();
    const { prepareCompletionChimeForUserGesture } = await loadFeedback();

    prepareCompletionChimeForUserGesture();
    const context = MockAudioContext.instances[0];

    expect(context).toBeDefined();
    expect(context.startedSources).toBe(1);
    expect(context.resume).toHaveBeenCalledTimes(1);
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it("suspends the prepared context when a failed save never starts playback", async () => {
    const { MockAudioContext } = installAudioMocks();
    const { prepareCompletionChimeForUserGesture } = await loadFeedback();

    prepareCompletionChimeForUserGesture();
    await flushPromises();

    expect(MockAudioContext.instances[0]?.suspend).toHaveBeenCalledTimes(1);
  });

  it("suspends a new gesture even when the prior suspension is still settling", async () => {
    const { MockAudioContext } = installAudioMocks();
    const { prepareCompletionChimeForUserGesture } = await loadFeedback();
    prepareCompletionChimeForUserGesture();
    await flushPromises();
    const context = MockAudioContext.instances[0]!;
    let suspended!: () => void;
    context.suspend.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          suspended = resolve;
        }),
    );
    prepareCompletionChimeForUserGesture();
    await flushPromises();
    prepareCompletionChimeForUserGesture();
    await flushPromises();
    suspended();
    await flushPromises();
    expect(context.state).toBe("suspended");
    expect(context.suspend).toHaveBeenCalledTimes(3);
  });

  it("keeps an unlocked context running through pending resume and decode work", async () => {
    const { MockAudioContext, resumeCalls } = installAudioMocks({ deferResume: true });
    const { prepareCompletionChimeForUserGesture, playCompletionChime } = await loadFeedback();

    prepareCompletionChimeForUserGesture();
    const playback = playCompletionChime();
    await flushPromises();
    const context = MockAudioContext.instances[0]!;
    expect(context.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(context.suspend).not.toHaveBeenCalled();
    for (const resume of resumeCalls) {
      resume();
    }
    await playback;

    expect(context.startedSources).toBe(2);
    expect(context.suspend).not.toHaveBeenCalled();
  });

  it("reports when buffer playback starts", async () => {
    const { MockAudioContext, dispatchEvent } = installAudioMocks();
    const { prepareCompletionChimeForUserGesture, playCompletionChime } = await loadFeedback();

    prepareCompletionChimeForUserGesture();
    await flushPromises();
    playCompletionChime();
    await flushPromises();
    const context = MockAudioContext.instances[0];

    expect(context.startedSources).toBe(2);
    expect(context.resume).toHaveBeenCalledTimes(2);
    expect(dispatchEvent).toHaveBeenCalledWith(played("buffer"));
  });

  it("starts one media element after a prepared successful completion", async () => {
    const { dispatchEvent, MockAudio, MockAudioContext } = installAudioMocks({ mediaPlay: "resolve" });
    const { prepareCompletionChimeForUserGesture, playCompletionChime } = await loadFeedback();

    prepareCompletionChimeForUserGesture();
    await flushPromises();
    await playCompletionChime();

    const playbackAudio = MockAudio.instances[0];

    expect(MockAudio.instances).toHaveLength(1);
    expect(playbackAudio.play).toHaveBeenCalledTimes(1);
    expect(playbackAudio.pause).toHaveBeenCalledTimes(1);
    expect(playbackAudio.muted).toBe(false);
    expect(playbackAudio.volume).toBe(1);
    expect(dispatchEvent).toHaveBeenCalledWith(played("media"));
    expect(MockAudioContext.instances[0]?.suspend).toHaveBeenCalledTimes(1);
  });

  it("does not start media playback while preparing the user gesture", async () => {
    const { dispatchEvent, MockAudio, playCalls } = installAudioMocks({ audioContext: false, mediaPlay: "defer" });
    const { prepareCompletionChimeForUserGesture, playCompletionChime } = await loadFeedback();

    prepareCompletionChimeForUserGesture();

    expect(MockAudio.instances).toHaveLength(0);
    expect(playCalls).toHaveLength(0);

    const playbackPromise = playCompletionChime();
    const playbackAudio = MockAudio.instances[0];

    expect(playbackAudio).toBeDefined();
    expect(playbackAudio.muted).toBe(false);
    expect(playbackAudio.volume).toBe(1);
    expect(playCalls).toHaveLength(1);
    expect(playCalls[0]?.audio).toBe(playbackAudio);

    playCalls[0]?.resolve();
    await playbackPromise;

    playbackAudio.currentTime = 0.42;
    playbackAudio.muted = false;
    playbackAudio.volume = 1;

    await flushPromises();

    expect(playbackAudio.pause).toHaveBeenCalledTimes(1);
    expect(playbackAudio.currentTime).toBe(0.42);
    expect(playbackAudio.muted).toBe(false);
    expect(playbackAudio.volume).toBe(1);
    expect(dispatchEvent).toHaveBeenCalledWith(played("media"));
  });

  it("falls back to a synthesized chime when media playback and MP3 decode fail", async () => {
    const { dispatchEvent, MockAudio, MockAudioContext } = installAudioMocks({ decodeFails: true, mediaPlay: "reject" });
    const { playCompletionChime } = await loadFeedback();

    await playCompletionChime();

    const playbackAudio = MockAudio.instances[0];
    const context = MockAudioContext.instances[0];

    expect(playbackAudio.play).toHaveBeenCalledTimes(1);
    expect(context.startedSources).toBe(0);
    expect(context.startedOscillators).toBe(1);
    expect(dispatchEvent).toHaveBeenCalledWith(played("synth"));
    expect(dispatchEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: COMPLETION_CHIME_BLOCKED_EVENT }));
    expect(context.suspend).not.toHaveBeenCalled();
    end(context.oscillators[0]);
    expect(context.suspend).toHaveBeenCalledTimes(1);
  });

  it("keeps the context running until overlapping buffer fallbacks both end", async () => {
    const { MockAudioContext } = installAudioMocks();
    const { playCompletionChime } = await loadFeedback();

    await Promise.all([playCompletionChime(), playCompletionChime()]);
    const context = MockAudioContext.instances[0]!;

    expect(context.startedSources).toBe(2);
    expect(context.suspend).not.toHaveBeenCalled();
    end(context.bufferSources[0]);
    expect(context.suspend).not.toHaveBeenCalled();
    end(context.bufferSources[1]);
    expect(context.suspend).toHaveBeenCalledTimes(1);
  });

  it("keeps two plays alive while their shared decode is pending", async () => {
    const { MockAudioContext, decodeResolvers } = installAudioMocks({ deferDecode: true });
    const { playCompletionChime } = await loadFeedback();

    const first = playCompletionChime();
    const second = playCompletionChime();
    await flushPromises();
    const context = MockAudioContext.instances[0]!;
    expect(context.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(context.suspend).not.toHaveBeenCalled();
    decodeResolvers[0]?.();
    await Promise.all([first, second]);

    expect(context.startedSources).toBe(2);
    end(context.bufferSources[0]);
    expect(context.suspend).not.toHaveBeenCalled();
    end(context.bufferSources[1]);
    expect(context.suspend).toHaveBeenCalledTimes(1);
  });

  it("releases failed buffer and synth sources", async () => {
    const { MockAudioContext } = installAudioMocks({ bufferStartFails: true, oscillatorStartFails: true });
    const { playCompletionChime } = await loadFeedback();

    await playCompletionChime();
    const context = MockAudioContext.instances[0]!;
    expect(context.bufferSources[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(context.oscillators[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(context.suspend).toHaveBeenCalledTimes(1);
  });

  it("reports blocked when media and decode fail with no oscillator support", async () => {
    const { dispatchEvent, MockAudioContext } = installAudioMocks({ decodeFails: true, mediaPlay: "reject", oscillator: false });
    const { playCompletionChime } = await loadFeedback();

    await playCompletionChime();
    const context = MockAudioContext.instances[0];

    expect(context.startedSources).toBe(0);
    expect(context.startedOscillators).toBe(0);
    expect(dispatchEvent).toHaveBeenCalledWith(blocked("synth"));
    expect(context.suspend).not.toHaveBeenCalled();
  });

  it("reports blocked playback when no browser audio API is available", async () => {
    const { dispatchEvent } = installAudioMocks({ audioContext: false });
    const { playCompletionChime } = await loadFeedback();

    await playCompletionChime();

    expect(dispatchEvent).toHaveBeenCalledWith(blocked("synth"));
  });
});

type MockOptions = Readonly<{
  audioContext?: boolean;
  bufferStartFails?: boolean;
  decodeFails?: boolean;
  deferDecode?: boolean;
  deferResume?: boolean;
  mediaPlay?: "none" | "reject" | "resolve" | "defer";
  oscillatorStartFails?: boolean;
  oscillator?: boolean;
}>;

const loadFeedback = () => import("../lib/ui/completion-feedback");
const played = (source: string) => expect.objectContaining({ detail: { source }, type: COMPLETION_CHIME_PLAYED_EVENT });
const blocked = (source: string) => expect.objectContaining({ detail: { source }, type: COMPLETION_CHIME_BLOCKED_EVENT });
const end = (node: { onended: ((event: Event) => unknown) | null } | undefined) => node?.onended?.(new Event("ended"));

function installAudioMocks(options: MockOptions = {}) {
  const dispatchEvent = vi.fn();
  const decodeResolvers: Array<() => void> = [];
  const mediaPlay = options.mediaPlay ?? "none";
  const playCalls: Array<{ audio: unknown; resolve: () => void; reject: (reason?: unknown) => void }> = [];
  const resumeCalls: Array<() => void> = [];

  class MockCustomEvent<T = unknown> extends Event {
    detail: T;

    constructor(type: string, eventInitDict?: CustomEventInit<T>) {
      super(type);
      this.detail = eventInitDict?.detail as T;
    }
  }

  class MockAudioContext {
    static instances: MockAudioContext[] = [];

    currentTime = 0;
    bufferSources: AudioBufferSourceNode[] = [];
    destination = {};
    resume = vi.fn(() => {
      if (!options.deferResume) {
        this.state = "running";
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        resumeCalls.push(() => {
          this.state = "running";
          resolve();
        });
      });
    });
    suspend = vi.fn(async () => {
      this.state = "suspended";
    });
    sampleRate = 44100;
    oscillators: OscillatorNode[] = [];
    state: AudioContextState = "suspended";
    startedOscillators = 0;
    startedSources = 0;

    constructor() {
      MockAudioContext.instances.push(this);
    }

    createBuffer(): AudioBuffer {
      return { duration: 0 } as AudioBuffer;
    }

    createBufferSource(): AudioBufferSourceNode {
      const source = {
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        onended: null,
        start: vi.fn(() => {
          if (options.bufferStartFails) throw new Error("buffer start failed");
          this.startedSources += 1;
        }),
      } as unknown as AudioBufferSourceNode;
      this.bufferSources.push(source);
      return source;
    }

    createOscillator =
      options.oscillator === false
        ? undefined
        : vi.fn(() => {
            const oscillator = {
              connect: vi.fn(),
              disconnect: vi.fn(),
              frequency: createMockAudioParam(),
              onended: null,
              start: vi.fn(() => {
                if (options.oscillatorStartFails) throw new Error("oscillator start failed");
                this.startedOscillators += 1;
              }),
              stop: vi.fn(),
              type: "sine",
            } as unknown as OscillatorNode;
            this.oscillators.push(oscillator);
            return oscillator;
          });

    createGain(): GainNode {
      return { connect: vi.fn(), disconnect: vi.fn(), gain: createMockAudioParam() } as unknown as GainNode;
    }

    decodeAudioData = vi.fn(async (): Promise<AudioBuffer> => {
      if (options.decodeFails) throw new Error("decode failed");
      if (options.deferDecode) {
        return new Promise<AudioBuffer>((resolve) => {
          decodeResolvers.push(() => resolve({ duration: 0.4 } as AudioBuffer));
        });
      }
      return { duration: 0.4 } as AudioBuffer;
    });
  }

  class MockAudio {
    static instances: MockAudio[] = [];

    currentTime = 0;
    load = vi.fn();
    muted = false;
    pause = vi.fn();
    play = vi.fn(() => {
      if (mediaPlay === "reject") return Promise.reject(new Error("media playback rejected"));
      if (mediaPlay !== "defer") return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        playCalls.push({ audio: this, resolve, reject });
      });
    });
    preload = "";
    volume = 1;

    constructor(public src: string) {
      MockAudio.instances.push(this);
    }
  }

  const withContext = options.audioContext !== false;
  if (mediaPlay !== "none") vi.stubGlobal("Audio", MockAudio);
  vi.stubGlobal("CustomEvent", MockCustomEvent);
  if (withContext) vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
  vi.stubGlobal("window", withContext ? { AudioContext: MockAudioContext, dispatchEvent } : { dispatchEvent });

  return { decodeResolvers, dispatchEvent, MockAudio, MockAudioContext, playCalls, resumeCalls };
}

function createMockAudioParam(): AudioParam {
  return { exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), setValueAtTime: vi.fn(), value: 1 } as unknown as AudioParam;
}

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
