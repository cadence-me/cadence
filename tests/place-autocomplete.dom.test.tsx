// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GEOAPIFY_ATTRIBUTION } from "@cadence/core/services/place-search";
import { travelPlaceKey } from "@cadence/core/services/travel-place-key";
import type { PlaceLabelState } from "@cadence/core/types/place-labels";
import type { TravelSettings } from "@cadence/core/types/travel";
import { BehaviorForm } from "@/components/behaviors/BehaviorForm";
import { TravelSettingsPanel } from "@/components/settings/TravelSettingsPanel";
import { PlaceLabelProvider } from "@/components/travel/PlaceLabels";
import type { BehaviorActionState, BehaviorFormAction } from "@/lib/types/behavior";
import type { PlaceLabelClient } from "@/lib/ui/place-labels";
import type { PlaceSearchClient } from "@/lib/ui/place-search";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const YMCA_SUGGESTION = { id: "geoapify:ymca", source: "geoapify" as const, title: "Greenpoint YMCA", subtitle: "99 Meserole Ave, Brooklyn, NY 11222",
  formatted: "Greenpoint YMCA, 99 Meserole Ave, Brooklyn, NY 11222", position: { latitude: 40.7271, longitude: -73.9542 } };
const HOME_SUGGESTION = { id: "geoapify:home-1", source: "geoapify" as const, title: "123 Bedford Ave", subtitle: "Brooklyn, NY 11211",
  formatted: "123 Bedford Ave, Brooklyn, NY 11211", position: { latitude: 40.7178, longitude: -73.9577 } };
const YMCA_MARKER = { place: { kind: "saved_place", text: YMCA_SUGGESTION.formatted },
  position: { latitudeE6: 40_727_100, longitudeE6: -73_954_200, accuracyMeters: 25 }, sampleAgeSeconds: 0 };

const ON_STATE: PlaceLabelState = {
  settings: { enabled: true, retention: "90_days", enabledAt: "2026-10-22T12:00:00Z", markerPromptDismissedAt: null, updatedAt: "2026-10-22T12:00:00Z" },
  homePlaceKey: travelPlaceKey("1 Old Home St"), homeMarker: null, placeMarkers: [], labelCount: 0, behaviors: [],
};

const OFF_STATE: PlaceLabelState = {
  ...ON_STATE,
  settings: { ...ON_STATE.settings, enabled: false, enabledAt: null, updatedAt: null },
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createPlaceLabelClient(state: PlaceLabelState): PlaceLabelClient {
  return {
    load: vi.fn(async () => state), saveSettings: vi.fn(async () => state),
    recordMarker: vi.fn(async () => ({ ...state, homeMarker: { recordedAt: "2026-11-25T12:00:00Z", current: true } })),
    removeMarkers: vi.fn(async () => state), deleteLabels: vi.fn(async () => state), dismissSuggestion: vi.fn(async () => state),
    capturePlan: vi.fn(async () => null), recordLabel: vi.fn(async () => undefined), locationAllowed: vi.fn(async () => false),
    readLocation: vi.fn(async () => ({ state: "unavailable" as const })),
  };
}
const searchFor = (suggestion: typeof YMCA_SUGGESTION): PlaceSearchClient => ({
  search: vi.fn(async () => ({ kind: "ok" as const, suggestions: [suggestion], attribution: GEOAPIFY_ATTRIBUTION })),
});
const settle = () => act(async () => { await Promise.resolve(); });
/** Types into the field, then lets the 350 ms search debounce run. */
async function searchIn(input: HTMLInputElement, text: string) {
  await act(async () => { input.focus(); setInputValue(input, text); });
  await act(async () => { vi.advanceTimersByTime(360); await Promise.resolve(); });
}
const pickFirstOption = () => act(async () => {
  host.querySelector<HTMLElement>('[role="option"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
});
const pressUndo = () => act(async () => {
  const undo = findButton("Undo");
  undo.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  undo.click();
});

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!;
  descriptor.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function findButton(label: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === label);
  if (!match) throw new Error(`Button not found: ${label}`);
  return match;
}

describe("BehaviorForm place autocomplete & safe marker handling", () => {
  const successAction: BehaviorFormAction = async () => ({ status: "success", message: "Saved." }) as BehaviorActionState;
  /** Renders a new-Behavior form with Where set to a place; returns the place field. */
  async function renderForm(placeLabels: PlaceLabelClient, searchClient: PlaceSearchClient, action = successAction, savedPlaces?: string[]) {
    await act(async () => {
      root.render(
        <PlaceLabelProvider client={placeLabels}>
          <BehaviorForm mode="create" action={action} categories={[{ id: "cat-1", name: "Fitness" }]} savedPlaces={savedPlaces} placeSearchClient={searchClient} />
        </PlaceLabelProvider>,
      );
    });
    await settle();
    const where = host.querySelector<HTMLSelectElement>('select[name="where_kind"]')!;
    await act(async () => { where.value = "place"; where.dispatchEvent(new Event("change", { bubbles: true })); });
    return host.querySelector<HTMLInputElement>('input[name="location_text"]')!;
  }
  const titleInput = () => host.querySelector<HTMLInputElement>('input[name="title"]')!;
  async function submitWithTitle() {
    await act(async () => { setInputValue(titleInput(), "Workout"); });
    await act(async () => { host.querySelector("form")!.requestSubmit(); await Promise.resolve(); });
  }
  /** Searches YMCA and picks the suggestion, unedited. */
  async function pickYmca(placeInput: HTMLInputElement) {
    await searchIn(placeInput, "YMCA");
    await pickFirstOption();
  }

  it("defers marker save until Behavior save, allows instant Undo, and never saves stale coordinates after edit", async () => {
    const placeLabels = createPlaceLabelClient(ON_STATE);
    const searchClient = searchFor(YMCA_SUGGESTION);
    const placeInput = await renderForm(placeLabels, searchClient, successAction, ["Local Climbing Gym, Brooklyn"]);
    await act(async () => { placeInput.focus(); setInputValue(placeInput, "YMCA"); });

    // Debounce waits 350ms before calling Geoapify.
    expect(searchClient.search).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(360); await Promise.resolve(); });
    expect(searchClient.search).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Greenpoint YMCA");
    expect(host.textContent).toContain(GEOAPIFY_ATTRIBUTION);

    // Select the Geoapify suggestion: text updates, Undo appears, marker NOT written yet!
    await pickFirstOption();
    expect(placeInput.value).toBe(YMCA_SUGGESTION.formatted);
    expect(host.textContent).toContain("Its marker will save when you save this behavior.");
    expect(placeLabels.recordMarker).not.toHaveBeenCalled();

    // Clicking Undo restores the typed text right before selection with zero marker writes.
    await act(async () => { findButton("Undo").click(); });
    expect(placeInput.value).toBe("YMCA");
    expect(placeLabels.recordMarker).not.toHaveBeenCalled();

    // Select again, then manually edit the text: pending coordinates MUST be discarded!
    await act(async () => { placeInput.focus(); setInputValue(placeInput, "YMCA Greenpoint"); vi.advanceTimersByTime(360); await Promise.resolve(); });
    await pickFirstOption();
    await act(async () => { setInputValue(placeInput, "Different Gym Across Town"); });
    expect(host.querySelector("[data-place-selection]")).toBeNull();

    // Submit with edited text -> must NOT record YMCA coordinates.
    await submitWithTitle();
    expect(placeLabels.recordMarker).not.toHaveBeenCalled();
  });

  it.each([
    ["records the completion marker when saving an unedited Geoapify selection with Completion places on", ON_STATE, true],
    ["does not record a marker when Completion places is off", OFF_STATE, false],
  ] as const)("%s", async (_name, state, recorded) => {
    const placeLabels = createPlaceLabelClient(state);
    await pickYmca(await renderForm(placeLabels, searchFor(YMCA_SUGGESTION)));
    await submitWithTitle();
    if (recorded) expect(placeLabels.recordMarker).toHaveBeenCalledWith(YMCA_MARKER);
    else expect(placeLabels.recordMarker).not.toHaveBeenCalled();
  });

  it("preserves the selected place and marker across a failed Behavior save so retrying still saves the marker", async () => {
    const placeLabels = createPlaceLabelClient(ON_STATE);
    let attempt = 0;
    const flakyAction: BehaviorFormAction = async () => (++attempt === 1
      ? { status: "error", message: "Please fix title.", fieldErrors: { title: "Title is required." } }
      : { status: "success", message: "Saved." }) as BehaviorActionState;
    await pickYmca(await renderForm(placeLabels, searchFor(YMCA_SUGGESTION), flakyAction));

    // First submit fails validation: Undo and pending marker must remain intact.
    await submitWithTitle();
    expect(placeLabels.recordMarker).not.toHaveBeenCalled();
    expect(host.querySelector("[data-place-selection]")).not.toBeNull();

    // Fix title and retry -> succeeds and marker IS recorded!
    await submitWithTitle();
    expect(placeLabels.recordMarker).toHaveBeenCalledWith(YMCA_MARKER);
  });
});

describe("TravelSettingsPanel Home autocomplete & Undo", () => {
  const oldHome: TravelSettings = { enabled: true, baseLocationText: "1 Old Home St", mode: "walking", navigationPreference: null,
    routingConsentAt: "2026-10-01T12:00:00Z", onboardingCompletedAt: null, updatedAt: "2026-10-01T12:00:00Z" };
  /** A travel client whose saves stick; `hold` may return a pending save instead. */
  function travelClientFor(hold?: (input: { baseLocationText: string | null }) => Promise<TravelSettings> | null) {
    const client = {
      current: oldHome,
      load: vi.fn(async () => client.current),
      save: vi.fn(async (input: { baseLocationText: string | null }) => {
        const held = hold?.(input);
        if (held) return held;
        client.current = { ...client.current, baseLocationText: input.baseLocationText, updatedAt: new Date().toISOString() };
        return client.current;
      }),
    };
    return client;
  }
  async function renderHome(placeLabels: PlaceLabelClient, travelClient: ReturnType<typeof travelClientFor>) {
    await act(async () => {
      root.render(
        <PlaceLabelProvider client={placeLabels}>
          <TravelSettingsPanel client={travelClient} homeLookupClient={null} placeSearchClient={searchFor(HOME_SUGGESTION)} readLocation={async () => ({ state: "prompt" as const })} />
        </PlaceLabelProvider>,
      );
    });
    await settle();
    return host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  }
  const pressEnter = (input: HTMLInputElement) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

  it("supports Undo before save (zero writes) and Undo after save (reverts Home and removes marker)", async () => {
    const placeLabels = createPlaceLabelClient(ON_STATE);
    const travelClient = travelClientFor();
    const homeInput = await renderHome(placeLabels, travelClient);
    expect(homeInput.value).toBe("1 Old Home St");

    // Search and select Home suggestion.
    await act(async () => { homeInput.focus(); setInputValue(homeInput, "123 Bedford"); vi.advanceTimersByTime(360); await Promise.resolve(); });
    await pickFirstOption();
    expect(homeInput.value).toBe(HOME_SUGGESTION.formatted);
    expect(travelClient.save).not.toHaveBeenCalled();
    expect(placeLabels.recordMarker).not.toHaveBeenCalled();

    // Undo BEFORE save: reverts text with 0 saves and 0 marker writes.
    await pressUndo();
    expect(homeInput.value).toBe("1 Old Home St");
    expect(travelClient.save).not.toHaveBeenCalled();
    expect(placeLabels.recordMarker).not.toHaveBeenCalled();

    // Select again and press Enter to save Home + Home marker.
    await act(async () => { homeInput.focus(); setInputValue(homeInput, "123 Bedford"); vi.advanceTimersByTime(360); await Promise.resolve(); });
    await pickFirstOption();
    await act(async () => { pressEnter(homeInput); await Promise.resolve(); await Promise.resolve(); });
    expect(travelClient.save).toHaveBeenCalledWith(expect.objectContaining({ baseLocationText: HOME_SUGGESTION.formatted }));
    expect(placeLabels.recordMarker).toHaveBeenCalledWith({
      place: { kind: "home" }, position: { latitudeE6: 40_717_800, longitudeE6: -73_957_700, accuracyMeters: 25 }, sampleAgeSeconds: 0,
    });

    // Undo AFTER save: reverts Home back to "1 Old Home St" AND removes the Home marker!
    await act(async () => { findButton("Undo").click(); await Promise.resolve(); await Promise.resolve(); });
    expect(travelClient.save).toHaveBeenLastCalledWith(expect.objectContaining({ baseLocationText: "1 Old Home St" }));
    expect(placeLabels.removeMarkers).toHaveBeenCalledWith("home");
  });

  it("enqueues a compensating revert and skips recording the marker when Undo is clicked while Home save is in flight", async () => {
    const placeLabels = createPlaceLabelClient(ON_STATE);
    let resolveFirstSave: ((value: TravelSettings) => void) | null = null;
    const travelClient = travelClientFor((input) => !resolveFirstSave && input.baseLocationText === HOME_SUGGESTION.formatted
      ? new Promise<TravelSettings>((resolve) => { resolveFirstSave = resolve; }) : null);
    const homeInput = await renderHome(placeLabels, travelClient);
    await searchIn(homeInput, "123 Bedford");
    await pickFirstOption();

    // Press Enter to start the Home save (still in flight).
    await act(async () => { pressEnter(homeInput); });
    expect(travelClient.save).toHaveBeenCalledTimes(1);

    // Click Undo BEFORE the first save resolves!
    await pressUndo();
    expect(homeInput.value).toBe("1 Old Home St");

    // Now resolve the first save -> compensating revert save runs and no Home marker is recorded!
    await act(async () => {
      resolveFirstSave!({ ...travelClient.current, baseLocationText: HOME_SUGGESTION.formatted, updatedAt: "2026-10-02T12:00:00Z" });
      for (let tick = 0; tick < 3; tick++) await Promise.resolve();
    });
    expect(travelClient.save).toHaveBeenCalledTimes(2);
    expect(travelClient.save).toHaveBeenLastCalledWith(expect.objectContaining({ baseLocationText: "1 Old Home St" }));
    expect(placeLabels.recordMarker).not.toHaveBeenCalled();
  });
});
