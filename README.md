# agent-coercion-layer

When you swap models in a production agent, the model usually still works. The *shape* of its
output is what shifts: one model fences its JSON, one wraps the object in a sentence, one hands
you the object as a string, one truncates a tool call at a nullable field. A coercion layer
absorbs those differences so a model change does not turn into an outage. Every serious OSS
agent stack ships one (Hermes, vLLM tool parsers, LiteLLM, and friends).

This repo does two things:

1. **Measures what actually differs** across models, with the framework's repair layer turned
   **off**, so you see raw behavior (`npm run eval`).
2. **Ships a small, transparent coercion layer** that recovers the common breakages and reports
   every repair it makes (`npm run coerce`).

## 1. The comparison

Same task, same code, run across an open model and a frontier baseline. Repair off
(`experimental_repairToolCall` off, `maxRetries: 0`), so the result is the model, not the
framework patching for it.

| Group | What it measures | Variants |
|-------|------------------|----------|
| tool call | Emit a valid structured tool call | `nullable` / `optional` caption, `enum`, `nested object` |
| structured output | Return a schema-valid object | `simple` schema, `complex` schema (each model on its working transport) |

The `nullable` vs `optional` pair changes exactly one field modifier. That single switch is the
experiment: on some models a `.nullable()` field truncates the whole tool call, and flipping it
to `.optional()` fixes it.

```bash
cp .env.example .env   # add your OpenRouter key
npm install
npm run eval           # SAMPLES=5 npm run eval  for more signal
```

Output is a comparison table plus a raw JSON log under `results/`.

## 2. The safety net

A coercion layer (`src/coerce.ts`) that takes raw model output and recovers a clean object,
listing every repair so nothing happens silently.

```bash
npm run coerce
```

It recovers code fences, surrounding prose, stringified objects, and trailing commas. It does
**not** recover a truncated or incomplete object, because the data is not there. That one you
prevent at the schema level (`optional` instead of `nullable`), not at parse time. Prevent the
failures you can; coerce the rest.

## Notes

- Models and the run date are pinned in `src/models.ts`. Update both when you publish; model
  behavior changes over time, and that is the whole point.
- The comparison runs with no repair layer, so it reflects raw model behavior.
- Built on the Vercel AI SDK and OpenRouter. One key, every model.

## License

MIT
