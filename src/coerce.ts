/**
 * A small, transparent coercion layer — the clean-room cousin of what OSS agent
 * stacks (Hermes, vLLM tool parsers, LiteLLM, ...) ship by default.
 *
 * When you swap models in a production agent, their output shapes differ in small
 * ways: one fences its JSON in ```blocks```, one wraps the object in a sentence,
 * one hands you the object as a string. This layer absorbs those differences so a
 * model change does not turn into an outage.
 *
 * Design choice: it is NOT silent. Every repair it makes is returned in `repairs`,
 * so you can log them and stay aware of what your models are doing — a safety net
 * you can see through.
 *
 * What it fixes: structural shape problems (code fences, surrounding prose, a
 * stringified object, trailing commas). What it does NOT fix: a truncated /
 * incomplete object — the data simply is not there. You prevent that one at the
 * schema level (optional instead of nullable), not at parse time.
 */
export interface CoerceResult {
  ok: boolean;
  value: unknown;
  /** Every transformation applied, in order. Empty means the input was already clean. */
  repairs: string[];
  error?: string;
}

function tryParse(s: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch {
    return { ok: false };
  }
}

export function coerceToObject(raw: string): CoerceResult {
  const repairs: string[] = [];
  let text = raw.trim();

  // 1. Strip a markdown code fence: ```json ... ``` or ``` ... ```
  const fence = text.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fence?.[1]) {
    text = fence[1].trim();
    repairs.push("stripped code fence");
  }

  // 2. Parse, escalating repairs only as needed. Parse-first matters: a
  //    stringified object ("\"{...}\"") parses cleanly to a string here, and the
  //    unwrap in step 3 handles it. Reaching for the braces first would mangle it.
  let value: unknown;
  const direct = tryParse(text);
  if (direct.ok) {
    value = direct.value;
  } else {
    // 2a. Pull the object span out of surrounding prose ("Sure! {...} hope that helps").
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    const span = start !== -1 && end > start ? text.slice(start, end + 1) : text;
    // 2b. Parse the span, then the span with trailing commas removed.
    const spanParse = tryParse(span);
    const clean = spanParse.ok ? spanParse : tryParse(span.replace(/,\s*([}\]])/g, "$1"));
    if (!clean.ok) {
      return {
        ok: false,
        value: null,
        repairs,
        error: "could not parse object (often a truncated/incomplete call; prevent it at the schema level)",
      };
    }
    if (span !== text) repairs.push("extracted JSON from surrounding text");
    if (!spanParse.ok) repairs.push("removed trailing commas");
    value = clean.value;
  }

  // 3. Unwrap a stringified object: the model returned "\"{...}\"" instead of {...}.
  if (typeof value === "string") {
    const inner = tryParse(value);
    if (inner.ok && typeof inner.value === "object" && inner.value !== null) {
      repairs.push("unwrapped stringified object");
      value = inner.value;
    }
  }

  return { ok: true, value, repairs };
}
