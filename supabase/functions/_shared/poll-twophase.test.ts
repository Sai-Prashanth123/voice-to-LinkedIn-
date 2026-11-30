/**
 * The creator poll, collect-then-submit: the fix for a worker that died waiting for its own scraper.
 *
 * WHAT WAS MEASURED, NOT ASSUMED
 *
 * Twelve scheduled runs in the eight days to 30 November 2026, read off `system_events`:
 *
 *   brought posts back                                        3
 *   reported a backend refusal and drafted from what was held  4
 *   left a `creator_poll_started` with NO finish of any kind   5
 *
 * The five are the isolate's 150s kill landing mid-wait. Code inside a process cannot report that
 * the process stopped existing, so those runs are invisible except as a start with nothing beside
 * it. That is how Josh could say, on 29 November, *"Mike Groeneveld hasn't been polled since 20
 * November"* while a schedule ran twice a day and every event anyone looked at said "started".
 *
 * A quarter of runs succeeding also makes the new 72-hour comment window useless on its own: three
 * creators per run at one run in four is a given creator read about once a week, so almost every
 * post would age out before anything saw it. The window needs this, which is why both landed
 * together.
 *
 * The tests below are about the two states this arrangement can get wrong — a submission that is
 * not recorded, and a landed job nobody collects. Both would look exactly like working code.
 */

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { pendingPollJob, POLL_JOB_SUBMITTED } from "./engage.ts";

/**
 * A database that answers the two reads `pendingPollJob` makes, keyed by event kind.
 *
 * The chain is a thenable, like the real client. A stub whose chain ends one call early is how the
 * creator-poll test passed on 19 November while the code under it reported the wrong outcome.
 */
// deno-lint-ignore no-explicit-any
function stubDb(byKind: Record<string, Array<{ detail: unknown }>>): any {
  return {
    from: () => {
      let wanted: string[] = [];
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (_col: string, value: string) => {
          wanted = [value];
          return chain;
        },
        in: (_col: string, values: string[]) => {
          wanted = values;
          return chain;
        },
        order: () => chain,
        limit: () => chain,
      };
      // deno-lint-ignore no-explicit-any
      (chain as any).then = (resolve: (v: unknown) => unknown) => {
        const rows = wanted.flatMap((k) => byKind[k] ?? []);
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      };
      return chain;
    },
  };
}

const submitted = (job: number, handles: string[]) => ({ detail: { job, handles } });

Deno.test("a submitted job with no outcome against it is what the next run collects", async () => {
  const pending = await pendingPollJob(
    stubDb({ [POLL_JOB_SUBMITTED]: [submitted(65540, ["kyleasay", "demandjen1"])] }),
  );
  assert(pending, "a job was submitted and never settled, and this found nothing to collect");
  assertEquals(pending.jobId, 65540);
  assertEquals(pending.handles, ["kyleasay", "demandjen1"]);
});

Deno.test("a job already collected is not collected twice", async () => {
  /*
   * Re-collecting is worse than wasteful. `store` upserts on `activity_id` so no row is harmed,
   * but a run that re-collects the last job submits a new one on top of it and then collects THAT
   * one next time — the poll would stay exactly one job behind for ever while every event said it
   * had collected something.
   */
  const pending = await pendingPollJob(stubDb({
    [POLL_JOB_SUBMITTED]: [submitted(65540, ["kyleasay"])],
    creator_poll_collected: [{ detail: { job: 65540, rows: 24 } }],
  }));
  assertEquals(pending, null);
});

Deno.test("a job the scraper refused is settled, so a refusal cannot stall the list", async () => {
  const pending = await pendingPollJob(stubDb({
    [POLL_JOB_SUBMITTED]: [submitted(65540, ["kyleasay"])],
    creator_poll_job_failed: [{
      detail: { job: 65540, error: "Bright Data did not serve the request" },
    }],
  }));
  assertEquals(
    pending,
    null,
    "a refused job is still waiting to be collected, so every later run would chase it instead " +
      "of submitting a fresh one — four of twelve runs in the week to 30 November were refusals",
  );
});

Deno.test("the newest unsettled job is taken, not the oldest", async () => {
  // Most-recent-first, as `.order("id", { ascending: false })` returns them. 65600 is the live one;
  // 65540 was abandoned when its own run died, and chasing it first would keep the poll a run
  // behind for ever.
  const pending = await pendingPollJob(stubDb({
    [POLL_JOB_SUBMITTED]: [submitted(65600, ["ralphbarsi"]), submitted(65540, ["kyleasay"])],
  }));
  assertEquals(pending?.jobId, 65600);
});

Deno.test("an outcome carrying no job id settles nothing", async () => {
  /*
   * Every `creator_poll_failed` filed before 30 November carries no `job`, because job ids were
   * not recorded — and there are several in the live log. If a missing id matched, the first of
   * those would settle a job that is still running and its rows would be dropped on the floor.
   */
  const pending = await pendingPollJob(stubDb({
    [POLL_JOB_SUBMITTED]: [submitted(65540, ["kyleasay"])],
    creator_poll_job_failed: [{ detail: { error: "every backend failed" } }],
  }));
  assertEquals(pending?.jobId, 65540);
});

Deno.test("nothing submitted means nothing to collect, which is not an error", async () => {
  assertEquals(await pendingPollJob(stubDb({})), null);
});

Deno.test("the poll's job kind is its own, so the corpus cannot collect its work", async () => {
  /*
   * NOT A NAMING PREFERENCE. Both workers run on this project, both submit console jobs, and both
   * settle them by id. If they shared an event kind, `pendingConsoleJob` would find the poll's job
   * and `storeHarvest` would file a watched creator's posts into `reference_writer_posts` as
   * though Josh had chosen them as a writing model — and the poll would never see its own rows.
   *
   * Asserted on the value rather than trusted, because the two files are edited apart.
   */
  assertEquals(POLL_JOB_SUBMITTED, "creator_poll_job_submitted");
  const corpus = await import("./corpus.ts");
  /*
   * Compared as plain strings on purpose. Both constants are `const`, so their literal types have
   * no overlap and `!==` on them is a type error rather than a check — which is a BETTER guarantee
   * than this test, since it fails at the compiler. The widening keeps a runnable assertion behind
   * it in case either constant ever becomes a plain string.
   */
  const ours: string = POLL_JOB_SUBMITTED;
  const theirs: string = corpus.JOB_SUBMITTED;
  assert(
    ours !== theirs,
    `both workers record submissions under "${ours}", so each can collect the other's job`,
  );
});

Deno.test("the submission is recorded between submitting and waiting", async () => {
  /*
   * THE WHOLE MECHANISM, ASSERTED ON THE SOURCE.
   *
   * If the submission were logged after the opportunistic wait, an isolate killed during that wait
   * would leave a job running on the console that nothing would ever collect — the exact silent
   * loss this replaced, with an extra API call. The order of these two statements is the
   * difference between durable and decorative, so it is checked rather than trusted.
   */
  const source = await Deno.readTextFile(new URL("./engage.ts", import.meta.url));
  const body = source.slice(source.indexOf("async function consoleTwoPhase"));
  const submitAt = body.indexOf("await submitConsoleHarvest(");
  const logAt = body.indexOf("POLL_JOB_SUBMITTED, \"info\"");
  const waitAt = body.indexOf("POLL_OPPORTUNISTIC_MS");

  assert(submitAt > -1 && logAt > -1 && waitAt > -1, "consoleTwoPhase no longer has these steps");
  assert(
    submitAt < logAt && logAt < waitAt,
    "the job id is not recorded between submitting and waiting, so a killed isolate loses the job",
  );
});

Deno.test("the poll no longer waits for the scraper as its main path", async () => {
  /*
   * `fetchFromConsole` submits and polls to completion in one call. It is right for a script and
   * fatal in a 150s isolate. It is still exported for `scripts/`, so what matters is that this
   * module does not reach for it.
   *
   * The IMPORT and the CALL, not any mention: the comments here name it deliberately, to say why
   * it is not used. A test forbidding the word would make the explanation unwritable, which is its
   * own kind of defect.
   */
  const source = await Deno.readTextFile(new URL("./engage.ts", import.meta.url));
  const imports = source.slice(0, source.indexOf("export const POLL_BATCH"));
  assert(
    !/fetchFromConsole/.test(imports),
    "engage.ts imports fetchFromConsole again, which waits inside an isolate that dies at 150s",
  );
  assert(
    !/fetchFromConsole\(/.test(source),
    "engage.ts calls fetchFromConsole, which submits and waits in one go against a 150s kill",
  );
});

Deno.test("the console path submits everybody, because a batch no longer buys anything", async () => {
  /*
   * `POLL_BATCH` was three because the run had to wait. Nothing waits now, so a batch only costs
   * coverage: three of seven per run at one run in four is a creator read about once a week, and a
   * 72-hour comment window on top of that delivers nothing.
   *
   * Asserted on the source because the alternative is a live scraper. What must hold is that the
   * list handed to `consoleTwoPhase` is every active creator and not a slice of them.
   */
  const source = await Deno.readTextFile(new URL("./engage.ts", import.meta.url));
  const from = source.indexOf("export async function poll(");
  const to = source.indexOf("/* ── Fetching");
  // Pinned before anything is asserted ON the slice. A regex over an empty or mis-cut slice fails
  // for a reason that has nothing to do with the batch, and a NEGATIVE one would pass for one.
  assert(from > -1 && to > from, `could not isolate poll(): from ${from}, to ${to}`);
  const poll = source.slice(from, to);
  assert(
    /creator_poll_idle/.test(poll),
    "the slice is not poll()'s body — the off state is not in it",
  );
  assert(
    /consoleTwoPhase\(db, everyone,/.test(poll),
    "the console path no longer submits the whole list, so coverage is back to a batch",
  );
  assert(
    /const list = consoleKey \? everyone :/.test(poll),
    "the Apify fallback no longer keeps its batch, or the console path has taken one",
  );
});
