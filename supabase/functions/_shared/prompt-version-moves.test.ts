/**
 * CHANGE A PROMPT, BUMP THE VERSION. This test is the only thing that makes that true.
 *
 * WHY IT EXISTS
 *
 * `PROMPT_VERSION` is stamped on every `llm_calls` row and every `triage_judged` event, and the
 * comment above it says what for: "so a change in output can be traced to a change in instruction
 * rather than guessed at."
 *
 * On 10 December 2026 R1 was reworded inside three prompts -- the `anyone_else` gate rubric,
 * `DRAFTER_SYSTEM` and the session judge -- and the constant was left at `2026-12-04.1`. Deployed
 * like that, the nine zero-candidate triage verdicts of that morning and every verdict produced
 * after the change would have carried the same label. The field would have been recording a version
 * that no longer identified anything, which is this repository's signature defect wearing the
 * clothes of an audit trail: a value nothing can read.
 *
 * It was caught by re-reading the work, not by a test. That is not a repeatable way to catch it.
 *
 * HOW IT WORKS, AND THE ONE THING IT IS NOT
 *
 * Every prompt surface is rendered with fixed inputs and hashed. The hash for the current
 * `PROMPT_VERSION` is pinned below. Change any prompt's wording and the hash moves, this fails, and
 * the failure tells you to bump the version and record the new hash -- two lines, deliberately
 * cheap, because a guard that is expensive to satisfy gets routed around.
 *
 * It is NOT a judgement about whether the wording is good, and it cannot be. It only refuses the
 * one thing that was silent: a prompt that changed while the label on its output did not.
 *
 * `PROMPT_VERSION` is one coarse global for every prompt in the system, so bumping it for a gate
 * change also relabels triage output. That is a known crudeness, recorded in triage-brief.test.mjs,
 * and it is still better than a label that lies.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  COMMENT_SYSTEM,
  DRAFTER_SYSTEM,
  EXTRACT_SYSTEM,
  GATE_CHECKS,
  GATE_SYSTEM,
  INTERVIEWER_SYSTEM,
  LEARN_SYSTEM,
  MIN_STRENGTH,
  PROMPT_VERSION,
  TRIAGE_BAR,
  triageSystem,
  VISUAL_SYSTEM,
  VOICE_GUIDE_SYSTEM,
} from "./prompts.ts";

/**
 * A fixed library, so the hash tracks the PROMPT's wording and not Josh's. His sections change
 * without a deploy and must never make this fail -- `library_version` is what records those.
 */
const LIB = "## section\n\nfixed library body, standing in for his.";

/** Every prompt the system sends, rendered with inputs that never change. */
function surfaces(lib: string = LIB): string[] {
  const parts = [
    INTERVIEWER_SYSTEM(lib),
    EXTRACT_SYSTEM(["pillar one", "pillar two"]),
    DRAFTER_SYSTEM(lib),
    GATE_SYSTEM(lib),
    VISUAL_SYSTEM(lib),
    COMMENT_SYSTEM(lib),
    LEARN_SYSTEM,
    VOICE_GUIDE_SYSTEM,
  ];
  for (const c of GATE_CHECKS) parts.push(`${c.key}\n${c.question}`);
  for (const source of ["claude_code", "call_transcript", "slack"] as const) {
    parts.push(triageSystem(source, lib, MIN_STRENGTH));
    parts.push(TRIAGE_BAR(MIN_STRENGTH, source).join("\n"));
  }
  return parts;
}

const fingerprint = (lib: string = LIB) =>
  createHash("sha256").update(surfaces(lib).join("\n\u0000\n")).digest("hex").slice(0, 16);

/**
 * The pinned fingerprint for each version. Add a line, never edit one: an old entry is the record
 * that those words were what that label meant, and `llm_calls` rows carrying it are still readable.
 */
const PINNED: Record<string, string> = {
  "2026-12-10.1": "ed4ca4fb7ff405a8",
};

test("the prompts match the fingerprint pinned for this PROMPT_VERSION", () => {
  const pinned = PINNED[PROMPT_VERSION];
  assert.ok(
    pinned,
    `PROMPT_VERSION is "${PROMPT_VERSION}" and PINNED has no fingerprint for it. If you have just ` +
      `bumped the version, add the line:\n\n  "${PROMPT_VERSION}": "${fingerprint()}",\n`,
  );
  assert.equal(
    fingerprint(),
    pinned,
    `a prompt's wording has changed and PROMPT_VERSION has not. Every llm_calls row and ` +
      `triage_judged event produced from here on would carry "${PROMPT_VERSION}", a label that no ` +
      `longer identifies the instructions that produced them.\n\n` +
      `Bump PROMPT_VERSION in prompts.ts, then add:\n\n  "<new version>": "${fingerprint()}",\n\n` +
      `If you genuinely changed nothing a model reads -- a comment, a type -- update the pin for ` +
      `the current version instead and say so in the commit.`,
  );
});

/**
 * THE LIBRARY IS INLINED INTO THESE PROMPTS, SO THE FINGERPRINT MOVES WITH IT. That is why `LIB`
 * above is a fixed constant and must stay one.
 *
 * I wrote this test first asserting the opposite -- that the hash ignored the library -- and it
 * failed, which is the useful direction for an assumption to fail in. Several prompts render the
 * library straight into their text, so a fingerprint taken over the LIVE library would demand a
 * PROMPT_VERSION bump every time Josh added a rule, and `library_version` is what records those.
 *
 * This asserts the dependency out loud, so that anyone who later wires the real library in here
 * fails this test and reads the reason rather than discovering it through a week of spurious
 * bumps.
 */
test("the fingerprint reads the library, which is why the test pins a fixed one", () => {
  const other =
    "## section\n\nan entirely different library body, much longer than the other " +
    "one and not like it in any respect, so a fingerprint that read it would certainly move.";
  assert.notEqual(
    fingerprint(other),
    fingerprint(LIB),
    "the library no longer reaches the rendered prompts, which would be a real change in how the " +
      "briefs are assembled -- check views.ts and renderLibrary before touching this line.",
  );
  assert.equal(fingerprint(LIB), fingerprint(), "the default library is no longer LIB");
});
