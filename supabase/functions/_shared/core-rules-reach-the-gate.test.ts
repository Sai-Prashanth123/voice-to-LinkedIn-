/**
 * The core rules and the rubric that enforces them must say the same thing.
 *
 * R1 lives in two places and only one of them is the library. `core_rules` is in GATING_SECTIONS,
 * so the judge reads Josh's wording as context -- but the question actually put to it is the
 * hardcoded `anyone_else` rubric in prompts.ts. When those two disagree, the rubric wins, and a
 * judge handed two contradictory instructions is a coin flip rather than a standard.
 *
 * On 10 December 2026 Josh reworded R1 to admit a framework, a how-to or an opinion that takes a
 * position which could turn out wrong. The rubric at that moment refused exactly that category,
 * twice, in capitals: "THE CARVE-OUT ABOVE IS NARROW AND YOU MUST NOT WIDEN IT ... so does a
 * taxonomy anyone in the field could compile." Applying his wording to the library alone would have
 * shipped a rule nothing acted on -- this repository's signature defect, in the one section it calls
 * non-negotiable -- and nothing would have failed.
 *
 * So this is not a test of the wording. It is a test that a change to one of the two reaches the
 * other. If someone edits core_rules without the rubric, or the rubric without core_rules, this
 * goes red and names the half that was left behind.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { DRAFTER_SYSTEM, GATE_CHECKS, MIN_STRENGTH, triageSystem } from "./prompts.ts";
import { DRAFTING_SECTIONS, GATING_SECTIONS, TRIAGE_SECTIONS } from "./views.ts";

const anyoneElse = GATE_CHECKS.find((c) => c.key === "anyone_else");

/**
 * Compare what is read, not how it is wrapped. Both texts are prose broken across source lines:
 * the migration escapes its newlines, the rubric concatenates template literals. Josh's R1 has a
 * line break between "common" and "advice", which failed this test for a reason that had nothing
 * to do with the rule.
 */
const flat = (t: string) => t.replace(/\\n/g, " ").replace(/\s+/g, " ");

/** The live core_rules body, as the newest migration to touch it sets it. */
const migration = Deno.readTextFileSync(
  new URL("../../migrations/0066_core_rules_r1_r2.sql", import.meta.url),
);

/**
 * What Josh's R1 commits the gate to, as phrases rather than as prose. Each must be findable in BOTH
 * the rule and the rubric: the rule because it is what he wrote, the rubric because it is what the
 * judge is asked. Written as patterns so a reflow of either text does not fail this for nothing.
 */
const R1_COMMITMENTS: Array<[string, RegExp]> = [
  ["a framework is an admissible form", /framework/i],
  ["a how-to is an admissible form", /how-to/i],
  ["it is aimed at the audience section's reader", /audience section/i],
  ["the position has to be falsifiable", /could turn out wrong|would have to be wrong|be WRONG/],
  ["agreeing with common advice fails", /common advice/i],
  ["hedging until nothing is testable fails", /hedg\w*/i],
];

test("core_rules reaches both the drafter and the judge", () => {
  assert.ok(
    GATING_SECTIONS.includes("core_rules"),
    "the judge cannot apply a rule it is never shown",
  );
  assert.ok(
    DRAFTING_SECTIONS.includes("core_rules"),
    "the drafter cannot write to a rule it is never shown",
  );
});

test("the rule and the rubric agree on what R1 now admits", () => {
  assert.ok(anyoneElse, "anyone_else is the check that enforces R1 and it must exist");

  for (const [what, pattern] of R1_COMMITMENTS) {
    assert.match(
      flat(migration),
      pattern,
      `core_rules no longer says that ${what}. If Josh changed R1, change the rubric with it.`,
    );
    assert.match(
      flat(anyoneElse.question),
      pattern,
      `the anyone_else rubric does not say that ${what}, so the judge is not applying R1. ` +
        `This is the gap that made the 10 December rewording nearly inert.`,
    );
  }
});

/**
 * The two sentences that refused the category. A qualified refusal is fine and expected -- "a
 * taxonomy that commits him to nothing still fails" is Josh's own floor restated. What must not
 * come back is the unqualified ban, because a framework and a taxonomy are the same shape and the
 * judge cannot honour both it and R1.
 */
test("the rubric no longer refuses a framework outright", () => {
  assert.ok(anyoneElse);

  for (const banned of [
    "A taxonomy anyone could compile still fails",
    "a taxonomy anyone in the field could compile",
  ]) {
    assert.ok(
      !flat(anyoneElse.question).includes(banned),
      `the rubric still carries "${banned}", which refuses the form R1 admits`,
    );
  }
});

/**
 * The falsifiability test is the mechanism his clause rests on, and it predates it -- it arrived on
 * 18 November with the third pass route. Widening the rubric without it would admit every opinion
 * rather than the ones with something at stake, which is the misreading the rubric itself warns
 * about.
 */
test("the falsifiability test survives the widening", () => {
  assert.ok(anyoneElse);
  assert.match(
    flat(anyoneElse.question),
    /what it would take for the post to be WRONG/,
    "without this, 'takes a position that could turn out wrong' has no test behind it",
  );
  assert.match(
    flat(anyoneElse.question),
    /plain recap still fails/i,
    "Josh asked for this explicitly on 18 November and has not withdrawn it",
  );
});

/**
 * R1 IS HARDCODED IN THREE PLACES, NOT ONE, AND THE OTHER TWO WERE FOUND BY READING A RENDERED
 * BRIEF RATHER THAN THE SOURCE.
 *
 * `anyone_else` above is the rubric that judges a finished post. The drafter is told the rule before
 * it writes, and the session judge is told to apply it to a session rather than leave it to the
 * gate. All three restated the pre-10-December wording in their own prose.
 *
 * The session judge's copy was the worst of the three, because it was stricter than the gate's ever
 * was: "a session any competent person with the same tools would have had does not [pass], however
 * much happened in it." Almost every working session is one a competent person with the same tools
 * could have had, so that sentence rejected nearly everything it was shown — and on 10 December nine
 * of ten judged sessions surfaced nothing, every one of them scoring far above the local bar.
 *
 * So the loop is: Josh edits the library, and every prompt that paraphrases the library has to move
 * with it. These assertions are the only thing that makes that a failing test rather than a thing
 * somebody notices two months later.
 */
const RULE_IS_RESTATED_IN: Array<[string, string]> = [
  ["the drafter's own statement of the rule", DRAFTER_SYSTEM("## core_rules\n\nbody")],
  [
    "the session judge, which applies R1 before the gate ever sees a post",
    triageSystem("claude_code", TRIAGE_SECTIONS.map((k) => `## ${k}\n\nbody`).join("\n\n"), MIN_STRENGTH),
  ],
];

test("every prompt that restates R1 carries the version Josh wrote", () => {
  for (const [where, prompt] of RULE_IS_RESTATED_IN) {
    const text = flat(prompt);
    assert.match(
      text,
      /framework/i,
      `${where} does not admit a framework, so it is still applying the pre-10-December R1`,
    );
    assert.match(
      text,
      /could turn out wrong|turn out wrong|be WRONG/,
      `${where} states no falsifiability test, which is what R1 now turns on`,
    );
  }
});

/**
 * The sentence that was rejecting every session. Kept as its own assertion rather than folded into
 * the loop above, because it is the specific wording that caused the specific outcome and a reader
 * of a failure here should see it quoted.
 */
test("the session judge no longer rejects a session for being one anyone could have had", () => {
  const judge = flat(
    triageSystem("claude_code", TRIAGE_SECTIONS.map((k) => `## ${k}\n\nbody`).join("\n\n"), MIN_STRENGTH),
  );
  assert.ok(
    !judge.includes("A session any competent person with the same tools would have had does not"),
    "the authorship test is back in the session judge, and it rejects nearly every session",
  );
});
