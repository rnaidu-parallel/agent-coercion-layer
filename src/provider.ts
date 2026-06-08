import { createOpenAI } from "@ai-sdk/openai";

/**
 * OpenRouter speaks the OpenAI-compatible chat-completions API, so we drive it
 * with `@ai-sdk/openai` pointed at OpenRouter's base URL — the same Vercel AI
 * SDK surface as a native OpenAI client. One key, every model.
 */
let client: ReturnType<typeof createOpenAI> | null = null;

function openrouter() {
  if (client) return client;
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error(
      "OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key.",
    );
  }
  client = createOpenAI({ baseURL: "https://openrouter.ai/api/v1", apiKey });
  return client;
}

/**
 * Resolve a chat-model handle for an OpenRouter model id.
 *
 * `structuredOutputs: false` keeps tool-mode and json-mode portable across
 * providers. The AI SDK auto-enables OpenAI strict mode for some ids, which
 * stamps `"strict": true` onto every tool schema — and OpenAI's strict mode
 * 400s on any optional/nullable field. We test exactly those fields, so we
 * disable it. Harmless for non-OpenAI routes.
 */
export function model(id: string) {
  return openrouter().chat(id, { structuredOutputs: false });
}
