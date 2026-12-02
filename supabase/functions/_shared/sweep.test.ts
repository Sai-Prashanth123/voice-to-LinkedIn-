/**
 * The weekly sweep, RUN rather than read.
 *
 * `handlers/sweep.ts` exists where a test can import it for exactly this reason: a new write route
 * that nothing executes is the defect this repository keeps shipping, and the sweep is a route that
 * reaches the question bank — the one table whose counters decide whether Josh's own questions get
 * reworded out from under him.
 *
 * The prompt set below is the shape of his real one, with invented questions. Set 2's actual five
 * are his words in a public repository; the parse keys off `## Set N` and the heading number, so a
 * stand-in exercises the same path.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { fakeDb } from "./fake-db.ts";
import { closeSweep, startSweep, sweepQuestions } from "./handlers/sweep.ts";

/**
 * A prompt set with four sets, as his has. The sweep questions are deliberately NOT in alphabetical
 * or hash order, so a test that passes only because the database happened to return them in the
 * right order would fail.
 */
const PROMPT_SET = `
# Josh's questions

## Set 1 — mining a moment

1. What did they actually say, in their words?

## Set 2 — the weekly sweep

1. Zebra question: what surprised you this week, even slightly?
2. Apple question: what did you have to work out that you did not know before?
3. Mango question: what did someone say that stuck with you?

## Set 3 — the longer sitting

1. What have you changed your mind about this quarter?
`;

const seed = () => ({
  library_sections: [
    { key: "prompt_set", title: "The prompt set", body: PROMPT_SET, sort_order: 1 },
  ],
  library_versions: [{ version: 7 }],
  question_stats: [] as Record<string, unknown>[],
});

Deno.test("the sweep reads set 2, which nothing has read since 9 October", async () => {
  /*
   * THE DEFECT, ASSERTED. Five of Josh's questions have been parsed, tagged `sweep` and counted
   * since migration 0039, and `chooseNextQuestion`'s allowed set is `["mine"]` or
   * `["sitting", "thirty", "mine"]` — `sweep` is in neither, by a comment that pointed at a worker
   * deleted on 9 October. If this returns nothing, the feature is off again.
   */
  const db = fakeDb(seed());
  const questions = await sweepQuestions(db);

  assertEquals(questions.length, 3, JSON.stringify(questions));
  for (const q of questions) {
    assert(q.key, "a question came back with no key, so nothing could be recorded against it");
    assert(q.text.includes("?"), q.text);
  }
});

Deno.test("only set 2 is asked — set 1 and set 3 are somebody else's job", async () => {
  const db = fakeDb(seed());
  const text = (await sweepQuestions(db)).map((q) => q.text).join(" | ");

  assert(!text.includes("in their words"), `set 1 leaked into the sweep: ${text}`);
  assert(!text.includes("changed your mind"), `set 3 leaked into the sweep: ${text}`);
});

Deno.test("the five come back in DOCUMENT order, not database order", async () => {
  /*
   * His five are a sequence that opens with the easiest question and ends with the one needing a
   * running start. The bank is keyed by a hash of the wording, so database order is arbitrary —
   * which is why `sweepQuestions` orders by the parse and takes only the text from the bank.
   */
  const db = fakeDb(seed());
  const order = (await sweepQuestions(db)).map((q) => q.text.split(" ")[0]);
  assertEquals(order, ["Zebra", "Apple", "Mango"], JSON.stringify(order));
});

Deno.test("a question Josh reworded is asked in its CURRENT words, not its original", async () => {
  /*
   * `rephraseDeadQuestions` rewords a question that keeps producing nothing, and keeps the original
   * so the history survives. The parse only knows the original. So the parse decides the ORDER and
   * the bank decides the WORDS — if this ever reads text from the parse, a rephrasing silently
   * stops taking effect.
   */
  const db = fakeDb(seed());
  await sweepQuestions(db); // populates the bank

  const bank = db.tables.question_stats as Record<string, unknown>[];
  const zebra = bank.find((q) => String(q.original_text).startsWith("Zebra"));
  assert(zebra, "the bank was not populated by the sync");
  zebra!.current_text = "Zebra question, reworded on the 2nd: what caught you out?";

  const again = await sweepQuestions(db);
  assertEquals(again[0].text, "Zebra question, reworded on the 2nd: what caught you out?");
});

Deno.test("an empty set 2 is reported as the feature being off, not as a quiet week", async () => {
  /*
   * The distinction `what_did_well` and `create_draft` both make and the reason this repository
   * writes `why_empty` fields at all: "nothing to ask" and "he had nothing to say" are different
   * facts and only one of them needs fixing.
   */
  const db = fakeDb({
    library_sections: [{ key: "prompt_set", title: "p", body: "# Nothing here\n", sort_order: 1 }],
    library_versions: [{ version: 7 }],
    question_stats: [],
  });

  const { status, body } = await startSweep(db);
  assertEquals(status, 200);
  assertEquals(body.total, 0);
  assert(String(body.why_empty).includes("tagged `sweep`"), String(body.why_empty));

  const events = db.tables.system_events as Record<string, unknown>[];
  assert(
    events.some((e) => e.kind === "weekly_sweep_empty"),
    "nothing was logged, so set 2 could be edited out and nobody would ever know",
  );
});

Deno.test("starting a sweep records nothing as asked", async () => {
  /*
   * The accounting happens at the END, from what was actually asked. A sweep he abandons after two
   * questions must not report five: `rephraseDeadQuestions` retires a question on
   * asked-but-produced-nothing, so an optimistic `asked` would reword his questions on the strength
   * of questions he never heard.
   */
  const db = fakeDb(seed());
  await startSweep(db);

  const bank = db.tables.question_stats as Record<string, unknown>[];
  // One in set 1, three in set 2, one in set 3. The sync files the WHOLE prompt set, not just the
  // set being asked, which is what makes a later interview able to reach sets 1 and 3.
  assertEquals(bank.length, 5, "the sync did not file every question in the prompt set");
  for (const q of bank) {
    assertEquals(q.asked ?? 0, 0, `${q.key} was recorded as asked before it was asked`);
    assertEquals(q.last_asked_at ?? null, null);
  }
});

Deno.test("closing records the questions asked, and credits only the ones that produced an idea", async () => {
  const db = fakeDb(seed());
  const { body: started } = await startSweep(db);
  const questions = started.questions as { key: string; text: string }[];

  const bank = db.tables.question_stats as Record<string, unknown>[];
  for (const q of bank) {
    q.asked ??= 0;
    q.produced_material ??= 0;
  }

  // He answered two of the three, and the third got a shrug.
  const { status, body } = await closeSweep(db, {
    asked: [questions[0].key, questions[1].key, questions[2].key],
    produced: [questions[0].key, questions[2].key],
    moments: [901, 902],
  });

  assertEquals(status, 200);
  assertEquals(body.asked, 3);
  assertEquals(body.produced, 2);

  const by = (key: string) => bank.find((q) => q.key === key)!;
  for (const q of questions) {
    assertEquals(by(q.key).asked, 1, `${q.key} was asked and not recorded`);
    assert(by(q.key).last_asked_at, `${q.key} has no last_asked_at`);
  }
  assertEquals(by(questions[0].key).produced_material, 1);
  assertEquals(by(questions[1].key).produced_material, 0, "the shrug was credited as material");
  assertEquals(by(questions[2].key).produced_material, 1);
});

Deno.test("a sweep stopped after one question records one, not all of them", async () => {
  const db = fakeDb(seed());
  const { body: started } = await startSweep(db);
  const questions = started.questions as { key: string }[];
  const bank = db.tables.question_stats as Record<string, unknown>[];
  for (const q of bank) {
    q.asked ??= 0;
    q.produced_material ??= 0;
  }

  await closeSweep(db, { asked: [questions[0].key], produced: [], moments: [] });

  assertEquals(bank.find((q) => q.key === questions[0].key)!.asked, 1);
  for (const q of questions.slice(1)) {
    assertEquals(
      bank.find((r) => r.key === q.key)!.asked,
      0,
      "a question he never heard was recorded as asked",
    );
  }
});

Deno.test("crediting a question that was never asked is refused", async () => {
  /*
   * Not pedantry. These two counters are the only signal the bank has, and
   * `rephraseDeadQuestions` acts on them: telling it a dud is earning its keep means one of Josh's
   * questions silently never gets reworded.
   */
  const db = fakeDb(seed());
  const { body: started } = await startSweep(db);
  const questions = started.questions as { key: string }[];

  const { status, body } = await closeSweep(db, {
    asked: [questions[0].key],
    produced: [questions[1].key],
  });

  assertEquals(status, 400);
  assert(String(body.error).includes("never asked"), String(body.error));
});

Deno.test("closing a sweep that asked nothing is refused, not recorded as a sweep", async () => {
  const db = fakeDb(seed());
  const { status, body } = await closeSweep(db, { asked: [], produced: [], moments: [] });
  assertEquals(status, 400);
  assert(String(body.error).includes("asked nothing"), String(body.error));
});

Deno.test("a key the bank does not hold is reported, not silently dropped", async () => {
  /*
   * `recordAsked` returns quietly for a key it cannot find, which is right for it and useless here.
   * A caller that passed five keys and moved no counters should be told so — the "a check must
   * report that it ran" habit, applied to a write.
   */
  const db = fakeDb(seed());
  const { body: started } = await startSweep(db);
  const questions = started.questions as { key: string }[];

  const { status, body } = await closeSweep(db, {
    asked: [questions[0].key, "q_notinthebank"],
    produced: [],
  });

  assertEquals(status, 200);
  assert(String(body.recorded).includes("q_notinthebank"), String(body.recorded));
  assert(String(body.recorded).includes("understate"), String(body.recorded));
});

Deno.test("nothing came out of it is a real outcome, and says so", async () => {
  const db = fakeDb(seed());
  const { body: started } = await startSweep(db);
  const questions = started.questions as { key: string }[];

  const { body } = await closeSweep(db, {
    asked: questions.map((q) => q.key),
    produced: [],
    moments: [],
  });

  assert(String(body.next).includes("real outcome"), String(body.next));

  const events = db.tables.system_events as Record<string, unknown>[];
  const finished = events.find((e) => e.kind === "weekly_sweep_finished");
  assert(finished, "a sweep closed and left no record that it happened");
  assertEquals((finished!.detail as Record<string, unknown>).produced, 0);
});

Deno.test("the sweep never starts an interview, which is structural and not a preference", async () => {
  /*
   * `material.moment_id` is a PRIMARY KEY, so one interview belongs to exactly one idea. Five
   * answers cannot share one, and five interviews at once was the thing the deleted worker-sweep
   * explicitly refused: "that would be five conversations at once, every one of them shallow".
   *
   * Asserted from the source because the decision is the absence of a call, and an absence cannot
   * be observed by running the happy path.
   */
  const source = await Deno.readTextFile(new URL("./handlers/sweep.ts", import.meta.url));
  const code = source.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

  assert(
    !/chooseNextQuestion|interview_turns|appendTurn/.test(code),
    "the sweep reaches into the interview path, so five answers will fight over one material row",
  );
  assert(
    !/\bmaterial\b/.test(code),
    "the sweep writes material, which is one row per moment and not the sweep's to own",
  );
});
