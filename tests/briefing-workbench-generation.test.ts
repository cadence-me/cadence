import { mkdtemp, readFile, rm, writeFile, mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { validateAdvisorDayContext } from "@cadence/core/services/advisor-day-context";
import { BRIEFING_PRESETS, DEFAULT_BRIEFING_CONFIG } from "@cadence/core/services/briefing-config";
import type { BriefingConfig } from "@cadence/core/types/briefing-config";
import fixture from "./fixtures/advisor-day-context.valid.json";
import { createBriefingBenchStore, type BenchCandidate, type BenchRun, type BriefingBenchStore, BRIEFING_BENCH_RETENTION_DAYS, type BenchCase } from "@/lib/services/briefing-bench-store";
import { generateDailyBrief, type DailyBriefGenerator } from "@/lib/services/daily-brief-consumer";
import { composeDailyBriefInstructions, dailyBriefPromptRevision, DAILY_BRIEF_PROMPT_REVISION } from "@/lib/services/daily-brief-instructions";
import { DAILY_BRIEF_MODEL, DAILY_BRIEF_REASONING_EFFORT, DAILY_BRIEF_REASONING_EFFORTS, generateDailyBriefWithModel, generateDurationEstimatesWithModel } from "@/lib/services/daily-brief-model";
import { OPENAI_ENV, responsesReply } from "./helpers/model-responses";
import { writeBriefingReview, writeReviewPacket } from "@/lib/services/briefing-review.service";

describe("briefing-workbench-generation", () => {
  // Ticket 290: workbench-only model, reasoning effort and prompt variant. Model IDs here are fake.
  // No provider is called: generators are injected or `fetch` is stubbed.
  const origin = "http://127.0.0.1:4321";
  const CASE = "case-0000-generation";
  const advice = { text: "Your walk is at noon.", occurrenceRefs: [], suggestions: [] };
  const completed = (text = JSON.stringify(advice)) => responsesReply(text);
  const candidate = (id: string, role: "baseline" | "candidate") => ({ id, label: role, role, parentCandidateId: null, proposalId: null, rationale: "" });
  const review = (caseId = CASE, ids = ["cand-baseline-0290", "cand-candidate-0290"]) => ({ caseId, candidates: ids.map((id, index) => candidate(id, index ? "candidate" : "baseline")) });
  const post = (url: string, body: unknown) => new Request(`${origin}${url}`, { method: "POST", body: JSON.stringify(body),
    headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json" } });
  const preset = (version: "1.1" | "1.2") => structuredClone(BRIEFING_PRESETS.find((item) => item.config.recipe.version === version)!.config) as BriefingConfig;
  const lanesOff = (config: BriefingConfig): BriefingConfig => ({ ...config, analysis: { ...config.analysis, lanes: [], maxTips: 0 },
    context: { ...config.context, duration: { ...config.context.duration, includeDescriptionEstimate: false } } });

  let root: string;
  let store: BriefingBenchStore;
  beforeEach(async () => {
    vi.resetModules(); Reflect.deleteProperty(globalThis, Symbol.for("cadence.briefingBenchBudget"));
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("CADENCE_BRIEFING_BENCH_MODELS", " openai/gpt-5.6-terra,not a model!,bench-model-b ,gpt-5.6-terra");
    root = await mkdtemp(path.join(tmpdir(), "briefing-generation-"));
    store = createBriefingBenchStore(root);
  });
  afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

  const service = () => import("@/lib/services/briefing-workbench.service");
  const compare = async (body: Record<string, unknown>, generate?: DailyBriefGenerator) => {
    const { runBriefingComparison } = await service();
    return runBriefingComparison(post("/api/dev/briefing-comparison", body), generate, store);
  };

  describe("OpenAI adapter overrides", () => {
    const input = { instructions: "Instructions", facts: "Synthetic facts", signal: new AbortController().signal };
    const capture = () => {
      const bodies: string[] = [];
      const fetcher = async (_url: RequestInfo | URL, init?: RequestInit) => { bodies.push(init!.body as string); return Response.json(completed(JSON.stringify({ estimates: [] }))); };
      return { bodies, fetcher };
    };

    it("lists the documented reasoning efforts and keeps the production effort", () => {
      expect(DAILY_BRIEF_REASONING_EFFORTS).toEqual(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
      expect(DAILY_BRIEF_REASONING_EFFORT).toBe("low");
    });

    it("sends the production body without overrides and changes only model and effort with them", async () => {
      const { bodies, fetcher } = capture();
      const run = (extra = {}) => generateDailyBriefWithModel(input, { env: OPENAI_ENV, fetch: fetcher as typeof fetch, ...extra }).catch(() => undefined);
      await run();
      await run({ model: "openai/gpt-5.6-terra", effort: "high" });
      await run({ effort: "medium" });
      const [base, both, effortOnly] = bodies.map((body) => JSON.parse(body));
      expect([`openai/${base.model}`, base.reasoning]).toEqual([DAILY_BRIEF_MODEL, { effort: "low" }]);
      expect(both).toEqual({ ...base, model: "gpt-5.6-terra", reasoning: { effort: "high" } });
      expect(Object.keys(both)).toEqual(Object.keys(base));
      expect(effortOnly).toEqual({ ...base, reasoning: { effort: "medium" } });
    });

    it("keeps the production model and effort for the duration-estimate call", async () => {
      const { bodies, fetcher } = capture();
      await generateDurationEstimatesWithModel(input, { env: OPENAI_ENV, fetch: fetcher as typeof fetch });
      expect(JSON.parse(bodies[0]!)).toMatchObject({ model: DAILY_BRIEF_MODEL.replace("openai/", ""), reasoning: { effort: "low" } });
    });
  });

  describe("consumer prompt variants", () => {
    const context = validateAdvisorDayContext(fixture);
    const now = () => Temporal.Instant.from(context.capturedAt);
    const instructionsFor = async (config: BriefingConfig, promptVariant?: string) => {
      let sent = "";
      let route: string | null = null;
      await generateDailyBrief(context, { config, now, signal: new AbortController().signal, ...(promptVariant ? { promptVariant: promptVariant as "layered" } : {}),
        onPrepared: ({ prepared }) => { route = prepared.plan.route; },
        generate: async (value) => { sent = value.instructions; return advice; } }).catch(() => undefined);
      return { sent, route: route! };
    };

    it("sends the layered text by default and for \"layered\", and the consolidated text for \"consolidated\"", async () => {
      const config = lanesOff(preset("1.1"));
      const omitted = await instructionsFor(config);
      const layered = await instructionsFor(config, "layered");
      const consolidated = await instructionsFor(config, "consolidated");
      const flags = { config, route: omitted.route as "recap", analysis: false, connectorSources: false, travel: false };
      expect(layered.sent).toBe(omitted.sent);
      expect(omitted.sent).toBe(composeDailyBriefInstructions("layered", flags));
      expect(consolidated.sent).toBe(composeDailyBriefInstructions("consolidated", flags));
      expect(consolidated.sent).not.toBe(omitted.sent);
    });

    it("rejects an unknown variant before any model call", async () => {
      const generate = vi.fn<DailyBriefGenerator>();
      await expect(generateDailyBrief(context, { now, signal: new AbortController().signal, generate, promptVariant: "freeform" as "layered" }))
        .rejects.toMatchObject({ code: "invalid_request" });
      expect(generate).not.toHaveBeenCalled();
    });
  });

  describe("workbench generation options", () => {
    it("allows DAILY_BRIEF_MODEL plus valid environment IDs, and serves them only in development", async () => {
      const { briefingGenerationOptions, readBriefingGenerationOptions } = await service();
      const options = briefingGenerationOptions();
      // Phase 1B: gateway model strings; a bare ID is an OpenAI model and duplicates collapse.
      expect(options.models).toEqual([DAILY_BRIEF_MODEL, "openai/gpt-5.6-terra", "openai/bench-model-b"]);
      expect(options.efforts).toEqual(DAILY_BRIEF_REASONING_EFFORTS);
      expect(options.promptVariants).toEqual(["layered", "consolidated"]);
      expect(options.defaults).toEqual({ model: DAILY_BRIEF_MODEL, effort: "low", promptVariant: "layered" });
      expect(briefingGenerationOptions({}).models).toEqual([DAILY_BRIEF_MODEL]);
      expect(briefingGenerationOptions({ CADENCE_BRIEFING_BENCH_MODELS: `${"a".repeat(65)},ok:model-1.2_x` }).models).toEqual([DAILY_BRIEF_MODEL, "openai/ok:model-1.2_x"]);
      const get = () => new Request(`${origin}/api/dev/briefing-comparison?view=generation`, { headers: { "sec-fetch-site": "same-origin" } });
      const response = readBriefingGenerationOptions(get());
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(JSON.parse(JSON.stringify(options)));
      vi.stubEnv("NODE_ENV", "production");
      expect(readBriefingGenerationOptions(get()).status).toBe(404);
    });

    it.each([
      ["an unknown key", [{ temperature: 1 }, {}]],
      ["an unlisted model", [{}, { model: "bench-model-z" }]],
      ["an unlisted effort", [{}, { effort: "extreme" }]],
      ["an unknown variant", [{}, { promptVariant: "freeform" }]],
      ["a non-string value", [{}, { model: null }]],
      ["a non-object item", [{}, "bench-model-a"]],
      ["a length that does not match configs", [{}]],
      ["a non-array", { model: "bench-model-a" }],
    ])("rejects %s with invalid_request before any model call", async (_label, generation) => {
      const generate = vi.fn<DailyBriefGenerator>();
      const response = await compare({ fixtureId: "sparse", configs: [DEFAULT_BRIEFING_CONFIG, DEFAULT_BRIEFING_CONFIG], generation }, generate);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
      expect(generate).not.toHaveBeenCalled();
    });

    it("keeps a request without generation as today and records the production values", async () => {
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue(advice);
      const response = await compare({ fixtureId: "sparse", configs: [DEFAULT_BRIEFING_CONFIG, DEFAULT_BRIEFING_CONFIG], review: review() }, generate);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(generate.mock.calls.every(([input]) => Object.keys(input).sort().join() === "facts,instructions,onUsage,signal")).toBe(true);
      expect(generate.mock.calls[0]![0].instructions).toBe(generate.mock.calls[1]![0].instructions);
      const production = { model: DAILY_BRIEF_MODEL, effort: "low", promptVariant: "layered", promptRevision: DAILY_BRIEF_PROMPT_REVISION };
      expect(body).toMatchObject({ model: DAILY_BRIEF_MODEL, promptRevision: DAILY_BRIEF_PROMPT_REVISION });
      for (const result of body.results) expect(result).toMatchObject(production);
      const detail = await store.readCase("synthetic", CASE);
      for (const run of detail.runs) expect(run).toMatchObject(production);
      for (const item of detail.candidates) expect(item.generation).toEqual({ model: DAILY_BRIEF_MODEL, effort: "low", promptVariant: "layered" });
    });

    it("sends each candidate's model, effort and prompt to the provider and records what each run used", async () => {
      vi.stubEnv("OPENAI_API_KEY", "synthetic-key");
      const bodies: Record<string, unknown>[] = [];
      vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toBe("https://api.openai.com/v1/responses");
        bodies.push(JSON.parse(init!.body as string));
        return Response.json(completed());
      }));
      const config = lanesOff(preset("1.1"));
      const response = await compare({ fixtureId: "sparse", configs: [config, config], review: review(),
        generation: [{}, { model: "openai/gpt-5.6-terra", effort: "high", promptVariant: "consolidated" }] });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toMatchObject({ model: DAILY_BRIEF_MODEL.replace("openai/", ""), reasoning: { effort: "low" } });
      expect(bodies[1]).toMatchObject({ model: "gpt-5.6-terra", reasoning: { effort: "high" } });
      const instructions = (body: Record<string, unknown>) => (body.input as { role: string; content: string }[]).find((item) => item.role === "developer")!.content;
      expect(instructions(bodies[1]!)).not.toBe(instructions(bodies[0]!));
      expect(instructions(bodies[1]!)).toContain("Route:");
      expect(instructions(bodies[1]!)).not.toContain("Recipe 1.1 rules");
      const consolidated = { model: "openai/gpt-5.6-terra", effort: "high", promptVariant: "consolidated", promptRevision: dailyBriefPromptRevision("consolidated") };
      expect(body.results[0]).toMatchObject({ model: DAILY_BRIEF_MODEL, effort: "low", promptVariant: "layered", promptRevision: DAILY_BRIEF_PROMPT_REVISION });
      expect(body.results[1]).toMatchObject(consolidated);
      const detail = await store.readCase("synthetic", CASE);
      expect(detail.runs[1]).toMatchObject(consolidated);
      expect(detail.candidates[1]!.generation).toEqual({ model: "openai/gpt-5.6-terra", effort: "high", promptVariant: "consolidated" });
    });

    it("records the layered text for a recipe the consolidated variant does not rewrite", async () => {
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue(advice);
      const response = await compare({ fixtureId: "sparse", configs: [DEFAULT_BRIEFING_CONFIG, DEFAULT_BRIEFING_CONFIG], review: review(),
        generation: [{}, { promptVariant: "consolidated" }] }, generate);
      const body = await response.json();
      expect(generate.mock.calls[1]![0].instructions).toBe(generate.mock.calls[0]![0].instructions);
      expect(body.results[1]).toMatchObject({ promptVariant: "layered", promptRevision: DAILY_BRIEF_PROMPT_REVISION });
      // The candidate keeps the requested choice; the run records the text actually sent.
      expect((await store.readCase("synthetic", CASE)).candidates[1]!.generation).toMatchObject({ promptVariant: "consolidated" });
    });

    it("treats generation as candidate identity", async () => {
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue(advice);
      const ids = ["cand-baseline-0290", "cand-candidate-0290"];
      await compare({ fixtureId: "sparse", configs: [DEFAULT_BRIEFING_CONFIG, DEFAULT_BRIEFING_CONFIG], review: review(CASE, ids), generation: [{}, { effort: "medium" }] }, generate);
      const rerun = (generation?: unknown[]) => compare({ mode: "saved", accountRef: null, configs: [DEFAULT_BRIEFING_CONFIG],
        review: { caseId: CASE, candidates: [candidate(ids[1]!, "candidate")] }, ...(generation ? { generation } : {}) }, generate);
      expect((await rerun([{ effort: "medium" }])).status).toBe(200);
      expect(await (await rerun([{ effort: "high" }])).json()).toEqual({ error: "invalid_request" });
      expect(await (await rerun()).json()).toEqual({ error: "invalid_request" });
      // A new candidate ID carries the new choice.
      const fresh = await compare({ mode: "saved", accountRef: null, configs: [DEFAULT_BRIEFING_CONFIG], generation: [{ effort: "high" }],
        review: { caseId: CASE, candidates: [candidate("cand-candidate-0291", "candidate")] } }, generate);
      expect(fresh.status).toBe(200);
      expect((await store.readCase("synthetic", CASE)).candidates.map((item) => item.generation?.effort)).toEqual(["low", "medium", "high"]);
    });

    it("loads and reruns a case saved before Ticket 290, then prints generation in the packet and report", async () => {
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue(advice);
      const ids = ["cand-baseline-0290", "cand-candidate-0290"];
      await compare({ fixtureId: "sparse", configs: [DEFAULT_BRIEFING_CONFIG, DEFAULT_BRIEFING_CONFIG], review: review(CASE, ids) }, generate);
      // Strip every Ticket 290 field, as an older workbench saved them.
      const dir = store.caseDir("synthetic", CASE);
      const strip = async (file: string, fields: string[]) => {
        const lines = (await readFile(path.join(dir, file), "utf8")).trim().split("\n").map((line) => {
          const record = JSON.parse(line);
          for (const field of fields) delete record[field];
          return JSON.stringify(record);
        });
        await writeFile(path.join(dir, file), `${lines.join("\n")}\n`);
      };
      await strip("candidates.jsonl", ["generation"]);
      await strip("runs.jsonl", ["effort", "promptVariant"]);
      const before = await store.readCase("synthetic", CASE);
      expect(before.candidates.every((item: BenchCandidate) => item.generation === undefined)).toBe(true);
      expect(before.runs.every((item: BenchRun) => item.effort === undefined)).toBe(true);
      // An old candidate matches the production values, with or without an explicit generation.
      for (const generation of [undefined, [{}], [{ model: DAILY_BRIEF_MODEL, effort: "low", promptVariant: "layered" }]]) {
        const response = await compare({ mode: "saved", accountRef: null, configs: [DEFAULT_BRIEFING_CONFIG], ...(generation ? { generation } : {}),
          review: { caseId: CASE, candidates: [candidate(ids[1]!, "candidate")] } }, generate);
        expect(response.status).toBe(200);
      }
      // A different choice on the old candidate ID is a different candidate.
      expect((await compare({ mode: "saved", accountRef: null, configs: [DEFAULT_BRIEFING_CONFIG], generation: [{ model: "bench-model-b" }],
        review: { caseId: CASE, candidates: [candidate(ids[1]!, "candidate")] } }, generate)).status).toBe(400);
      await compare({ mode: "saved", accountRef: null, configs: [DEFAULT_BRIEFING_CONFIG], generation: [{ model: "bench-model-b", promptVariant: "consolidated" }],
        review: { caseId: CASE, candidates: [candidate("cand-candidate-0292", "candidate")] } }, generate);

      const { writeBriefingReview } = await import("@/lib/services/briefing-review.service");
      expect((await writeBriefingReview(post("/api/dev/briefing-reviews", { source: "synthetic", action: "packet", caseId: CASE }), store)).status).toBe(200);
      const packet = await readFile(path.join(dir, "review-packet.md"), "utf8");
      expect(packet).toContain("- Generation: not recorded (saved before Ticket 290; it used the production model, effort and layered prompt)");
      expect(packet).toContain("- Generation: model openai/bench-model-b; reasoning effort low; prompt consolidated");
      expect(packet).toContain('- `generation.model`: "' + DAILY_BRIEF_MODEL + '" → "openai/bench-model-b"');
      expect(packet).toContain('- `generation.promptVariant`: "layered" → "consolidated"');
      expect(packet).toContain("- No configuration or generation differences.");
      expect(packet).toContain(`- Generation: model ${DAILY_BRIEF_MODEL}; reasoning effort not recorded; prompt variant not recorded; prompt revision \`${DAILY_BRIEF_PROMPT_REVISION}\``);
      expect(packet).toContain(`- Generation: model openai/bench-model-b; reasoning effort low; prompt variant layered; prompt revision \`${DAILY_BRIEF_PROMPT_REVISION}\``);

      expect((await writeBriefingReview(post("/api/dev/briefing-reviews", { source: "synthetic", action: "sequence_report", caseId: CASE, caseIds: [CASE] }), store)).status).toBe(200);
      const report = await readFile(path.join(dir, "sequence-report.md"), "utf8");
      expect(report).toContain("Generation · baseline · baseline: not recorded (saved before Ticket 290; it used the production model, effort and layered prompt).");
      expect(report).toContain(`Generation · candidate · candidate: model openai/bench-model-b; reasoning effort low; prompt consolidated. Differences from baseline: generation.model ${DAILY_BRIEF_MODEL} → openai/bench-model-b; generation.promptVariant layered → consolidated.`);
      expect(report).toContain("Differences from baseline: none.");
      expect(report).toContain(`model: ${DAILY_BRIEF_MODEL}; effort: not recorded; prompt variant: not recorded; prompt: ${DAILY_BRIEF_PROMPT_REVISION};`);
      expect(report).toContain(`model: openai/bench-model-b; effort: low; prompt variant: layered; prompt: ${DAILY_BRIEF_PROMPT_REVISION};`);
    });
  });
});

describe("briefing-bench-review", () => {
  const origin = "http://127.0.0.1:4321";
  const CASE = "case-0000-synthetic";
  const BASE = "cand-baseline-0001";
  const NEXT = "cand-candidate-0001";
  const text = "Your walk overlaps a fixed commitment at noon.";

  function config(tone: BriefingConfig["tone"] = "calm"): BriefingConfig {
    return structuredClone({ ...DEFAULT_BRIEFING_CONFIG, tone });
  }
  const candidate = (id: string, role: "baseline" | "candidate", extra: Partial<{ parentCandidateId: string | null; rationale: string }> = {}) =>
    ({ id, label: role === "baseline" ? "Current default" : "Warmer", role, parentCandidateId: null, proposalId: null, rationale: "", ...extra });

  function post(url: string, body: unknown, signal?: AbortSignal) {
    return new Request(`${origin}${url}`, { method: "POST", signal, body: JSON.stringify(body),
      headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json" } });
  }
  function get(url: string) {
    return new Request(`${origin}${url}`, { headers: { "sec-fetch-site": "same-origin" } });
  }

  let root: string;
  let store: BriefingBenchStore;
  beforeEach(async () => {
    vi.resetModules(); Reflect.deleteProperty(globalThis, Symbol.for("cadence.briefingBenchBudget"));
    vi.stubEnv("NODE_ENV", "development");
    root = await mkdtemp(path.join(tmpdir(), "briefing-bench-"));
    store = createBriefingBenchStore(root);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  async function services() {
    const workbench = await import("@/lib/services/briefing-workbench.service");
    const review = await import("@/lib/services/briefing-review.service");
    return { compare: workbench.runBriefingComparison, read: review.readBriefingReviews, write: review.writeBriefingReview };
  }

  it("writes a local sequence report with evidence, full text, failures and exact feedback", async () => {
    const { compare, write } = await services();
    const response = await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
      review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }),
    vi.fn<DailyBriefGenerator>().mockResolvedValueOnce({ text, occurrenceRefs: [], suggestions: [] }).mockResolvedValueOnce({ invalid: true }), store);
    expect(response.status).toBe(200);
    const runs = (await store.readCase("synthetic", CASE)).runs;
    await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "feedback", caseId: CASE,
      runIds: runs.map(run => run.id), preference: "prefer_a", comment: "A explains today's conflict. B has no usable output.", quote: null, replacement: null }), store);
    const report = await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "sequence_report", caseId: CASE, caseIds: [CASE] }), store);
    expect(report.status).toBe(200);
    const saved = await readFile(path.join(store.caseDir("synthetic", CASE), "sequence-report.md"), "utf8");
    expect(saved).toContain("synthetic");
    expect(saved).toContain(text);
    expect(saved).toContain("failed/withheld: 1");
    expect(saved).toContain("A explains today's conflict. B has no usable output.");
    expect(saved).toContain('"prefer_a":1');
    expect(saved).toContain("No promotion or acceptance is inferred.");
  });

  describe("saved briefing reviews", () => {
    it("saves the case, both candidates and every run, then returns them after a reload", async () => {
      const { compare, read } = await services();
      const generate = vi.fn<DailyBriefGenerator>()
        .mockResolvedValueOnce({ text, occurrenceRefs: [], suggestions: [] })
        .mockResolvedValueOnce({ not: "valid" });
      const response = await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store);
      const body = await response.json();
      expect(response.status).toBe(200);
      expect(body.review).toMatchObject({ caseId: CASE, saved: true, candidateIds: [BASE, NEXT] });
      expect(body.review.runIds).toHaveLength(2);

      const detail = (await (await read(get(`/api/dev/briefing-reviews?source=synthetic&caseId=${CASE}`), store)).json()).detail;
      expect(detail.case).toMatchObject({ id: CASE, evidenceType: "synthetic", rerunnable: true, source: { mode: "synthetic", fixtureId: "sparse" } });
      expect(detail.candidates.map((item: { id: string; role: string }) => [item.id, item.role])).toEqual([[BASE, "baseline"], [NEXT, "candidate"]]);
      // Failures are saved too, so evaluation sees withheld output.
      expect(detail.runs.map((run: { state: string; candidateId: string }) => [run.candidateId, run.state])).toEqual([[BASE, "ready"], [NEXT, "error"]]);
      expect(detail.runs[0]).toMatchObject({ briefing: { text }, promptRevision: expect.stringMatching(/^[0-9a-f]{16}$/), model: expect.any(String) });

      const list = await (await read(get("/api/dev/briefing-reviews?source=synthetic"), store)).json();
      expect(list).toMatchObject({ retentionDays: BRIEFING_BENCH_RETENTION_DAYS, cases: [{ id: CASE, runs: 2, feedback: 0, rerunnable: true }] });
      const mode = (await stat(path.join(root, "synthetic", CASE, "runs.jsonl"))).mode & 0o777;
      expect(mode).toBe(0o600);
      expect((await stat(path.join(root, "synthetic", CASE))).mode & 0o777).toBe(0o700);
    });

    it("anchors prose feedback to runs, rejects quotations that are not in the output, and writes a review packet", async () => {
      const { compare, read, write } = await services();
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue({ text, occurrenceRefs: [], suggestions: [] });
      const body = await (await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store)).json();
      const [runA, runB] = body.review.runIds;
      const comment = "B is clearer, but it still tells me the same thing twice. Keep the observation; explain it once.";
      const bad = await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "feedback", caseId: CASE, runIds: [runA, runB],
        preference: "prefer_b", comment, quote: { runId: runB, text: "words the model never wrote" }, replacement: null }), store);
      expect(bad.status).toBe(400);
      const saved = await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "feedback", caseId: CASE, runIds: [runA, runB],
        preference: "prefer_b", comment, quote: { runId: runB, text: "overlaps a fixed commitment" }, replacement: "Your walk overlaps the noon meeting." }), store);
      expect(saved.status).toBe(200);
      expect((await saved.json()).feedback).toMatchObject({ runIds: [runA, runB], candidateIds: [BASE, NEXT], comment, quote: { runId: runB } });

      const packet = await (await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "packet", caseId: CASE }), store)).json();
      const markdown = await readFile(path.join(root, "synthetic", CASE, "review-packet.md"), "utf8");
      expect(packet.proposalDirectory).toContain(path.join(CASE, "proposals"));
      expect(markdown).toContain(comment);
      expect(markdown).toContain("> Your walk overlaps the noon meeting.");
      expect(markdown).toContain("`tone`: \"calm\" → \"warm\"");
      expect(markdown).toContain(`Run \`${runB}\` — Warmer`);

      // An agent writes a proposal; the workbench validates and lists it, and records the owner's decision.
      const proposal = { schemaVersion: 1, kind: "proposal", id: "proposal-0001", caseId: CASE, createdAt: new Date().toISOString(),
        feedbackIds: [], interpretedProblem: "The overview repeats the tip.", owner: "configuration",
        change: { kind: "configuration", label: "Warmer, shorter", config: { ...config("warm"), length: { maxWords: 90 } }, parentCandidateId: NEXT },
        expectedEffect: "One statement of the observation.", possibleRegression: "Could drop the evidence line context.", rerunCaseIds: [CASE] };
      await writeFile(path.join(root, "synthetic", CASE, "proposals", "proposal-0001.json"), JSON.stringify(proposal));
      await writeFile(path.join(root, "synthetic", CASE, "proposals", "broken.json"), "{ not json");
      const detail = (await (await read(get(`/api/dev/briefing-reviews?source=synthetic&caseId=${CASE}`), store)).json()).detail;
      expect(detail.proposals.map((item: { id: string }) => item.id)).toEqual(["proposal-0001"]);
      expect(detail.invalidProposals).toEqual(["broken.json"]);
      expect((await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "disposition", caseId: CASE, proposalId: "proposal-0001", decision: "needs_correction", comment: "" }), store)).status).toBe(400);
      expect((await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "disposition", caseId: CASE, proposalId: "proposal-0001", decision: "accepted", comment: "" }), store)).status).toBe(200);
    });

    it("reruns only the candidate on the same saved case and clock, keeping the baseline run", async () => {
      const { compare, read } = await services();
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue({ text, occurrenceRefs: [], suggestions: [] });
      await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store);
      const first = JSON.parse(generate.mock.calls[0]![0].facts);
      const NEXT2 = "cand-candidate-0002";
      const rerun = await compare(post("/api/dev/briefing-comparison", { mode: "saved", accountRef: null, configs: [config("matter_of_fact")],
        review: { caseId: CASE, candidates: [candidate(NEXT2, "candidate", { parentCandidateId: NEXT, rationale: "Less warmth" })] } }), generate, store);
      expect(rerun.status).toBe(200);
      expect((await rerun.json()).review).toMatchObject({ saved: true, candidateIds: [NEXT2] });
      expect(JSON.parse(generate.mock.calls[2]![0].facts).context).toEqual(first.context);
      const detail = (await (await read(get(`/api/dev/briefing-reviews?source=synthetic&caseId=${CASE}`), store)).json()).detail;
      expect(detail.runs.map((run: { candidateId: string }) => run.candidateId)).toEqual([BASE, NEXT, NEXT2]);
      expect(detail.candidates.at(-1)).toMatchObject({ id: NEXT2, parentCandidateId: NEXT, rationale: "Less warmth" });

      // Reusing a candidate ID with a different configuration is refused.
      const conflict = await compare(post("/api/dev/briefing-comparison", { mode: "saved", accountRef: null, configs: [config("warm")],
        review: { caseId: CASE, candidates: [candidate(NEXT2, "candidate")] } }), generate, store);
      expect(conflict.status).toBe(400);
    });

    it("rejects reused candidate IDs whose proposal lineage or labels changed", async () => {
      const { compare } = await services();
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue({ text, occurrenceRefs: [], suggestions: [] });
      await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store);
      for (const changed of [{ proposalId: "proposal-0001" }, { parentCandidateId: BASE }, { rationale: "A new interpretation" }, { label: "New name" }, { role: "baseline" }]) {
        const response = await compare(post("/api/dev/briefing-comparison", { mode: "saved", accountRef: null, configs: [config("warm")],
          review: { caseId: CASE, candidates: [{ ...candidate(NEXT, "candidate"), ...changed }] } }), generate, store);
        expect((await response.json()).error).toBe("invalid_request");
      }
      expect(generate).toHaveBeenCalledTimes(2);
    });

    it("lists malformed configuration proposals by filename instead of accepting them", async () => {
      const { compare, read, write } = await services();
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue({ text, occurrenceRefs: [], suggestions: [] });
      await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store);
      await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "packet", caseId: CASE }), store);
      const proposal = { schemaVersion: 1, kind: "proposal", id: "proposal-0001", caseId: CASE, createdAt: new Date().toISOString(),
        feedbackIds: [], interpretedProblem: "Reduce repetition.", owner: "configuration",
        change: { kind: "configuration", label: "Candidate", config: {}, parentCandidateId: NEXT },
        expectedEffect: "Shorter output.", possibleRegression: "Lost context.", rerunCaseIds: [CASE] };
      for (const [name, value] of [["incomplete.json", {}], ["array.json", []]] as const) {
        await writeFile(path.join(root, "synthetic", CASE, "proposals", name), JSON.stringify({ ...proposal, change: { ...proposal.change, config: value } }));
      }
      const detail = (await (await read(get(`/api/dev/briefing-reviews?source=synthetic&caseId=${CASE}`), store)).json()).detail;
      expect(detail.proposals).toEqual([]);
      expect(detail.invalidProposals).toEqual(["array.json", "incomplete.json"]);
    });

    it("refuses feedback writes after expiry without requiring a list or detail read", async () => {
      const { compare, write } = await services();
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue({ text, occurrenceRefs: [], suggestions: [] });
      const body = await (await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store)).json();
      const file = path.join(root, "synthetic", CASE, "case.json");
      const record = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify({ ...record, createdAt: new Date(Date.now() - BRIEFING_BENCH_RETENTION_DAYS * 86_400_000).toISOString() }));
      const response = await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "feedback", caseId: CASE,
        runIds: body.review.runIds, preference: null, comment: "Keep this feedback.", quote: null, replacement: null }), store);
      expect(response.status).toBe(404);
      await expect(stat(path.join(root, "synthetic", CASE))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("reports saved-record read failures instead of returning empty records", async () => {
      const { compare, read } = await services();
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue({ text, occurrenceRefs: [], suggestions: [] });
      await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store);
      await mkdir(path.join(root, "synthetic", CASE, "feedback.jsonl"));
      expect((await read(get(`/api/dev/briefing-reviews?source=synthetic&caseId=${CASE}`), store)).status).toBe(500);
      expect((await read(get("/api/dev/briefing-reviews?source=synthetic"), store)).status).toBe(500);
    });

    it("records a cancelled run and keeps earlier completed runs when the request is aborted", async () => {
      const { compare, read } = await services();
      const controller = new AbortController();
      const generate = vi.fn<DailyBriefGenerator>()
        .mockResolvedValueOnce({ text, occurrenceRefs: [], suggestions: [] })
        .mockImplementationOnce(() => { controller.abort(); return new Promise(() => undefined); });
      const response = await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }, controller.signal), generate, store);
      expect(response.status).toBe(200);
      const partial = await response.json();
      expect(partial.results.map((result: { state: string }) => result.state)).toEqual(["ready", "cancelled"]);
      const detail = (await (await read(get(`/api/dev/briefing-reviews?source=synthetic&caseId=${CASE}`), store)).json()).detail;
      expect(detail.runs.map((run: { state: string }) => run.state)).toEqual(["ready", "cancelled"]);
    });

    it("returns results marked not saved when storage fails", async () => {
      const { compare } = await services();
      const broken = { ...store, createCase: vi.fn().mockRejectedValue(new Error("disk full")) } as BriefingBenchStore;
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue({ text, occurrenceRefs: [], suggestions: [] });
      const body = await (await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, broken)).json();
      expect(body.results.map((item: { state: string }) => item.state)).toEqual(["ready", "ready"]);
      expect(body.review).toMatchObject({ saved: false, runIds: [] });
    });

    it("deletes a case, prunes expired cases, and rejects path-like case IDs", async () => {
      const { compare, read, write } = await services();
      const generate = vi.fn<DailyBriefGenerator>().mockResolvedValue({ text, occurrenceRefs: [], suggestions: [] });
      await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: CASE, candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store);
      expect((await read(get("/api/dev/briefing-reviews?source=synthetic&caseId=..%2F..%2Fetc"), store)).status).toBe(400);
      expect(await store.pruneExpired("synthetic", new Date(Date.now() + (BRIEFING_BENCH_RETENTION_DAYS - 1) * 86_400_000))).toEqual([]);
      expect((await write(post("/api/dev/briefing-reviews", { source: "synthetic", action: "delete", caseId: CASE }), store)).status).toBe(200);
      expect((await read(get(`/api/dev/briefing-reviews?source=synthetic&caseId=${CASE}`), store)).status).toBe(404);

      await compare(post("/api/dev/briefing-comparison", { fixtureId: "sparse", configs: [config(), config("warm")],
        review: { caseId: "case-0000-expiring", candidates: [candidate(BASE, "baseline"), candidate(NEXT, "candidate")] } }), generate, store);
      expect(await store.pruneExpired("synthetic", new Date(Date.now() + (BRIEFING_BENCH_RETENTION_DAYS + 1) * 86_400_000))).toEqual(["case-0000-expiring"]);
    });

    it("refuses review routes outside development and from other origins", async () => {
      const { read, write } = await services();
      expect((await write(new Request(`${origin}/api/dev/briefing-reviews`, { method: "POST", body: "{}",
        headers: { origin: "https://example.com", "sec-fetch-site": "cross-site", "content-type": "application/json" } }), store)).status).toBe(403);
      vi.stubEnv("NODE_ENV", "production");
      expect((await read(get("/api/dev/briefing-reviews?source=synthetic"), store)).status).toBe(404);
    });
  });

  describe("duration estimate reviews", () => {
    const caseId = "case-estimate-0001";
    const runId = "run-estimate-0001";
    beforeEach(async () => {
      const now = new Date().toISOString();
      await store.createCase("synthetic", {
        schemaVersion: 1, kind: "case", id: caseId, createdAt: now,
        source: { mode: "synthetic", fixtureId: "missing_duration", fixtureVersion: "1", analysisFixtureId: null, analysisFixtureVersion: "1" },
        evidenceType: "synthetic", localDate: "2026-11-01", timezone: "America/New_York", capturedAt: now,
        expiresAt: new Date(Date.now() + 60_000).toISOString(), capture: {
          historyDays: [], includeCalendar: false, calendarDisclosed: false, includeRecordedElapsedDurations: false,
          includeHistoricalCompletionTimes: false, analysis: false, includeReminders: false, remindersDisclosed: false,
          includeNotes: false, notesDisclosed: false,
        }, behaviorTitles: [],
      } satisfies BenchCase);
      await store.append("synthetic", caseId, "runs", {
        schemaVersion: 1, kind: "run", id: runId, caseId, candidateId: "cand-estimate-0001", attemptId: "attempt-1", createdAt: now,
        state: "error", error: "advisor_unavailable", validation: "withheld", latencyMs: 1, model: "test-model", promptRevision: "prompt",
        configurationRevision: "config", pipelineVersion: "pipeline", inspector: { durationEstimates: {
          state: "ready", items: [{ behaviorRef: "behavior_fixture", title: "Walk", description: "A loop around the park." }],
          estimates: [{ behaviorRef: "behavior_fixture", minutes: 25, basis: "inferred" }],
        } },
      });
    });
    const review = (body: Record<string, unknown>) => writeBriefingReview(post("/api/dev/briefing-reviews",
      { source: "synthetic", action: "estimate_review", caseId, runId, behaviorRef: "behavior_fixture", actualMinutes: 40, comment: "", ...body }), createBriefingBenchStore(root));

    it("records the owner's typical length beside the run's estimate and lists it in the packet", async () => {
      const response = await review({ comment: "Includes the walk to the park." });
      expect(response.status).toBe(200);
      const detail = await createBriefingBenchStore(root).readCase("synthetic", caseId);
      expect(detail.estimateReviews).toEqual([expect.objectContaining({ runId, behaviorRef: "behavior_fixture", estimatedMinutes: 25, basis: "inferred", actualMinutes: 40 })]);
      await writeReviewPacket(createBriefingBenchStore(root), "synthetic", caseId);
      const packet = await readFile(path.join(root, "synthetic", caseId, "review-packet.md"), "utf8");
      expect(packet).toContain("## Duration estimate reviews");
      expect(packet).toContain(`| \`${runId}\` | Walk | 25 | inferred | 40 | Includes the walk to the park. |`);
    });

    it("rejects unknown Behaviors, out-of-range lengths and empty reviews", async () => {
      expect((await review({ behaviorRef: "behavior_other" })).status).toBe(400);
      expect((await review({ actualMinutes: 0 })).status).toBe(400);
      expect((await review({ actualMinutes: 481 })).status).toBe(400);
      expect((await review({ actualMinutes: null, comment: "" })).status).toBe(400);
      expect((await review({ extra: true })).status).toBe(400);
      expect((await review({ actualMinutes: null, comment: "Varies a lot." })).status).toBe(200);
    });
  });
});
