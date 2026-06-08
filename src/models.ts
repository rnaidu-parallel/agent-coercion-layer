export interface ModelSpec {
  /** Short label for the comparison table. */
  label: string;
  /** OpenRouter model id (slug). Pin these + the run date when you publish. */
  id: string;
}

/**
 * The head-to-head. One open model vs one frontier baseline, kept tiny on
 * purpose. Add rows here to widen the field (Qwen, DeepSeek, GLM, Kimi, GPT,
 * Gemini are all on OpenRouter).
 */
export const MODELS: ModelSpec[] = [
  { label: "MiMo", id: "xiaomi/mimo-v2.5" },
  { label: "Claude Sonnet", id: "anthropic/claude-sonnet-4.6" },
];
