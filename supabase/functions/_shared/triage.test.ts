import { test } from "node:test";
import assert from "node:assert/strict";
import { MIN_STRENGTH, worthSurfacing } from "./triage.ts";

const at = (strength: number, tag = "") => ({
  summary: `candidate ${tag || strength}`,
  why_interesting: "because",
  strength,
  opening_question: "what happened?",
  names: [],
});

test("anything under the bar is discarded, however much is claimed for it", () => {
  // The bar is applied AFTER the model's own judgement, because a model asked for its best
  // candidates will always find some. A caller cannot argue its way past it.
  const kept = worthSurfacing([at(1), at(2), at(3)], 10);
  assert.equal(kept.length, 0);
});

test("the bar is four, and four passes", () => {
  assert.equal(MIN_STRENGTH, 4);
  assert.equal(worthSurfacing([at(4)], 10).length, 1);
  assert.equal(worthSurfacing([at(3)], 10).length, 0);
});

test("when the cap bites it takes the weakest, not the last", () => {
  // Ordering is the whole reason this is sorted rather than sliced as it arrives. Josh gets the
  // strongest two, not whichever two the model happened to list first.
  const kept = worthSurfacing([at(4, "a"), at(5, "b"), at(4, "c"), at(5, "d")], 2);
  assert.deepEqual(kept.map((c) => c.strength), [5, 5]);
});

test("no room means nothing surfaces, whatever was offered", () => {
  // 4.4.3 — the cap is on what Josh SEES. A run with no room must add nothing rather than
  // "just one more".
  assert.equal(worthSurfacing([at(5), at(5), at(5)], 0).length, 0);
  assert.equal(worthSurfacing([at(5)], -3).length, 0, "a negative room is still no room");
});

test("an empty list is fine and is the expected result", () => {
  // "Empty is the expected result most of the time. Do not pad it." A run that produced nothing
  // is a correct run, and nothing here should treat it as an error.
  assert.equal(worthSurfacing([], 3).length, 0);
  assert.equal(worthSurfacing(undefined as never, 3).length, 0);
});

test("a strength sent as a string is still judged as a number", () => {
  // JSON over the wire, and a model that writes "5" instead of 5 should not sneak past the bar
  // in either direction.
  assert.equal(worthSurfacing([{ ...at(5), strength: "5" as never }], 3).length, 1);
  assert.equal(worthSurfacing([{ ...at(2), strength: "2" as never }], 3).length, 0);
});

/* ── What applyCandidates actually writes, 4 December 2026 ──────────────────── */

/*
 * These needed a database, so there were none — `triage.test.ts` only ever tested `worthSurfacing`,
 * the pure part. `fake-db.ts` exists for exactly this, and the two things added below are the two
 * that could not be seen from outside: whether a candidate gets a name, and whether the same idea
 * can be filed twice.
 */
import { fakeDb } from "./fake-db.ts";
import { applyCandidates } from "./triage.ts";

const candidate = (over: Record<string, unknown> = {}) => ({
  summary: "The ordering of the comment queue was the cause rather than the scraper.",
  why_interesting: "A team choosing what to work on first can read the queue order as the symptom.",
  strength: 5,
  opening_question: "What made you look at the ordering?",
  names: [],
  ...over,
});

const seed = () => ({
  moments: [] as Record<string, unknown>[],
  moment_names: [] as Record<string, unknown>[],
  interview_turns: [] as Record<string, unknown>[],
  question_stats: [] as Record<string, unknown>[],
  system_events: [] as Record<string, unknown>[],
});

test("a candidate is filed with a NAME, which it never was before", async () => {
  /*
   * `applyCandidates` wrote no `title`, so every idea the scanner ever produced appeared in
   * `session_tracking_status` as `name: null` and could only be referred to by the internal ref
   * that migration 0037 exists to stop anyone saying out loud. Josh said he would "pick one and
   * write the post"; picking needs names.
   */
  const db = fakeDb(seed());
  const filed = await applyCandidates(
    db,
    { source: "claude_code", source_ref: "sess-1" },
    [candidate()],
    3,
  );

  assert.equal(filed, 1);
  const rows = db.tables.moments as Record<string, unknown>[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "half_mined");
  assert.ok(rows[0].title, "the candidate was filed with no name");
  assert.ok(
    String(rows[0].title).length <= 80,
    `the name is longer than the column allows: ${rows[0].title}`,
  );
});

test("the same idea from a second session is not filed twice", async () => {
  /*
   * `ingestDigests` dedupes on (source, source_ref), so one session cannot produce two candidates.
   * What it cannot catch is two different sessions about the same piece of work — the normal case
   * on a scanner that reads every two hours while Josh spends days on one thing. Nothing in the
   * idea bank is ever deleted (6.3), so a duplicate is permanent.
   */
  const db = fakeDb(seed());
  await applyCandidates(db, { source: "claude_code", source_ref: "sess-1" }, [candidate()], 3);
  const filed = await applyCandidates(
    db,
    { source: "claude_code", source_ref: "sess-2" },
    [candidate()],
    3,
  );

  assert.equal(filed, 0, "the same idea was filed a second time, permanently");
  assert.equal((db.tables.moments as unknown[]).length, 1);

  const events = db.tables.system_events as Record<string, unknown>[];
  assert.ok(
    events.some((e) => e.kind === "candidate_already_held"),
    "it was suppressed and left no record, so the suppression is invisible",
  );
});

test("a genuinely different idea from a later session still gets through", async () => {
  // The guard must not become a one-idea-per-source lock. Asserted because the failure mode of a
  // resemblance check is silence, and silence here looks exactly like a quiet week.
  const db = fakeDb(seed());
  await applyCandidates(db, { source: "claude_code", source_ref: "sess-1" }, [candidate()], 3);
  const filed = await applyCandidates(
    db,
    { source: "claude_code", source_ref: "sess-2" },
    [candidate({
      summary: "Reaction counts were missing because the dataset read asked for one page.",
      why_interesting: "Anyone ranking their own content needs to know what the gap actually is.",
    })],
    3,
  );

  assert.equal(filed, 1, "a different idea was suppressed as a duplicate");
  assert.equal((db.tables.moments as unknown[]).length, 2);
});

test("the count returned is what was FILED, not what was intended", async () => {
  /*
   * The caller adds this to `surfaced` and subtracts it from the daily cap. With the duplicate
   * guard the two numbers can differ, and reporting an intention as an outcome is how a cap starts
   * counting ideas Josh was never shown.
   */
  const db = fakeDb(seed());
  await applyCandidates(db, { source: "claude_code", source_ref: "s1" }, [candidate()], 3);
  const filed = await applyCandidates(
    db,
    { source: "claude_code", source_ref: "s2" },
    [candidate(), candidate({ summary: "Something else entirely about pricing and page limits." })],
    3,
  );
  assert.equal(filed, 1, "the duplicate was counted against the cap");
});

test("the opening question is stored, and nothing is pushed", async () => {
  // 4.3.4, unchanged and worth pinning while this file is being changed: the question goes in
  // `interview_turns`, not into a notice.
  const db = fakeDb(seed());
  await applyCandidates(db, { source: "claude_code", source_ref: "s1" }, [candidate()], 3);
  const turns = db.tables.interview_turns as Record<string, unknown>[];
  assert.equal(turns.length, 1);
  assert.equal(turns[0].turn_no, 1);
  assert.equal(turns[0].role, "question");
});

test("every name is recorded uncleared", async () => {
  const db = fakeDb(seed());
  await applyCandidates(
    db,
    { source: "claude_code", source_ref: "s1" },
    [candidate({ names: [{ name: "Acme Health", kind: "company" }] })],
    3,
  );
  const names = db.tables.moment_names as Record<string, unknown>[];
  assert.equal(names.length, 1);
  assert.equal(names[0].cleared, false);
});
