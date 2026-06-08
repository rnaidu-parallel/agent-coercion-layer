import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { MODELS } from "./models";
import { CASES, type RunResult } from "./tasks";

const SAMPLES = Math.max(1, Number(process.env.SAMPLES ?? 3));

interface Variant {
  task: string;
  variant: string;
  run: (modelId: string) => Promise<RunResult>;
}

const VARIANTS: Variant[] = CASES.map((c) => ({ task: c.group, variant: c.name, run: c.run }));

interface Cell {
  ok: number;
  n: number;
  modes: Record<string, number>;
  /** One representative error message per failure mode (for the raw log). */
  samples: Record<string, string>;
  avgMs: number;
}

async function runCell(run: (m: string) => Promise<RunResult>, modelId: string): Promise<Cell> {
  let ok = 0;
  let totalMs = 0;
  const modes: Record<string, number> = {};
  const samples: Record<string, string> = {};
  for (let i = 0; i < SAMPLES; i++) {
    const r = await run(modelId);
    totalMs += r.latencyMs;
    if (r.ok) ok++;
    else {
      const mode = r.failureMode ?? "error";
      modes[mode] = (modes[mode] ?? 0) + 1;
      if (!samples[mode] && r.detail) samples[mode] = r.detail;
    }
  }
  return { ok, n: SAMPLES, modes, samples, avgMs: Math.round(totalMs / SAMPLES) };
}

function fmtCell(c: Cell): string {
  const mark = c.ok === c.n ? "✓" : c.ok === 0 ? "✗" : "~";
  const top = Object.entries(c.modes).sort((a, b) => b[1] - a[1])[0];
  const note = top ? ` (${top[0]})` : "";
  return `${c.ok}/${c.n} ${mark}${note}`;
}

function pad(s: string, w: number): string {
  return s + " ".repeat(Math.max(0, w - [...s].length));
}

async function main() {
  const runDate = new Date().toISOString();
  console.log(`\nagent-coercion-layer · ${SAMPLES} sample(s)/cell · ${runDate}`);
  console.log("models: " + MODELS.map((m) => `${m.label} = ${m.id}`).join("  |  ") + "\n");

  const grid: { task: string; variant: string; cells: Record<string, Cell> }[] = [];

  for (const v of VARIANTS) {
    const cells: Record<string, Cell> = {};
    for (const m of MODELS) {
      process.stdout.write(`running ${v.task} / ${v.variant} on ${m.label} … `);
      const cell = await runCell(v.run, m.id);
      cells[m.label] = cell;
      console.log(fmtCell(cell));
    }
    grid.push({ task: v.task, variant: v.variant, cells });
  }

  // Aligned comparison table.
  const taskW = Math.max(4, ...VARIANTS.map((v) => v.task.length));
  const varW = Math.max(7, ...VARIANTS.map((v) => v.variant.length));
  const colW = Math.max(16, ...MODELS.map((m) => m.label.length));

  const header =
    pad("Task", taskW) + "  " + pad("Variant", varW) + "  " + MODELS.map((m) => pad(m.label, colW)).join("  ");
  console.log("\n" + header);
  console.log("-".repeat(header.length));
  for (const row of grid) {
    console.log(
      pad(row.task, taskW) +
        "  " +
        pad(row.variant, varW) +
        "  " +
        MODELS.map((m) => pad(fmtCell(row.cells[m.label]!), colW)).join("  "),
    );
  }
  console.log("\n✓ all samples passed   ~ partial   ✗ all failed (dominant failure mode in parens)\n");

  // One representative error line per failing (model, variant, mode), so model
  // failures can be told apart from transport/route limits without re-running.
  const lines: string[] = [];
  for (const row of grid) {
    for (const m of MODELS) {
      const cell = row.cells[m.label]!;
      for (const [mode, sample] of Object.entries(cell.samples)) {
        lines.push(`• ${m.label} / ${row.variant} — ${mode}\n    ${sample}`);
      }
    }
  }
  if (lines.length) console.log("why cells failed:\n" + lines.join("\n") + "\n");

  // Raw log so a chart/table can regenerate without re-running the eval.
  mkdirSync("results", { recursive: true });
  const file = `results/${runDate.slice(0, 19).replace(/[:T]/g, "-")}.json`;
  writeFileSync(file, JSON.stringify({ runDate, samples: SAMPLES, models: MODELS, grid }, null, 2));
  console.log(`raw results → ${file}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
