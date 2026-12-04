#!/usr/bin/env node
/**
 * Calibration harness for the Claude Code filter (4.4.2, 4.4.3).
 *
 * The bar cannot be guessed at — it has to be set against a real corpus. Run this on the machine
 * that does the work before trusting any threshold:
 *
 *   node eval/calibrate-cc.mjs
 *
 * REWRITTEN 4 DECEMBER 2026, AND THE OLD VERSION IS WORTH KNOWING ABOUT.
 *
 * It imported `assess` and `DECISION_MARKERS` by name and then **re-implemented the gate conditions
 * inline** — `turns >= 4`, `userMessages.length >= 3`, "any reflective language" — rather than
 * asking the scorer what it had decided. So it held a second copy of the filter, and nothing runs
 * this file in `npm test`. Had the exports merely been renamed, it would have gone on printing a
 * confident, well-formatted funnel describing a selector that no longer existed. They were deleted
 * instead, so it failed at import and had to be rewritten. That was the intended outcome.
 *
 * It also tabled thresholds `[6, 9, 12, 15, 18, 21, 25]`, which were points on the old score's
 * scale. A table of numbers from a scale that no longer exists is worse than no table: every row
 * reads as a measurement.
 *
 * WHAT IT TABLES NOW: the decision actually being made. The local filter no longer judges whether a
 * session is interesting — it measures whether there is enough of Josh's own prose to be worth a
 * model reading it, and the server decides the rest against his `audience` section. So the question
 * is not "where is the interestingness threshold" but "how many sessions a week should the server
 * get to read", which is `READ_PER_WEEK` and costs one cheap model call each.
 */

import fsSync from "node:fs";

import {
  findSessions,
  pickBar,
  projectsDir,
  READ_PER_WEEK,
  readSession,
  substance,
} from "../cc-agent/index.mjs";

const dir = projectsDir();
if (!fsSync.existsSync(dir)) {
  console.log(`No Claude Code sessions at ${dir}. Nothing to calibrate against.`);
  process.exit(0);
}

const files = findSessions(dir);

// How long this corpus actually covers. The weekly rate used to be hard-coded at ~160 sessions a
// week, which is roughly right for Josh and wrong for anyone else — on the machine this was first
// run on it overstated every rate sixteenfold. A calibration harness that reports a confident wrong
// number is worse than one that reports nothing.
const times = files.map((f) => fsSync.statSync(f).mtimeMs).sort((a, b) => a - b);
const spanWeeks = times.length > 1
  ? Math.max((times[times.length - 1] - times[0]) / (7 * 86_400_000), 1 / 7)
  : 1;
const perWeek = files.length / spanWeeks;

console.log(`\n  Corpus: ${files.length} sessions over ${spanWeeks.toFixed(1)} weeks ` +
  `(${perWeek.toFixed(0)} a week)\n`);

const scored = [];
let parsed = 0;
let unreadable = 0;

for (const f of files) {
  let s;
  try {
    s = await readSession(f);
  } catch {
    unreadable++;
    continue;
  }
  parsed++;
  /*
   * THE VERDICT IS ASKED FOR, NOT RE-DERIVED.
   *
   * This is the whole correction. The funnel below reads `below_floor` and `measured` off what the
   * real scorer returned, so it cannot describe a filter other than the one that runs. The previous
   * version kept its own copy of the thresholds and would have drifted the first time either
   * changed — and being outside `npm test`, silently.
   */
  const v = substance(s, 0);
  scored.push({ file: f, ...v });
}

const aboveFloor = scored.filter((s) => !s.below_floor).sort((a, b) => b.score - a.score);
const pct = (n) => (parsed > 0 ? `${((n / parsed) * 100).toFixed(1)}%` : "—");

/* ── The funnel ──────────────────────────────────────────────────────────── */

const enoughMessages = scored.filter((s) => (s.measured.his_messages ?? 0) >= 3).length;
const anyProse = scored.filter((s) => (s.measured.prose_messages ?? 0) > 0).length;

console.log("  Funnel:");
console.log(`    parsed                          ${String(parsed).padStart(5)}`);
console.log(`    unreadable                      ${String(unreadable).padStart(5)}`);
console.log(`    >= 3 of his messages            ${String(enoughMessages).padStart(5)} (${pct(enoughMessages)})`);
console.log(`    any of it in sentences          ${String(anyProse).padStart(5)} (${pct(anyProse)})`);
console.log(`    >= 600 chars of his prose       ${String(aboveFloor.length).padStart(5)} (${pct(aboveFloor.length)})   <-- the floor`);

if (aboveFloor.length > 0) {
  const chars = aboveFloor.map((s) => s.measured.his_prose_chars).sort((a, b) => a - b);
  const mid = chars[Math.floor(chars.length / 2)];
  console.log(`\n  Of those above the floor: median ${mid} characters of his prose, ` +
    `best ${chars[chars.length - 1]}.`);
}

/* ── The decision: how many reads a week ─────────────────────────────────── */

console.log(`\n  The bar is a READ budget, not a candidate budget. Each session sent is one cheap`);
console.log(`  model call; the candidate budget is cc_candidates_per_day, enforced server-side.\n`);
console.log("    per week   bar    pass   ~sent/week   ~model calls/month");

for (const target of [2, 5, 10, 20, 40]) {
  const choice = pickBar(scored.map((s) => s.score), {
    spanDays: Math.round(spanWeeks * 7),
    perWeek: target,
  });
  const passing = aboveFloor.filter((s) => s.score >= choice.bar).length;
  const weekly = parsed > 0 ? (passing / spanWeeks) : 0;
  console.log(
    `    ${String(target).padStart(8)}   ${String(choice.bar).padStart(5)}  ` +
      `${String(passing).padStart(5)}   ${weekly.toFixed(1).padStart(10)}   ` +
      `${(weekly * 4.3).toFixed(0).padStart(18)}`,
  );
}

console.log(`\n  READ_PER_WEEK is currently ${READ_PER_WEEK}. The cost model budgets ~700 ` +
  `sessions a month reaching the server.`);

// A corpus this thin cannot choose a threshold, and saying so is the whole job. 4.4.3 makes the
// cost asymmetric — too many candidates and Josh stops reading them, which kills the input outright
// — so a table built on three data points is worse than no table at all.
if (aboveFloor.length < 10 || parsed < 100) {
  console.log(
    "\nNOT ENOUGH TO CALIBRATE ON.\n" +
      `  ${parsed} sessions, ${aboveFloor.length} above the floor. The options above are a handful\n` +
      "  of data points wearing a table: every row may be selecting the same session or two,\n" +
      "  which tells you nothing about where the bar belongs.\n" +
      "  Run this on the machine that does the real work, over a few hundred sessions, before\n" +
      "  trusting CC_MIN_SCORE or CC_READ_PER_WEEK.",
  );
}

console.log("\n  Top 10 by substance:");
for (const s of aboveFloor.slice(0, 10)) {
  console.log(
    `    ${String(s.score).padStart(5)}  ` +
      `${String(s.measured.prose_messages).padStart(3)}/${String(s.measured.his_messages).padEnd(4)} msgs  ` +
      `${String(s.measured.his_prose_chars).padStart(6)} chars  ${s.file}`,
  );
}
console.log("");
