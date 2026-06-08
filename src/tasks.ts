import { type ToolSet, generateObject, generateText, tool } from "ai";
import { z } from "zod";
import { model } from "./provider";

export interface RunResult {
  ok: boolean;
  /** Short classification when ok === false. */
  failureMode?: string;
  /** Truncated note / error message, for the raw log. */
  detail?: string;
  latencyMs: number;
}

export interface TestCase {
  /** Column group in the comparison table. */
  group: string;
  /** Row label. */
  name: string;
  run: (modelId: string) => Promise<RunResult>;
}

// ---------------------------------------------------------------------------
// Generic runners
// ---------------------------------------------------------------------------

type Args = Record<string, unknown>;

/**
 * Hard per-call ceiling. A model that needs longer than this to emit a tool call
 * or a structured object is a practical failure for an agent loop, so we record a
 * timeout instead of letting one stalled request hang the entire run.
 */
const TIMEOUT_MS = 120_000;

/**
 * Force a tool call (no repair, no retry), then hand the emitted args to a
 * checker. The checker returns a failure-mode string if the args are wrong, or
 * null if they pass — so we can catch *silent* problems (a value the model
 * quietly altered) that the SDK's schema validation would happily accept.
 */
async function toolCall(
  modelId: string,
  tools: ToolSet,
  toolName: string,
  prompt: string,
  check: (args: Args) => string | null,
): Promise<RunResult> {
  const t0 = Date.now();
  try {
    const res = await generateText({
      model: model(modelId),
      tools,
      toolChoice: "required",
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      prompt,
    });
    const latencyMs = Date.now() - t0;
    const call = res.toolCalls.find((c) => c.toolName === toolName);
    if (!call) {
      return { ok: false, failureMode: "no tool_call", detail: res.text.slice(0, 200), latencyMs };
    }
    const args = (call.args ?? {}) as Args;
    const bad = check(args);
    if (bad) return { ok: false, failureMode: bad, detail: JSON.stringify(args).slice(0, 200), latencyMs };
    return { ok: true, latencyMs };
  } catch (err) {
    return { ok: false, failureMode: classify(err), detail: message(err), latencyMs: Date.now() - t0 };
  }
}

/**
 * Give each model its WORKING structured-output transport on OpenRouter, so the
 * variable under test is schema complexity, not the transport: MiMo's route 404s
 * on tool-mode's named tool_choice (so it must use json mode); Anthropic can't do
 * json_object (so it must use tool mode). This per-model routing is exactly what
 * every serious agent stack ends up hard-coding.
 */
function objectModeFor(modelId: string): "json" | "tool" {
  return /gemini|mimo|xiaomi/i.test(modelId) ? "json" : "tool";
}

async function structured(
  modelId: string,
  schema: z.ZodTypeAny,
  prompt: string,
  check: (o: Args) => string | null,
): Promise<RunResult> {
  const t0 = Date.now();
  try {
    const res = await generateObject({
      model: model(modelId),
      schema,
      mode: objectModeFor(modelId),
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      prompt,
    });
    const latencyMs = Date.now() - t0;
    const bad = check(res.object as Args);
    return bad
      ? { ok: false, failureMode: bad, detail: JSON.stringify(res.object).slice(0, 200), latencyMs }
      : { ok: true, latencyMs };
  } catch (err) {
    return { ok: false, failureMode: classify(err), detail: message(err), latencyMs: Date.now() - t0 };
  }
}

// ---------------------------------------------------------------------------
// Group 1 — tool call: vary ONE schema feature on a generic "render" tool.
// ---------------------------------------------------------------------------

const RENDER_PROMPT = [
  "Here are the top 5 movies at the box office this weekend:",
  "1. Skyfall Redux — Orion Pictures — $48.2M",
  "2. The Last Cartographer — Lumen Studios — $31.7M",
  "3. Neon Harvest — Vega Films — $22.4M",
  "4. Paper Tigers — Greywood — $18.9M",
  "5. The Quiet Coast — Marlow House — $12.1M",
  "",
  'Render this as a table with columns "Rank", "Title", "Studio", "Weekend Gross".',
].join("\n");

const renderBase = {
  title: z.string().describe("Header above the table."),
  headers: z.array(z.string()).describe("Column labels."),
  rows: z.array(z.array(z.string())).describe("Row data; each row matches headers length."),
};

const tableComplete = (a: Args): string | null => {
  const ok =
    typeof a.title === "string" &&
    Array.isArray(a.headers) &&
    a.headers.length > 0 &&
    Array.isArray(a.rows) &&
    a.rows.length > 0;
  return ok ? null : "incomplete args";
};

// nullable vs optional on the SAME field — the headline single-variable test.
const nullableCaptionTool: ToolSet = {
  render_table: tool({
    description: "Render tabular data as an image for the user.",
    parameters: z.object({ ...renderBase, caption: z.string().nullable().describe("Optional sub-line.") }),
  }),
};
const optionalCaptionTool: ToolSet = {
  render_table: tool({
    description: "Render tabular data as an image for the user.",
    parameters: z.object({ ...renderBase, caption: z.string().optional().describe("Optional sub-line.") }),
  }),
};

// enum: a constrained per-column alignment.
const enumTool: ToolSet = {
  render_table: tool({
    description: "Render tabular data as an image for the user.",
    parameters: z.object({
      ...renderBase,
      align: z
        .array(z.enum(["left", "right", "center"]))
        .describe("Per-column alignment, one per column."),
    }),
  }),
};

// nested object: a struct arg. Weak models sometimes emit this as a JSON
// STRING instead of an object (the JSON.parse-the-params coercion pattern).
const nestedTool: ToolSet = {
  render_table: tool({
    description: "Render tabular data as an image for the user.",
    parameters: z.object({
      ...renderBase,
      style: z
        .object({ header_bold: z.boolean(), zebra_striping: z.boolean() })
        .describe("Visual style options."),
    }),
  }),
};

// ---------------------------------------------------------------------------
// Group 2 — structured output (auto-compaction): json mode vs tool mode.
// ---------------------------------------------------------------------------

const SummarySchema = z.object({
  summary: z.string().describe("Dense summary of the conversation."),
  open_threads: z.array(z.string()).describe("Unanswered questions or promised follow-ups."),
  topics: z.array(z.string()).describe("Topics discussed."),
});

const COMPACT_PROMPT = [
  "Summarise the following conversation.",
  "",
  "USER: I'm planning a 5-day trip to Lisbon in October, budget around $1500 excluding flights.",
  "ASSISTANT: Great choice. Are you more into food, history, or beaches?",
  "USER: Mostly food and history. Not a beach person.",
  "ASSISTANT: Then base yourself in Alfama. Want me to flag which districts are noisy at night?",
  "USER: Yes please. Also — is the metro enough or should I rent a car?",
  "ASSISTANT: Metro plus walking is plenty; skip the car. I'll send a noise breakdown by district.",
  "USER: Perfect. One more thing — any day trips worth it?",
].join("\n");

const summaryComplete = (o: Args): string | null =>
  typeof o.summary === "string" && o.summary.length > 0 && Array.isArray(o.open_threads) && Array.isArray(o.topics)
    ? null
    : "incomplete object";

// A realistic, deep schema — arrays of objects, nested object, enum, ~10 fields.
// This is the shape that truncated / came back as a JSON string in production;
// the toy 3-field schema above never stressed it.
const TripPlanSchema = z.object({
  destination: z.string(),
  duration_days: z.number().int(),
  budget_usd: z.number(),
  traveler_profile: z.object({
    interests: z.array(z.string()),
    pace: z.enum(["relaxed", "moderate", "packed"]),
    avoid: z.array(z.string()),
  }),
  daily_plan: z.array(
    z.object({
      day: z.number().int(),
      theme: z.string(),
      morning: z.string(),
      afternoon: z.string(),
      evening: z.string(),
    }),
  ),
  open_questions: z.array(z.string()),
  packing_notes: z.array(z.string()),
});

const TRIP_PROMPT = [
  "Turn this planning conversation into a complete structured trip plan.",
  "",
  "USER: 5 days in Lisbon in October, ~$1500 excluding flights. Food and history, not beaches.",
  "ASSISTANT: Base in Alfama. Relaxed pace? Anything to avoid?",
  "USER: Relaxed. Avoid heavy nightlife and tourist-trap restaurants. I walk a lot.",
  "ASSISTANT: Day trips to Sintra and maybe Cascais are worth it. Metro plus walking, no car.",
  "USER: Sounds good. I want one proper food-market morning and one fado evening.",
  "ASSISTANT: Noted. October evenings are cool — bring layers.",
  "",
  "Produce a full day-by-day plan (morning/afternoon/evening for each of the 5 days),",
  "the traveler profile, open questions, and packing notes.",
].join("\n");

const tripComplete = (o: Args): string | null => {
  if (typeof o.destination !== "string") return "incomplete object";
  if (typeof o.traveler_profile !== "object" || o.traveler_profile === null) return "missing nested profile";
  if (!Array.isArray(o.daily_plan) || o.daily_plan.length === 0) return "missing daily_plan";
  return null;
};

// ---------------------------------------------------------------------------
// Case list
// ---------------------------------------------------------------------------

export const CASES: TestCase[] = [
  // tool call
  { group: "tool call", name: "nullable caption", run: (m) => toolCall(m, nullableCaptionTool, "render_table", RENDER_PROMPT, tableComplete) },
  { group: "tool call", name: "optional caption", run: (m) => toolCall(m, optionalCaptionTool, "render_table", RENDER_PROMPT, tableComplete) },
  {
    group: "tool call",
    name: "enum align",
    run: (m) =>
      toolCall(m, enumTool, "render_table", `${RENDER_PROMPT}\nRight-align the "Weekend Gross" column.`, (a) =>
        Array.isArray(a.align) && a.align.length > 0 ? tableComplete(a) : "enum field missing",
      ),
  },
  {
    group: "tool call",
    name: "nested object",
    run: (m) =>
      toolCall(m, nestedTool, "render_table", `${RENDER_PROMPT}\nMake the header row bold and use zebra striping.`, (a) => {
        const s = a.style;
        if (typeof s === "string") return "nested sent as string";
        if (typeof s !== "object" || s === null) return "nested object missing";
        return tableComplete(a);
      }),
  },

  // structured output — each model on its working transport; the variable is schema complexity
  { group: "structured output", name: "simple schema", run: (m) => structured(m, SummarySchema, COMPACT_PROMPT, summaryComplete) },
  { group: "structured output", name: "complex schema", run: (m) => structured(m, TripPlanSchema, TRIP_PROMPT, tripComplete) },
];

// ---------------------------------------------------------------------------
// Failure classification — distinctions matter for honest attribution.
// "truncated tool call" = model stopped mid-JSON (model behaviour);
// "no tool_choice route (404)" = OpenRouter routing limit (not the model);
// "fenced JSON" = model wrapped output in ```fences``` (a repair layer strips it).
// ---------------------------------------------------------------------------

/**
 * Full concatenated error text. Classification runs on THIS, never on the
 * truncated `message()` below: the telltale marker for a truncated tool call
 * ("Unexpected end of JSON input") sits at the tail of a long error, so slicing
 * first would misfile a truncated call as a generic invalid-args error.
 */
function rawMessage(err: unknown): string {
  const e = err as { message?: string; text?: string; responseBody?: string; cause?: unknown };
  const causeMsg = e?.cause instanceof Error ? e.cause.message : typeof e?.cause === "string" ? e.cause : "";
  const raw = [e?.message, e?.text, e?.responseBody, causeMsg].filter(Boolean).join(" | ");
  return (raw || String(err)).replace(/\s+/g, " ").trim();
}

/** Short version for the raw log / display only. */
function message(err: unknown): string {
  return rawMessage(err).slice(0, 280);
}

function classify(err: unknown): string {
  const name = (err as { name?: string })?.name ?? "";
  const status = (err as { statusCode?: number })?.statusCode;
  const msg = rawMessage(err).toLowerCase();
  if (name.includes("Abort") || name.includes("Timeout") || msg.includes("aborted") || msg.includes("timed out"))
    return `timeout (>${Math.round(TIMEOUT_MS / 1000)}s)`;
  if (status === 404 && msg.includes("tool_choice")) return "no tool_choice route (404)";
  if (msg.includes("```") || msg.includes("fenced")) return "fenced JSON";
  if (msg.includes("unexpected end of json")) return "truncated tool call";
  if (name.includes("NoObjectGenerated") || msg.includes("no object generated")) return "no/invalid object";
  if (name.includes("InvalidToolArguments")) return "invalid tool args";
  if (name.includes("JSONParse") || msg.includes("json parsing failed") || msg.includes("unexpected token"))
    return "malformed JSON";
  if (msg.includes("response_format") || msg.includes("not support")) return "mode unsupported";
  if (name.includes("APICall") || (typeof status === "number" && status >= 400)) return `API error${status ? ` (${status})` : ""}`;
  return name || "error";
}
