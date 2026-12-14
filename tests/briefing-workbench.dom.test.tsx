// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DailyBriefWorkbench } from "@/app/design-system/DailyBriefBench";
import { BRIEFING_FIXTURE_IDS } from "@/lib/services/briefing-fixtures";

// The guide has its own test (briefing-workbench-guide.dom); rendering it here only costs time.
vi.mock("@/app/design-system/BriefingWorkbenchGuide", () => ({ BriefingWorkbenchGuide: () => null }));

let container: HTMLDivElement;
let root: Root;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

const briefing = (text: string) => ({
  text,
  localDate: "2026-11-01",
  timezone: "America/New_York",
  generatedAt: "2026-11-01T12:00:00Z",
  expiresAt: "2026-11-01T12:04:00Z",
  coverage: "complete",
  warnings: [],
  suggestions: [],
  references: [],
  versions: { configuration: "config", references: "references", planner: "planner", pipeline: "pipeline" },
});
type Result = { state: "ready" | "error"; briefing?: ReturnType<typeof briefing>; error?: string; inspector: unknown; latencyMs: number; validation: string };
const ready = (text: string): Result => ({ state: "ready", briefing: briefing(text), inspector: { fact: "FACTS_IN_INSPECTOR" }, latencyMs: 1, validation: "passed" });

type Candidate = { id: string; label: string; role: "baseline" | "candidate"; parentCandidateId: string | null; proposalId: string | null; rationale: string };
type Detail = { case: Record<string, unknown>; candidates: (Candidate & { config: unknown })[]; runs: Record<string, unknown>[]; feedback: Record<string, unknown>[]; proposals: unknown[]; invalidProposals: string[]; dispositions: unknown[] };

/** Ticket 290: allowed generation values. Model IDs are fake; only the server's list is offered. */
const GENERATION_OPTIONS = { models: ["bench-model-prod", "bench-model-a"], efforts: ["low", "medium", "high"], promptVariants: ["layered", "consolidated"],
  defaults: { model: "bench-model-prod", effort: "low", promptVariant: "layered" } };

/** A small in-memory stand-in for the development routes. */
const server = {
  cases: new Map<string, Detail>(),
  results: null as Result[] | null,
  save: true,
  mode: "synthetic" as "synthetic" | "account",
  comparison: null as null | ((body: Record<string, unknown>) => Promise<Response> | Response),
  account: (() => Response.json(accountMetadata())) as () => Response | Promise<Response>,
  generation: (() => Response.json(GENERATION_OPTIONS)) as () => Response | Promise<Response>,
  posts: [] as Record<string, unknown>[],
};

function compareResponse(body: Record<string, unknown>) {
  const review = body.review as { caseId: string; candidates: Candidate[] };
  const configs = body.configs as unknown[];
  const results = server.results ?? configs.map((_, index) => ready(`Generated ${review.candidates[index]!.role} ${server.cases.get(review.caseId)?.runs.length ?? index}`));
  const account = body.mode === "account" || server.mode === "account";
  if (server.save) {
    const detail: Detail = server.cases.get(review.caseId) ?? { case: { id: review.caseId, source: account ? { mode: "account" } : { mode: "synthetic", fixtureId: "sparse" },
      capturedAt: "2026-11-01T12:00:00Z", timezone: "America/New_York", rerunnable: true, behaviorTitles: [] }, candidates: [], runs: [], feedback: [], proposals: [], invalidProposals: [], dispositions: [] };
    review.candidates.forEach((candidate, index) => {
      if (!detail.candidates.some((item) => item.id === candidate.id)) detail.candidates.push({ ...candidate, config: configs[index] });
      detail.runs.push({ id: `run-${detail.runs.length}`, candidateId: candidate.id, createdAt: new Date().toISOString(), model: "synthetic-model", promptRevision: "prompt-a", ...results[index] });
    });
    server.cases.set(review.caseId, detail);
  }
  const runs = server.cases.get(review.caseId)?.runs.slice(-configs.length) ?? [];
  return { mode: body.mode === "saved" ? "saved" : account ? "account" : "synthetic", model: "synthetic-model", fixtureVersion: "synthetic-fixture", usage: "unavailable", results,
    ...(account ? { accountRef: "account_owner", preferenceRevision: 4, capturedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() } : {}),
    review: { caseId: review.caseId, saved: server.save, runIds: server.save ? runs.map((run) => run.id) : [], candidateIds: review.candidates.map((item) => item.id) } };
}

async function route(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://127.0.0.1:4321");
  const body = init?.body ? JSON.parse(init.body as string) as Record<string, unknown> : null;
  if (url.pathname === "/api/dev/briefing-comparison") {
    if (init?.method !== "POST" && url.searchParams.get("view") === "generation") return server.generation();
    if (init?.method !== "POST") return server.account();
    server.posts.push(body!);
    return server.comparison ? server.comparison(body!) : Response.json(compareResponse(body!));
  }
  if (url.pathname === "/api/dev/briefing-reviews") {
    if (init?.method !== "POST") {
      const caseId = url.searchParams.get("caseId");
      if (caseId) return server.cases.has(caseId) ? Response.json({ detail: server.cases.get(caseId) }) : Response.json({ error: "case_not_found" }, { status: 404 });
      return Response.json({ retentionDays: 30, cases: [...server.cases.values()].map((detail) => ({ id: detail.case.id, createdAt: "2026-11-01T12:00:00Z",
        source: detail.case.source, evidenceType: "synthetic", localDate: "2026-11-01", rerunnable: true, runs: detail.runs.length, feedback: detail.feedback.length, proposals: detail.proposals.length })) });
    }
    const detail = server.cases.get(body!.caseId as string)!;
    if (body!.action === "feedback") { const record = { id: `feedback-${detail.feedback.length}`, createdAt: new Date().toISOString(), candidateIds: [null, null], ...body }; detail.feedback.push(record); return Response.json({ feedback: record }); }
    if (body!.action === "delete") { server.cases.delete(body!.caseId as string); return Response.json({ deleted: body!.caseId }); }
    if (body!.action === "packet") return Response.json({ path: `.local/briefing-bench/v1/synthetic/${detail.case.id}/review-packet.md` });
    if (body!.action === "disposition") { detail.dispositions.push({ id: "disposition-0", ...body }); return Response.json({ disposition: body }); }
  }
  throw new Error(`Unexpected request ${url}`);
}

function button(label: string, index = 0) {
  const matches = [...container.querySelectorAll<HTMLButtonElement>("button")].filter((element) => element.textContent?.trim() === label);
  if (!matches[index]) throw new Error(`Missing button: ${label}`);
  return matches[index];
}
const maybeButton = (label: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === label) ?? null;
const output = (side: "A" | "B") => container.querySelector(`[aria-label="Output ${side}"]`)!;
/** Requests other than the one-time generation-options read on mount. */
const calls = () => fetcher.mock.calls.filter(([url]) => !String(url).includes("view=generation"));
const reviewPosts = () => fetcher.mock.calls.filter(([url, init]) => String(url).startsWith("/api/dev/briefing-reviews") && init?.method === "POST").map(([, init]) => JSON.parse(init!.body as string));

function change(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  if (!(element instanceof HTMLSelectElement)) element.dispatchEvent(new Event("change", { bubbles: true }));
}

const waitFor = <T,>(check: () => T) => vi.waitFor(check, { interval: 5 });
const select = (label: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
const input = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const textarea = (label: string) => container.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
const click = (label: string) => act(() => button(label).click());
const set = (element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => act(() => change(element, value));
/** Runs a comparison and waits for candidate B's output. */
async function runComparison() {
  await click("Run new comparison");
  await waitFor(() => expect(output("B").textContent).toContain("Generated candidate"));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  Object.assign(server, { cases: new Map(), results: null, save: true, mode: "synthetic", comparison: null, account: () => Response.json(accountMetadata()), generation: () => Response.json(GENERATION_OPTIONS), posts: [] });
  fetcher = vi.fn<typeof fetch>(route);
  vi.stubGlobal("fetch", fetcher);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() => root.render(<DailyBriefWorkbench />));
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Daily Brief workbench: Compare", () => {
  it("edits configuration, presets, JSON and fixtures without generating, then sends the chosen context and generation", async () => {
    // Opens on Compare and exposes the evaluation matrix without generating on fixture selection.
    expect(button("Compare").getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("Recipe: Daily Brief");
    const fixture = [...container.querySelectorAll("select")].find(element => element.parentElement?.textContent?.startsWith("Synthetic snapshot"))!;
    expect([...fixture.options].map(option => option.value)).toEqual([...BRIEFING_FIXTURE_IDS]);
    for (const id of BRIEFING_FIXTURE_IDS) await set(fixture, id);
    expect(fixture.value).toBe(BRIEFING_FIXTURE_IDS.at(-1));
    expect(button("Rerun candidate on this case").disabled).toBe(true);
    const configurations = [...container.querySelectorAll('details')].filter(element => element.querySelector('summary')?.textContent?.startsWith('Configure '));
    expect(configurations.every(element => !element.open)).toBe(true);
    // Ticket 290: only the server's generation values, defaulting to production.
    for (const index of [1, 2]) {
      expect(container.querySelector(`[aria-label="Generation ${index}"] legend`)?.textContent).toBe("Generation");
      expect([...select(`Model ${index}`).options].map((option) => option.value)).toEqual(GENERATION_OPTIONS.models);
      expect([...select(`Reasoning effort ${index}`).options].map((option) => option.value)).toEqual(GENERATION_OPTIONS.efforts);
      expect([...select(`Prompt ${index}`).options].map((option) => option.value)).toEqual(GENERATION_OPTIONS.promptVariants);
      expect([select(`Model ${index}`).value, select(`Reasoning effort ${index}`).value, select(`Prompt ${index}`).value]).toEqual(["bench-model-prod", "low", "layered"]);
    }

    // Shows the loaded preset and returns to Choose preset after a custom edit.
    const preset = select("Preset 1");
    expect(preset.value).toBe("cadence-default");
    await set(preset, "warm-priorities");
    expect(preset.value).toBe("warm-priorities");
    expect(select("tone 1").value).toBe("warm");
    expect(input("Maximum words 1").value).toBe("80");
    await set(select("tone 1"), "calm");
    expect(preset.value).toBe("");

    // No generation on configuration edits, preset loads or JSON loads.
    await set(select("tone 1"), "warm");
    await set(select("Preset 1"), "cadence-default");
    await click("Edit JSON");
    await click("Load into configuration 1");
    expect(calls()).toHaveLength(0);

    // Invalid imported configuration leaves the current configuration as it was.
    const history = input("History days 1");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await click("Edit JSON");
    await set(textarea("Configuration JSON editor"), JSON.stringify({ version: "1.0", prompt: "arbitrary prompt" }));
    await click("Load into configuration 1");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Invalid configuration JSON");
    expect(history.value).toBe("90");

    // Legacy saved drafts migrate; an unsupported recipe import is refused.
    const { DEFAULT_BRIEFING_CONFIG } = await import("@cadence/core/services/briefing-config");
    const legacy = { ...DEFAULT_BRIEFING_CONFIG, version: "1.0" } as Record<string, unknown>;
    delete legacy.recipe; delete legacy.context; delete legacy.analysis;
    localStorage.setItem("cadence.briefing-workbench.config.v1", JSON.stringify(legacy));
    await click("Load saved draft");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await click("Edit JSON");
    const editor = textarea("Configuration JSON editor");
    expect(JSON.parse(editor.value)).toMatchObject({ version: "1.3", recipe: { id: "daily_brief", version: "1.0" } });
    await set(editor, JSON.stringify({ ...DEFAULT_BRIEFING_CONFIG, recipe: { id: "other_recipe", version: "1.0" } }));
    await click("Load into configuration 1");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Invalid configuration JSON");
    expect(maybeButton("Cancel comparison")).toBeNull();

    // Context controls stay independent; finish times are marked unavailable. The default preset restores the default context.
    await set(select("Preset 1"), "cadence-default");
    const checkbox = (name: string) => input(`${name} 1`);
    await act(async () => { checkbox("Historical completion times").click(); });
    expect(checkbox("Completion history").checked).toBe(false);
    expect(checkbox("Historical average duration").checked).toBe(true);
    await act(() => checkbox("Recorded elapsed durations").click());
    expect(checkbox("Recorded elapsed durations").checked).toBe(true);
    // Ticket 290: each candidate sends its own generation choice.
    await set(select("Model 2"), "bench-model-a");
    await set(select("Reasoning effort 2"), "high");
    await set(select("Prompt 2"), "consolidated");
    expect(calls()).toHaveLength(0);

    await runComparison();
    expect(server.posts).toHaveLength(1);
    expect((server.posts[0]!.configs as { context: unknown }[])[0]!.context).toMatchObject({ includeCompletionHistory: false, includeRecordedElapsedDurations: true, includeHistoricalCompletionTimes: true });
    expect(server.posts[0]!.generation).toEqual([GENERATION_OPTIONS.defaults, { model: "bench-model-a", effort: "high", promptVariant: "consolidated" }]);
  });

  it("shows the server recovery instructions when comparison context is incomplete", async () => {
    server.comparison = () => Response.json({ error: "context_incomplete", recovery: "Open Settings and choose Save timezone." }, { status: 409 });
    await click("Run new comparison");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("context_incomplete. Open Settings and choose Save timezone.");
  });

  it("sends two validated configurations with a saved-review request, then reads the saved case", async () => {
    await runComparison();
    const body = server.posts[0]!;
    expect(Object.keys(body).sort()).toEqual(["configs", "fixtureId", "generation", "review"]);
    // Ticket 290: both candidates default to the production values the server listed.
    expect(body.generation).toEqual([GENERATION_OPTIONS.defaults, GENERATION_OPTIONS.defaults]);
    expect(body.fixtureId).toBe("sparse");
    expect(body.configs).toHaveLength(2);
    const review = body.review as { caseId: string; candidates: Candidate[] };
    expect(review.caseId).toMatch(/^case-[a-z0-9-]+$/);
    expect(review.candidates.map((item) => [item.role, item.label])).toEqual([["baseline", "Baseline"], ["candidate", "Candidate"]]);
    expect(fetcher.mock.calls.some(([url]) => String(url) === `/api/dev/briefing-reviews?source=synthetic&caseId=${review.caseId}`)).toBe(true);
    expect(output("A").textContent).toContain("Generated baseline");
    expect(output("A").querySelector('[aria-label="Reading review"]')?.textContent).toMatch(/\d+ visible words · cap 120/);
    expect(container.textContent).toContain("saved");
  });

  it("renders withheld failures alongside valid bubbles and exposes inspector versions", async () => {
    const inspector = { recipe: { id: "daily_brief", version: "1.0" }, policyVersion: "3.0", configurationRevision: "reviewed-config" };
    server.results = [{ state: "error", error: "advisor_unavailable", validation: "withheld", latencyMs: 1, inspector }, { ...ready("Generated comparison 2"), inspector }];
    await click("Run new comparison");
    await waitFor(() => expect(container.textContent).toContain("withheld; 1 ms"));
    expect(output("A").textContent).toContain("advisor_unavailable");
    expect(output("B").textContent).toContain("Generated comparison 2");
    const inspectors = [...container.querySelectorAll("details")].filter(element => element.querySelector("summary")?.textContent?.includes("versions and planner inspector"));
    expect(inspectors).toHaveLength(2);
    for (const details of inspectors) expect(JSON.parse(details.querySelector("pre")!.textContent!)).toEqual(inspector);
  });

  it("keeps completed results after a configuration edit and marks the changed draft", async () => {
    await runComparison();
    await set(select("tone 2"), "calm");
    expect(output("B").textContent).toContain("Generated candidate");
    expect(output("B").textContent).toContain("the draft has changed since this run");
    expect(output("A").textContent).not.toContain("the draft has changed");
  });

  it("cancels a pending comparison, ignores its late response and reloads runs that finished first", async () => {
    const pending = deferred<Response>();
    server.comparison = (body) => {
      const review = body.review as { caseId: string; candidates: Candidate[] };
      server.results = [ready("Finished before cancel"), ready("unused")];
      compareResponse({ ...body, configs: [(body.configs as unknown[])[0]], review: { ...review, candidates: [review.candidates[0]!] } });
      return pending.promise;
    };
    await click("Run new comparison");
    await click("Cancel comparison");
    await act(() => pending.resolve(Response.json({ results: [ready("Discard cancelled")] })));
    expect(container.textContent).not.toContain("Discard cancelled");
    expect(output("A").textContent).toContain("Finished before cancel");
    expect(container.textContent).toContain("Cancelled. Completed results were kept.");
  });

  it("shows unsaved results as Not saved and does not offer feedback for them", async () => {
    server.save = false;
    await runComparison();
    expect(container.textContent).toContain("Not saved.");
    expect(container.querySelector('textarea[aria-label="Feedback comment"]')).toBeNull();
    const before = output("B").querySelector('[aria-label="Reading review"]')!.textContent;
    server.results = [ready("Short"), ready("A considerably longer alternative to count despite identical timing metadata")];
    await click("Run new comparison");
    expect(output("B").querySelector('[aria-label="Reading review"]')!.textContent).not.toBe(before);
  });

  it("saves anchored prose feedback with the compared runs and an in-output quotation", async () => {
    await runComparison();
    await act(() => [...container.querySelectorAll<HTMLInputElement>('input[name="briefing-preference"]')].find((input) => input.parentElement?.textContent === "Prefer B")!.click());
    await set(textarea("Feedback comment"), "B is clearer, but it repeats itself.");
    const paragraph = [...output("B").querySelectorAll("p")].find((element) => element.textContent?.startsWith("Generated candidate"))!;
    const range = document.createRange(); range.selectNodeContents(paragraph);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    await click("Quote selected text");
    await set(textarea("Replacement wording"), "Say it once.");
    await click("Save feedback");
    await waitFor(() => expect(container.querySelector('[aria-label="Saved feedback"]')?.textContent).toContain("B is clearer, but it repeats itself."));
    const [post] = reviewPosts();
    expect(post).toMatchObject({ source: "synthetic", action: "feedback", runIds: ["run-0", "run-1"], preference: "prefer_b",
      quote: { runId: "run-1", text: expect.stringContaining("Generated candidate") }, replacement: "Say it once." });
    expect(textarea("Feedback comment").value).toBe("");
  });

  it("keeps a feedback draft while switching views", async () => {
    await runComparison();
    await set(textarea("Feedback comment"), "Half-written note");
    await click("Saved reviews");
    await click("Compare");
    expect(textarea("Feedback comment").value).toBe("Half-written note");
  });

  it("keeps feedback attached to its exact run pair and preserves the selected run after saving", async () => {
    const comment = () => textarea("Feedback comment");
    await click("Run new comparison");
    await set(comment(), "About the original candidate");
    await click("Rerun candidate on this case");
    expect(comment().value).toBe("");
    await set(select("Candidate run"), "run-1");
    expect(comment().value).toBe("About the original candidate");
    await click("Save feedback");
    expect(reviewPosts().at(-1).runIds).toEqual(["run-0", "run-1"]);
    expect(select("Candidate run").value).toBe("run-1");
    await set(comment(), "Do not carry to another case");
    await click("Run new comparison");
    expect(comment().value).toBe("");
  });

  it("keeps edits made while feedback is saving", async () => {
    await click("Run new comparison");
    const comment = () => textarea("Feedback comment");
    await set(comment(), "First comment");
    const pending = deferred<Response>();
    fetcher.mockImplementation((input, init) => init?.method === "POST" && String(input).startsWith("/api/dev/briefing-reviews") ? pending.promise : route(input, init));
    await click("Save feedback");
    await set(comment(), "New thought while saving");
    await act(() => pending.resolve(Response.json({})));
    expect(comment().value).toBe("New thought while saving");
  });

  it("keeps an unsaved rerun visible beside its baseline without attaching feedback to an older run", async () => {
    await click("Run new comparison");
    server.save = false;
    server.results = [ready("Unsaved revised candidate")];
    await click("Rerun candidate on this case");
    expect(output("A").textContent).toContain("Generated baseline");
    expect(output("B").textContent).toContain("Unsaved revised candidate");
    expect(container.textContent).toContain("Not saved.");
    expect(container.querySelector('textarea[aria-label="Feedback comment"]')).toBeNull();
  });

  it("creates a new candidate when its rationale changes", async () => {
    await click("Run new comparison");
    const original = (server.posts[0]!.review as { candidates: Candidate[] }).candidates[1]!;
    await set(input("Candidate rationale"), "Clarify the observation");
    await click("Rerun candidate on this case");
    const revised = (server.posts[1]!.review as { candidates: Candidate[] }).candidates[0]!;
    expect(revised.id).not.toBe(original.id);
    expect(revised.rationale).toBe("Clarify the observation");
  });

  it("reruns only the candidate on the open case and keeps the pinned baseline output", async () => {
    await runComparison();
    const caseId = (server.posts[0]!.review as { caseId: string }).caseId;
    await set(input("Candidate name"), "Shorter");
    await set(input("Maximum words 2"), "90");
    await click("Rerun candidate on this case");
    await waitFor(() => expect(output("B").textContent).toContain("Shorter"));
    const rerun = server.posts[1]!;
    expect(rerun).toMatchObject({ mode: "saved", accountRef: null, review: { caseId, candidates: [{ role: "candidate", label: "Shorter" }] } });
    expect(rerun.configs).toHaveLength(1);
    expect(output("A").textContent).toContain("Generated baseline");
    expect(select("Candidate run").options).toHaveLength(2);
    expect(container.querySelector('[aria-label="Output B"]')!.closest("main")!.textContent).toContain("Differences between A and B");
  });

  it("writes a review packet, loads a configuration proposal into B and records a decision", async () => {
    await runComparison();
    const caseId = (server.posts[0]!.review as { caseId: string }).caseId;
    await click("Write review packet");
    await waitFor(() => expect(container.textContent).toContain(`${caseId}/review-packet.md`));
    const { DEFAULT_BRIEFING_CONFIG } = await import("@cadence/core/services/briefing-config");
    server.cases.get(caseId)!.proposals.push({ schemaVersion: 1, kind: "proposal", id: "proposal-0001", caseId, createdAt: "2026-11-01T12:00:00Z", feedbackIds: [],
      interpretedProblem: "The overview repeats the tip.", owner: "configuration", expectedEffect: "One statement.", possibleRegression: "Less context.", rerunCaseIds: [caseId],
      change: { kind: "configuration", label: "Explain once", config: { ...DEFAULT_BRIEFING_CONFIG, length: { maxWords: 90 } }, parentCandidateId: null } });
    await click("Check for proposals");
    await waitFor(() => expect(container.textContent).toContain("The overview repeats the tip."));
    await click("Load into candidate B");
    expect(input("Candidate name").value).toBe("Explain once");
    expect(input("Maximum words 2").value).toBe("90");
    await click("Accept");
    await waitFor(() => expect(reviewPosts().at(-1)).toMatchObject({ action: "disposition", proposalId: "proposal-0001", decision: "accepted" }));
  });

  it("lists saved reviews, reopens one with its feedback after a remount, and deletes after confirmation", async () => {
    await runComparison();
    await set(textarea("Feedback comment"), "Keep this.");
    await click("Save feedback");
    await waitFor(() => expect(container.querySelector('[aria-label="Saved feedback"]')).not.toBeNull());
    await act(() => root.unmount());
    root = createRoot(container);
    await act(() => root.render(<DailyBriefWorkbench />));
    await set(select("tone 2"), "calm");
    await click("Saved reviews");
    await waitFor(() => expect(container.textContent).toContain("1 feedback"));
    await click("Open");
    await waitFor(() => expect(container.querySelector('[aria-label="Saved feedback"]')?.textContent).toContain("Keep this."));
    expect(output("B").textContent).toContain("Generated candidate");
    // Opening a case continues from its saved configurations.
    expect(output("B").textContent).not.toContain("the draft has changed");
    await click("Saved reviews");
    await click("Delete");
    await click("Confirm delete");
    await waitFor(() => expect(container.textContent).toContain("No saved reviews yet."));
    expect(server.cases.size).toBe(0);
  });

  it("stores only validated configuration in browser storage, never output or feedback", async () => {
    await runComparison();
    await click("Save draft");
    expect(localStorage.length).toBe(1);
    const stored = localStorage.getItem("cadence.briefing-workbench.config.v1")!;
    expect(JSON.parse(stored)).toMatchObject({ version: "1.3", recipe: { id: "daily_brief", version: "1.0" }, scope: { historyDays: 90 } });
    expect(stored).not.toMatch(/Generated|FACTS_IN_INSPECTOR|snapshotId|accountRef|caseId/);
  });

});

function accountMetadata(accountRef = "account_owner") {
  return {
    settings: { accountRef, available: true, enabled: true, includeCalendar: false, revision: 4, localDate: "2026-11-01", timezone: "America/New_York" },
    behaviors: [{ ref: "behavior_owned", title: "PRIVATE_ACCOUNT_BEHAVIOR" }],
  };
}
async function selectAccount() {
  server.mode = "account";
  await set(select("Context source"), "account");
}

describe("Daily Brief workbench: My account", () => {
  it("shows reserved monthly travel spend without running a comparison", async () => {
    server.account = () => Response.json({ ...accountMetadata(), travelSpend: { localMonth: "2026-11-01", reservedMicrodollars: 125000 } });
    await selectAccount();
    expect(container.textContent).toContain("Travel usage for 2026-11: US$0.125 reserved at list price (US$5 monthly limit).");
    expect(calls()).toHaveLength(1);
  });

  it("shows account sign-in requirements without generating or persisting anything", async () => {
    server.account = () => Response.json({ error: "unauthenticated" }, { status: 401 });
    await selectAccount();
    expect(calls()).toHaveLength(1); expect(calls()[0]![1]?.method).toBeUndefined();
    expect(container.querySelector('a[href^="/login?next="]')?.textContent).toBe("Sign in to My account");
    expect(button("Run new comparison").disabled).toBe(true); expect(localStorage.length).toBe(0);
  });

  it("explains a rejected development port without suggesting sign-in", async () => {
    server.account = () => Response.json({ error: "access_denied", recovery: "Open this development workbench on localhost port 4321–4330." }, { status: 403 });
    await selectAccount();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("localhost port 4321–4330");
    expect(container.querySelector('a[href^="/login?next="]')).toBeNull();
    expect(button("Run new comparison").disabled).toBe(true);
  });

  it("runs account comparison only on click, binds the expected owner, and saves the review in the account partition", async () => {
    await selectAccount();
    expect(calls()).toHaveLength(1); expect(container.textContent).toContain("PRIVATE_ACCOUNT_BEHAVIOR");
    const calendar = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(input => input.parentElement?.textContent === "Include available Calendar context")!;
    expect(calendar.disabled).toBe(true); expect(calendar.checked).toBe(false);
    expect(button("Save draft").disabled).toBe(true); expect(button("Export configuration").disabled).toBe(true);
    await runComparison();
    expect(server.posts[0]).toMatchObject({ mode: "account", accountRef: "account_owner", preferenceRevision: 4, configs: expect.any(Array), review: { caseId: expect.any(String) } });
    expect(server.posts[0]).not.toHaveProperty("fixtureId");
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith("/api/dev/briefing-reviews?source=account&caseId="))).toBe(true);
    // Saved account reviews survive focus changes and hidden tabs.
    await act(() => window.dispatchEvent(new Event("focus")));
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(output("B").textContent).toContain("Generated candidate");
    expect(localStorage.length).toBe(0);
  });

  it.each(["account", "consent", "unavailable"] as const)("closes the open account case on %s changes", async (reason) => {
    await selectAccount(); await runComparison();
    const metadata = accountMetadata(reason === "account" ? "account_other" : "account_owner");
    if (reason === "consent") { metadata.settings.enabled = false; metadata.settings.revision++; metadata.behaviors = []; }
    server.account = () => reason === "unavailable" ? Response.json({ error: "unauthenticated" }, { status: 401 }) : Response.json(metadata);
    await act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(output("B").textContent).not.toContain("Generated candidate"));
    expect(container.textContent).not.toContain("FACTS_IN_INSPECTOR");
  });

  it("withholds results when the signed-in account changes before delivery", async () => {
    let calls = 0;
    server.account = () => Response.json(accountMetadata(calls++ === 0 ? "account_owner" : "account_other"));
    await selectAccount(); await click("Run new comparison");
    await waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("context_changed"));
    expect(output("B").textContent).not.toContain("Generated candidate");
    expect(container.textContent).not.toContain("PRIVATE_ACCOUNT_BEHAVIOR");
  });

  it.each(["context_changed", "access_denied", "unauthenticated"])("clears previous private results when a new request reports %s", async (error) => {
    await selectAccount();
    await click("Run new comparison");
    await set(textarea("Feedback comment"), "PRIVATE_DRAFT");
    server.comparison = () => Response.json({ error }, { status: 403 });
    await click("Run new comparison");
    expect(output("B").textContent).not.toContain("Generated candidate");
    expect(container.textContent).not.toMatch(/PRIVATE_DRAFT|PRIVATE_ACCOUNT_BEHAVIOR|FACTS_IN_INSPECTOR/);
  });

  it.each(["Save feedback", "Write review packet", "Check for proposals", "Saved reviews"])("clears private results after %s loses authorization", async (action) => {
    await selectAccount();
    await click("Run new comparison");
    await set(textarea("Feedback comment"), "PRIVATE_DRAFT");
    await set(input("Candidate name"), "PRIVATE_NAME");
    fetcher.mockImplementation((input, init) => String(input).startsWith("/api/dev/briefing-reviews")
      ? Promise.resolve(Response.json({ error: "unauthenticated" }, { status: 401 })) : route(input, init));
    await click(action);
    expect(container.textContent).not.toMatch(/Generated candidate|PRIVATE_ACCOUNT_BEHAVIOR|FACTS_IN_INSPECTOR/);
    expect(container.querySelector('textarea[aria-label="Feedback comment"]')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Candidate name"]')?.value).not.toBe("PRIVATE_NAME");
    expect(container.textContent).toContain("unauthenticated");
  });

  it("ignores an account refresh that arrives after a review authorization failure", async () => {
    await selectAccount();
    await click("Run new comparison");
    const pending = deferred<Response>();
    server.account = () => pending.promise;
    await act(() => window.dispatchEvent(new Event("focus")));
    fetcher.mockImplementation((input, init) => String(input).startsWith("/api/dev/briefing-reviews")
      ? Promise.resolve(Response.json({ error: "unauthenticated" }, { status: 401 })) : route(input, init));
    await click("Write review packet");
    await act(() => pending.resolve(Response.json(accountMetadata())));
    expect(container.textContent).not.toMatch(/Generated candidate|PRIVATE_ACCOUNT_BEHAVIOR|FACTS_IN_INSPECTOR/);
    expect(button("Run new comparison").disabled).toBe(true);
  });

  it("aborts a pending account comparison on mode change and ignores its late response", async () => {
    const pending = deferred<Response>();
    server.comparison = () => pending.promise;
    await selectAccount(); await click("Run new comparison");
    const postSignal = fetcher.mock.calls.find(([, init]) => init?.method === "POST")![1]!.signal;
    await set(select("Context source"), "synthetic");
    expect(postSignal?.aborted).toBe(true);
    await act(() => pending.resolve(Response.json({ results: [ready("PRIVATE_LATE"), ready("PRIVATE_LATE")] })));
    expect(container.textContent).not.toContain("PRIVATE_LATE");
    expect(container.textContent).not.toContain("PRIVATE_ACCOUNT_BEHAVIOR");
  });

  it.each(["case", "list"] as const)("ignores late saved-account %s reads after changing source", async (kind) => {
    await selectAccount();
    await click("Run new comparison");
    await click("Saved reviews");
    const pending = deferred<Response>();
    let response!: Response;
    fetcher.mockImplementation(async (input, init) => {
      if (String(input).startsWith("/api/dev/briefing-reviews?source=account")) {
        response = await route(input, init);
        return pending.promise;
      }
      return route(input, init);
    });
    await click(kind === "case" ? "Open" : "Refresh list");
    server.cases.clear();
    await set(select("Context source"), "synthetic");
    await act(() => pending.resolve(response));
    if (kind === "list") expect(container.textContent).not.toContain("2 runs");
    await click("Compare");
    expect(output("B").textContent).not.toContain("Generated candidate");
  });
});

describe("Daily Brief workbench: Generation (Ticket 290)", () => {
  it("shows model, effort, prompt, token usage and the failure reason in each result column", async () => {
    server.results = [
      { ...ready("Generated baseline"), model: "bench-model-prod", effort: "low", promptVariant: "layered", promptRevision: "rev-layered",
        usage: [{ call: "brief", inputTokens: 100, cachedInputTokens: 20, outputTokens: 30, reasoningTokens: 10 }] },
      { state: "error" as const, error: "advisor_unavailable", reason: "validation_word_limit", inspector: {}, latencyMs: 1, validation: "withheld",
        model: "bench-model-a", effort: "high", promptVariant: "consolidated", promptRevision: "rev-consolidated", usage: [] },
    ] as unknown as Result[];
    await click("Run new comparison");
    await waitFor(() => expect(container.querySelector('[aria-label="Generation B"]')).not.toBeNull());
    const a = container.querySelector('[aria-label="Generation A"]')!.textContent!;
    const b = container.querySelector('[aria-label="Generation B"]')!.textContent!;
    expect(a).toContain("Model bench-model-prod · Reasoning effort low · Prompt Layered (production) (revision rev-layered)");
    expect(a).toContain("1 model call · input tokens 100 (cached 20) · output tokens 30 (reasoning 10)");
    expect(a).not.toContain("Failure");
    expect(b).toContain("Model bench-model-a · Reasoning effort high · Prompt Consolidated (revision rev-consolidated)");
    expect(b).toContain("No model call reported token usage.");
    expect(b).toContain("Failure: advisor_unavailable · reason validation_word_limit");
    expect(container.textContent).toContain("Generation differs between A and B: reasoning effort low → high; prompt layered → consolidated.");
  });

  it("marks the run stale when a generation choice changes, and reruns it as a new candidate", async () => {
    await runComparison();
    expect(output("B").textContent).not.toContain("the draft has changed");
    const original = (server.posts[0]!.review as { candidates: Candidate[] }).candidates[1]!;
    await set(select("Reasoning effort 2"), "medium");
    expect(output("B").textContent).toContain("the draft has changed since this run");
    expect(output("A").textContent).not.toContain("the draft has changed");
    await click("Rerun candidate on this case");
    await waitFor(() => expect(server.posts).toHaveLength(2));
    const rerun = server.posts[1]!;
    expect(rerun.generation).toEqual([{ ...GENERATION_OPTIONS.defaults, effort: "medium" }]);
    expect((rerun.review as { candidates: Candidate[] }).candidates[0]!.id).not.toBe(original.id);
  });

  it("sends no generation and says so when the server cannot list the values", async () => {
    await act(() => root.unmount());
    server.generation = () => Response.json({ error: "access_denied" }, { status: 403 });
    root = createRoot(container);
    await act(() => root.render(<DailyBriefWorkbench />));
    await waitFor(() => expect(container.textContent).toContain("Generation choices unavailable (access_denied). Runs use the production model, effort and prompt."));
    expect(container.querySelector('select[aria-label="Model 1"]')).toBeNull();
    await click("Run new comparison");
    await waitFor(() => expect(server.posts).toHaveLength(1));
    expect(server.posts[0]).not.toHaveProperty("generation");
  });
});
