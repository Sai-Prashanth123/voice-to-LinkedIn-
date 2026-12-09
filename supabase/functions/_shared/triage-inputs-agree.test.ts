/**
 * The session judge is handed exactly what `views.ts` grants it, and the bridge is in the prompt.
 *
 * The `gate-inputs-agree` / `comment-inputs-agree` pattern, for the one judge in this system that
 * loaded no library section at all. It asked whether a working session was unusual — four bullets of
 * our words — while the `audience` section, in Josh's words, said his reader does not want narration
 * of the work, does not want the mechanics of a build, and wants findings rather than method. A
 * session is almost entirely those three things, so the selector was optimising for the one category
 * his library forbids. It produced three candidates in two months and all three were killed or
 * parked.
 *
 * THE TEST THAT MATTERS MOST HERE IS THE BRIDGE.
 *
 * The audience section is written as cutting rules for a DRAFT. Injected without a bridge, a judge
 * applies its four failures as tests the SESSION must pass and rejects every session it is ever
 * shown — the same silence as before, reached from the opposite side, and indistinguishable from a
 * judge being appropriately strict. That paragraph is the difference between this working and
 * failing in a way nobody could diagnose, so it is asserted rather than trusted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { MIN_STRENGTH, TRIAGE_BAR, triageSystem } from "./prompts.ts";
import { TRIAGE_SECTIONS, VIEWS } from "./views.ts";

/** A library whose every section body is findable, so "did it reach the prompt" is answerable. */
const marker = (key: string) => `MARKER_${key.toUpperCase()}_BODY`;
const libraryFor = (keys: readonly string[]) =>
  keys.map((k) => `## ${k}\n\n${marker(k)}`).join("\n\n");

const SESSIONS = libraryFor(TRIAGE_SECTIONS);

test("the triage view is what views.ts says it is, and nothing else", () => {
  assert.deepEqual([...VIEWS.triage], [...TRIAGE_SECTIONS]);
  // Both ways, so a section added to one and not the other fails rather than drifting.
  for (const key of TRIAGE_SECTIONS) assert.ok(VIEWS.triage.includes(key), key);
  for (const key of VIEWS.triage) {
    assert.ok((TRIAGE_SECTIONS as readonly string[]).includes(key), key);
  }
});

test("every section the view grants actually reaches the prompt", () => {
  /*
   * The defect this file exists for: an input granted, passed, and rendered nowhere. `views.ts`
   * saying the judge may see `audience` means nothing if `triageSystem` drops it.
   */
  const system = triageSystem("claude_code", SESSIONS, MIN_STRENGTH);
  for (const key of TRIAGE_SECTIONS) {
    assert.ok(
      system.includes(marker(key)),
      `${key} is in VIEWS.triage and its body never reaches the system prompt`,
    );
  }
});

test("the sections deliberately withheld stay withheld, each for its own reason", () => {
  /*
   * Asserted with the reason in the message, so changing this means disagreeing with an argument
   * rather than adding a line. The arguments are written out in full on TRIAGE_SECTIONS.
   */
  const withheld: Record<string, string> = {
    pillars:
      "topic fit is decided at selection; a triage judge given pillars refuses real moments for " +
      "being off-theme, and a moment never surfaced is invisible",
    voice_guide: "this judge writes nothing, so every writing rule becomes a test of the session",
    hooks: "refusing a session because a post about it would need a better opening line is nonsense",
    banned_phrases: "a session is not a draft and has no phrases to ban",
    formatting: "nothing here is formatted",
    gate_rules:
      "the never-name rule has a mechanism on this path: every name is stored cleared: false",
    reference_posts: "the gate is denied these for a reason that holds here too",
    voice_transcript: "evidence behind a rule, not a rule",
    reference_writer_reads: "a structural reading of someone else's writing judges nothing here",
  };

  // Rendered WITH those bodies present, so a leak would be visible rather than assumed absent.
  const everything = libraryFor([...TRIAGE_SECTIONS, ...Object.keys(withheld)]);
  const system = triageSystem("claude_code", libraryFor(TRIAGE_SECTIONS), MIN_STRENGTH);

  for (const [key, why] of Object.entries(withheld)) {
    assert.ok(
      !VIEWS.triage.includes(key),
      `${key} was added to the triage view. The reason it was out: ${why}`,
    );
    assert.ok(!system.includes(marker(key)), `${key}'s body reached the prompt`);
  }
  // And the fixture itself is not the thing proving it — the whole library contains the markers.
  for (const key of Object.keys(withheld)) assert.ok(everything.includes(marker(key)));
});

test("THE BRIDGE: the library is framed as rules about a post, not tests for the session", () => {
  /*
   * Without this paragraph the judge rejects everything, forever, and looks right doing it. It is
   * the single highest-risk sentence in the feature.
   */
  const system = triageSystem("claude_code", SESSIONS, MIN_STRENGTH);
  assert.ok(
    system.includes("RULES ABOUT A POST, NOT AS TESTS THIS SESSION MUST PASS"),
    "the bridge paragraph is gone — the judge will now reject every session it is shown",
  );
  assert.ok(
    /mechanics/i.test(system) && /finding/i.test(system),
    "the bridge no longer names what a session is made of, or what to look for inside it",
  );
});

test("the novelty question is gone, including the sentence the model learned to produce", () => {
  /*
   * Two of the three dead candidates opened `why_interesting` with the literal words "An assumption
   * turned out to be wrong" — the third bullet of the old prompt, quoted back. The model was
   * matching a list rather than finding an idea, so the list must not come back in any form.
   */
  const system = triageSystem("claude_code", SESSIONS, MIN_STRENGTH);
  const asked = system.slice(0, system.indexOf("WHAT THE OLD QUESTION PRODUCED"));

  assert.ok(!/odd or surprising/i.test(asked), "the old first bullet is back");
  assert.ok(
    !/Surface a session ONLY if one of these is genuinely true/i.test(system),
    "the four-category list is back",
  );
  assert.ok(
    /could the reader described below\s+make a decision they could not make before/i.test(system),
    "the new question is not being asked",
  );
});

test("the bar is one definition, and every line of it reaches the prompt", () => {
  /*
   * `get_triage_brief` returned five hand-written bullets restating this, served identically for
   * all three sources and derived from nothing. They would have gone on saying the old standard.
   */
  const system = triageSystem("claude_code", SESSIONS, MIN_STRENGTH);
  const bar = TRIAGE_BAR(MIN_STRENGTH, "claude_code");
  assert.ok(bar.length > 0);
  for (const line of bar) {
    assert.ok(system.includes(line), `a line of TRIAGE_BAR is not in the prompt: ${line}`);
  }
  assert.ok(system.includes(String(MIN_STRENGTH)), "the strength bar is not stated");
});

test("the strength scale is only on the source that needs it", () => {
  const cc = TRIAGE_BAR(MIN_STRENGTH, "claude_code").join("\n");
  const call = TRIAGE_BAR(MIN_STRENGTH, "call_transcript").join("\n");
  assert.ok(/VP of Sales/.test(cc), "the claude_code scale does not name the reader");
  assert.ok(!/VP of Sales/.test(call), "a call transcript judge was given the session scale");
});

test("the shared preamble is untouched, because two other judges read it", () => {
  /*
   * `TRIAGE_PREAMBLE` is shared with the call-transcript and Slack paths. Its "be hard to impress"
   * sentence is the one the claude_code block has to argue WITH rather than edit — and the block
   * does, by redirecting what to be unimpressed by.
   */
  for (const source of ["claude_code", "call_transcript", "slack"] as const) {
    const system = triageSystem(source, "", MIN_STRENGTH);
    assert.ok(
      system.includes("You are looking for moments worth writing about. You are NOT writing anything."),
      `the preamble changed for ${source}`,
    );
    assert.ok(
      system.includes("Be hard to impress. Surfacing too much is worse than surfacing nothing"),
      `the disposition changed for ${source}`,
    );
  }
  const cc = triageSystem("claude_code", SESSIONS, MIN_STRENGTH);
  assert.ok(
    /unimpressed by is a generic finding, not a quiet session/i.test(cc),
    "the claude_code block no longer redirects the shared disposition, so it just contradicts it",
  );
});

test("DELIBERATE ASYMMETRY: only claude_code is given a library, and that is a decision", async () => {
  /*
   * The reader is the same reader whatever the material, so call transcripts would probably
   * benefit — but transcripts are the ONE triage path that has ever produced anything usable, and
   * rebuilding the broken path is not the moment to alter the working one. Josh's call.
   *
   * `triageSystem` renders whatever library it is handed, so the asymmetry lives at the call site
   * in `worker-triage` and in `brief.mjs`, where it is visible. An argument accepted and ignored
   * INSIDE the function would be the granted-passed-rendered-nowhere fault one floor down.
   */
  const withLibrary = triageSystem("call_transcript", SESSIONS, MIN_STRENGTH);
  assert.ok(
    withLibrary.includes(marker("audience")),
    "triageSystem ignores the library for this source, so a caller passing one is deceived",
  );

  const callers = [
    await Deno.readTextFile(new URL("../worker-triage/index.ts", import.meta.url)),
  ];
  for (const src of callers) {
    assert.ok(
      /p\.source === "claude_code" \? library\.prompt : ""/.test(src),
      "worker-triage no longer makes the asymmetry explicit at the call site",
    );
  }
});

test("an empty library renders no library block at all", () => {
  // Not an empty heading with nothing under it, which reads to a model as a section it failed to
  // receive — and invites it to guess at the reader.
  const bare = triageSystem("claude_code", "", MIN_STRENGTH);
  assert.ok(!/WHO HE IS WRITING FOR/.test(bare), "an empty library still printed its heading");
  assert.ok(!/library/i.test(bare.split("THE BAR")[1] ?? ""), "something after the bar mentions it");
});

/* ── Which model judges, and the tool that answers it ───────────────────────── */

test("one definition of which model judges, read by the real path and the dry run", async () => {
  /*
   * It was an inline ternary in `triageOne`, and when the dry-run route was added it wrote its own
   * copy of the same ternary. Two answers to "which judge is production" — in the one place whose
   * entire purpose is comparing against production. A default that had drifted would report a
   * comparison that never happened, and the output could not have shown it.
   */
  const src = await Deno.readTextFile(new URL("../worker-triage/index.ts", import.meta.url));

  const definitions = src.match(/source === "claude_code" \? MODELS\./g) ?? [];
  assert.equal(
    definitions.length,
    1,
    `the model choice is written ${definitions.length} times; the dry run must share modelFor()`,
  );
  assert.match(src, /const model = modelFor\(p\.source\)/, "triageOne no longer uses modelFor");
  assert.match(src, /tier \? DRY_RUN_TIERS\[tier\] : modelFor\(source\)/, "the dry run has its own default again");
});

test("the model choice states what is known, and a comparison names what answered it", () => {
  /*
   * A COMMENT TEST, AND IT USED TO DEMAND THE WRONG THING.
   *
   * It read "the model choice carries a measurement, not an argument" and asserted the presence of
   * `measured 4 December 2026|Six dry runs`. That measurement was void: `LLM_PROVIDER` is gemini,
   * `GEMINI_MODELS` maps all three roles to `gemini-3.1-flash-lite`, and the six runs compared one
   * model with itself. So this test REQUIRED a false claim to be present, and would have gone red
   * if someone removed it.
   *
   * The repair is not to drop the assertion — the original worry was sound, and the symptom of a
   * judge that is merely not good enough is still invisible from any output. It is to assert the
   * thing that would have caught it: a tier is what you ASK FOR and a model is what ANSWERS, and a
   * claim about tiers is worth nothing unless the resolved model is on the record beside it.
   */
  const src = Deno.readTextFileSync(new URL("../worker-triage/index.ts", import.meta.url));
  const fn = src.slice(src.indexOf("function modelFor"), src.indexOf("async function judgeOnly"));

  assert.ok(!/700 sessions\/month even after local filtering\), so it/.test(fn), "the dead premise is back as the live reason");
  assert.match(fn, /READ_PER_WEEK/, "the real volume is not stated");
  assert.match(fn, /dry_run: true, model: "mid"/, "the way to re-ask the question is not written down");

  // The retraction stays readable. Someone re-reading this choice has to meet the reason the last
  // comparison was worthless before they trust a new one.
  assert.match(
    fn,
    /VOID|retract/i,
    "the 4 December comparison was invalid and the comment must still say so",
  );
  assert.match(
    fn,
    /gemini-3\.1-flash-lite/,
    "the comment should name the single model all three tiers resolved to, or the claim is abstract",
  );

  // AND THE GUARD THAT WOULD HAVE CAUGHT IT. Both judging paths must record what actually answered,
  // not only the tier that was requested.
  const judged = src.split('logEvent(db, "triage_judged"');
  assert.equal(judged.length, 3, "expected two triage_judged sites: the dry run and the live path");
  for (const [i, site] of judged.slice(1).entries()) {
    const body = site.slice(0, site.indexOf("}).catch"));
    assert.match(
      body,
      /model_resolved: modelName\(/,
      `triage_judged site ${i + 1} records a tier but not the model that answered, which is the ` +
        `exact gap that made the 4 December measurement unfalsifiable`,
    );
  }
});

test("the dry run refuses an unknown tier rather than falling back", async () => {
  /*
   * A typo defaulting to the production model would report a comparison that did not happen, which
   * is worse than no comparison: the whole point of the route is telling two judges apart. Asserted
   * from the source because running it needs a model call.
   */
  const src = await Deno.readTextFile(new URL("../worker-triage/index.ts", import.meta.url));
  const fn = src.slice(src.indexOf("async function judgeOnly"), src.indexOf("async function ingestDigests"));

  assert.match(fn, /!\(asked in DRY_RUN_TIERS\)/, "an unknown tier is not checked");
  assert.match(fn, /Refused rather than defaulted/, "the refusal does not say why it refuses");
  // And the model used is reported, or a comparison cannot say which judge produced which verdict.
  assert.match(fn, /model_tier: tier \?\? "default"/, "the dry run does not report which tier ran");
});

test("only the dry run may choose a model", () => {
  /*
   * The real path must not be steerable per request. A caller that could pick the model could pick
   * the cheapest one and quietly lower the bar on what reaches Josh — the same authority argument
   * cc-submit makes about the strength bar and the daily cap.
   */
  const src = Deno.readTextFileSync(new URL("../worker-triage/index.ts", import.meta.url));
  const sweep = src.slice(src.indexOf("async function sweep"), src.indexOf("function isTriageSource"));
  assert.ok(!/DRY_RUN_TIERS/.test(sweep), "the sweep can reach the tier override");
  assert.ok(!/body\.model|\.model\b/.test(sweep), "the sweep reads a model from somewhere");
});
