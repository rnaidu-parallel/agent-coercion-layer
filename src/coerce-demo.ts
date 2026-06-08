import { coerceToObject } from "./coerce";

// Canonical broken shapes a model swap can throw at you. Each is a real failure
// pattern documented across OSS agent stacks. The layer recovers all of them
// except the truncated one — that you prevent with schema design, not parsing.
const CASES: { label: string; raw: string }[] = [
  { label: "clean object", raw: '{"city":"Lisbon","days":5}' },
  { label: "fenced ```json", raw: '```json\n{"city":"Lisbon","days":5}\n```' },
  { label: "wrapped in prose", raw: 'Sure! Here you go:\n{"city":"Lisbon","days":5}\nHope that helps.' },
  { label: "stringified object", raw: JSON.stringify('{"city":"Lisbon","days":5}') },
  { label: "trailing commas", raw: '{"city":"Lisbon","days":5,}' },
  { label: "truncated (incomplete)", raw: '{"city":"Lisbon","days":' },
];

console.log("\ncoercion layer — what it recovers, and what it can't\n");
for (const c of CASES) {
  const r = coerceToObject(c.raw);
  const tag = r.ok ? "recovered" : "needs prevention";
  console.log(`• ${c.label}`);
  console.log(`    in:      ${c.raw.replace(/\n/g, "\\n")}`);
  console.log(`    ${r.ok ? "out" : "err"}:     ${r.ok ? JSON.stringify(r.value) : r.error}`);
  console.log(`    repairs: ${r.repairs.length ? r.repairs.join(", ") : "none"}  [${tag}]\n`);
}
