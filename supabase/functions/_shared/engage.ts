/**
 * The creator poll's logic, so it can be tested without starting a server.
 *
 * `worker-engage/index.ts` is a Deno.serve shell over this, for the same reason the job handlers
 * live in `_shared/handlers/`: a module with Deno.serve at the top cannot be imported by a test
 * without binding a port, so logic left in a worker is logic nothing can exercise. This repository
 * has shipped a value nothing reads about twenty times, and "it typechecked" was true every time.
 *
 * Josh, 30 October: "I know I should spend more time commenting, but I already feel like I spend
 * enough time on LinkedIn as is... I'd be open to it for sure."
 *
 * He names creators. `cron.schedule('creator-poll', '0 7,15 * * 1-5', ...)` runs this twice on a
 * weekday. It fetches their recent posts, stores the ones it has not seen, drafts comment options
 * for the newest few, and leaves one notice so he hears about it when he next opens a session.
 *
 * WHAT THIS IS NOT
 *
 * It does not post, and nothing downstream of it can. There is no LinkedIn write anywhere in this
 * file and a `comment_options` row cannot become a `posts` row — R3 is untouched. He reads an
 * option and pastes it himself, exactly as he does today when he pastes a post into a session.
 *
 * It does not choose WHO. The `josh-comment` skill attributes that to him in as many words: "a
 * judgement about his market that he has and this does not". So the only input is `creators`, which
 * is written from his own instruction and never by this worker.
 *
 * THE OFF STATE IS AN EMPTY TABLE
 *
 * There is no enabled flag. With no creators this returns having fetched nothing and spent nothing,
 * which is why the schedule could go on unconditionally — 0013's header and worker-select both
 * argue that a cron change is invisible from a session and there is then nothing to remember to put
 * back.
 *
 * WHY THE CAP IS THE MOST IMPORTANT NUMBER HERE
 *
 * `cc-agent/index.mjs` learned it first, about a different input: "A version of this that surfaces
 * ten candidates a day is worse than no version at all, because Josh will stop reading them."
 * Posts above the cap are stored and left undrafted, and the next run takes them oldest first. The
 * queue drains; it does not pile up in front of him.
 *
 * AND NOTHING CHECKS A COMMENT
 *
 * The claim ledger, the nine gate checks and the shingle guard all read drafts, and a comment is
 * none of those. In a session the writer is the check. Here there is no writer, so `review()` runs
 * four deterministic checks and records what they find on the row. They are a FLOOR, not a gate.
 *
 * The fourth was added on 19 November because this comment used to say the checks "cannot catch an
 * invented number", and the first run after the feature was switched on produced one: a drafted
 * comment citing "a 15-20% drop in accuracy on mobile numbers within 60 days", a figure that
 * appears nowhere in any raw input, material field or receipt, labelled by the model as his. It is
 * checked now. What none of these can still catch is the composite that actually identifies a
 * company — a figure plus a niche plus a date. No string search will ever find that.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

import { admin, getSetting, logEvent } from "../_shared/db.ts";
import { loadSecrets, secret } from "../_shared/secrets.ts";
import { json, withBudget } from "../_shared/jobs.ts";
import { notice } from "../_shared/notices.ts";
import { callStructured, MODELS } from "../_shared/llm.ts";
import { loadLibrary } from "../_shared/library.ts";
import { COMMENT_SYSTEM, COMMENT_USER, PROMPT_VERSION } from "../_shared/prompts.ts";
import { CommentOptionsSchema } from "../_shared/schemas.ts";
import { borrowedRuns, hashRun, shinglesOf } from "../_shared/shingles.ts";
// The ledger’s own number extractor, reused rather than re-written: it canonicalises written-out
// numerals, so "fifteen percent" and "15%" are the same figure to both readers.
import { extractNumbers, FIRST_PERSON_FACT } from "../_shared/claims.ts";
import { SOURCE_FIELDS } from "../_shared/entry.ts";
import { isRealName } from "../_shared/names.ts";

/*
 * The fetch and the author guard come from the script's module rather than being reimplemented.
 * `handleOf` in there is the function that was one run away from filing a stranger's post under a
 * reference writer's name, and two copies of it is the outcome worth avoiding above all others
 * here. Deno loads a dependency-light .mjs the same way cc-submit loads build-stamp.mjs.
 */
import {
  collectConsoleHarvest,
  fetchFromApify,
  normaliseRows,
  submitConsoleHarvest,
} from "../../../scripts/lib/harvest.mjs";

/**
 * How long a detached harvest may take before it reports giving up.
 *
 * MEASURED, AND THE FIRST VALUE WAS WRONG.
 *
 * This was 110s, chosen to sit inside what the runtime holds after the response has gone. It was
 * set while the only timed successful harvest in the record — the corpus refresh of 18 November,
 * corpus_started 15:34:53 to corpus_refreshed 15:37:20 — had taken 147 SECONDS. The number was
 * picked without checking the measurement that was already there.
 *
 * The first scheduled run proved it: 19 November, corpus_started 06:00:09, corpus_failed 06:01:59,
 * killed at 110s by this constant. A path that worked when run by hand failed on every schedule,
 * and the budget built to make failures legible is what made it fail.
 *
 * THEN IT WENT TO 240s, WHICH COULD NEVER FIRE, AND THAT WAS WORSE.
 *
 * Measured from the edge runtime's own logs on 19 November: **every execution of every worker on
 * this project is shut down at 150.0 seconds with `reason: WallClockTime`.** Dozens of them, all
 * within a tenth of a second of each other. `waitUntil` extends the isolate past the response and
 * not past that ceiling.
 *
 * So a 240s budget is unreachable code. The isolate is destroyed 90 seconds before the timer can
 * fire, which takes the timer and the catch block with it — and that is exactly what happened:
 * creator_poll_started at 10:50:33, booted 10:50:32.492, shut down 10:53:02.511 on WallClockTime,
 * with no outcome filed. Raising 110s to 240s traded a premature kill for a SILENT death. The 110s
 * budget at least reported.
 *
 * 140s: the largest value that still leaves the run ten seconds to write its own failure. The
 * ceiling is a fact about the platform, so this cannot be raised to fit a slow harvest — work that
 * needs longer has to get smaller instead, which is what POLL_BATCH below does.
 *
 * And the 147s "success" that justified 240s was three seconds inside the kill. It was luck, not
 * headroom, and it is not a target to protect.
 *
 * `cpu_time_used` on that killed run was 159 MILLISECONDS against 150 seconds of wall clock. The
 * time is spent waiting on the scraping backend, not computing.
 *
 * WHAT THAT BACKEND ACTUALLY COSTS, CORRECTED
 *
 * The first version of this note said "nine took 147s and three exceeded 150s". The second half was
 * wrong, and the run it described says so: the three-profile harvest FINISHED at 10:52:59.086 —
 * 146s in, having stamped all three creators — and the isolate was killed 3.4 seconds later, during
 * the storing and option-drafting that follow. The harvest fitted; what came after it did not.
 *
 * And the same three profiles answered in 11.9 SECONDS on the next run (11:24:47 to 11:24:58.947).
 * So backend latency is the variable, it swings by more than tenfold on identical work, and profile
 * count barely enters into it. Neither raising this budget nor lowering POLL_BATCH addresses that;
 * only not waiting synchronously for the scrape job would.
 */
const HARVEST_BUDGET_MS = 140_000;

/**
 * How many creators one run harvests.
 *
 * Three, because the only two data points are: two profiles completed (18 November, 15:02) and six
 * profiles did not, twice. Three is the larger number that is still under the one measured success
 * plus a margin — not a guess at where the isolate dies, which nothing here can measure, but a size
 * small enough that being wrong about it costs one run rather than the whole list.
 *
 * THIS NOW APPLIES ONLY TO THE APIFY PATH, which is synchronous and is the fallback. The console
 * path submits a job and collects it on a later run, so it waits for nothing and takes everybody —
 * see `consoleTwoPhase`. A batch is a concession to a deadline, and on that path there is no
 * longer a deadline to concede to.
 *
 * Raising it is still the wrong lever if the Apify path starts vanishing; the right one is lowering
 * it, or making that path two-phase too.
 */
export const POLL_BATCH = 3;

/**
 * The event that records a submitted console job, and the only thing that can find it again.
 *
 * Named differently from the corpus worker's `corpus_job_submitted` deliberately: both run on this
 * project and settle jobs by id, so sharing a kind would let the corpus collect the poll's job and
 * file its rows as reference-writer posts.
 */
export const POLL_JOB_SUBMITTED = "creator_poll_job_submitted";

/**
 * How long a run may wait for the job it just submitted before leaving it for the next one.
 *
 * Under HARVEST_BUDGET_MS, so running out here is never what kills the run. Finishing inside one
 * run is a bonus, not the design — the job id is on record either way.
 */
const POLL_OPPORTUNISTIC_MS = 90_000;

/**
 * How old a post may be and still be worth a comment.
 *
 * Josh, 29 November 2026: *"I need comments on posts from the last day or two. A comment on a
 * three-week-old post doesn't do much."* He had been sent options on posts from 24 February,
 * 13 May, 12 August, 18 August and 29 September, and the newest post he had a comment for was
 * 11 November while the people he watches had posted on the 27th.
 *
 * THE CAUSE WAS NOT THE SCRAPER. `creators.last_seen_posted_at` showed the recent posts had been
 * fetched and stored — Kyle Asay the 27th, Jen Allen-Knuth and KD Dorsey the 25th. The queue read
 * OLDEST FIRST, deliberately, so that a backlog drains instead of re-reading its own head. That is
 * right for a draft queue and wrong for this one: a comment's value is gone in about two days, so
 * the oldest item is not the most urgent, it is the one worth least. Adding `ralphbarsi` on
 * 23 November stored his whole visible history and the queue had been working forwards from
 * February ever since.
 *
 * So this is a WINDOW, not an ordering tweak. Both halves matter:
 *
 *   - newest first, so the 27th is drafted before the 11th;
 *   - and a floor, so the February post is never drafted at all, however long the queue is.
 *
 * It also settles the back-catalogue problem without a second rule: a creator added today brings
 * ten months of history with them, and all but the last three days of it is already out of window.
 *
 * 72 hours is his "day or two" plus a margin for the poll's own failure rate — three quarters of
 * scheduled runs brought nothing back over the eight days to 30 November, so a post can easily be
 * two days old before the first run that could have seen it succeeds. Overridable with the
 * `comment_post_max_age_hours` setting, because the right number here is his, not ours.
 */
export const COMMENT_MAX_AGE_HOURS = 72;

/** Sentence-count band from the skill: "Two to five sentences is the band that gets read". */
const MIN_SENTENCES = 2;
const MAX_SENTENCES = 5;

/**
 * How long a post may wait in the queue before a run holds its last slot for it.
 *
 * A day: long enough that an ordinary busy run still spends every slot on the newest posts, short
 * enough that nothing reaches 72 hours unattempted.
 */
const RESERVE_AFTER_HOURS = 24;

/** A ceiling on one run regardless of settings, so a mis-set row cannot empty the token budget. */
const HARD_POST_CEILING = 10;

interface Creator {
  handle: string;
  display_name: string | null;
  profile_url: string;
}

/** A row as `creator_posts` holds it. */
interface StoredPost {
  activity_id: string;
  handle: string;
  author_name: string | null;
  url: string | null;
  posted_at: string | null;
  text: string;
}

/**
 * A row as `normaliseRows` returns it. `author_handle` is WHO WROTE IT, which is not the profile
 * the row came from — a profile fetch returns that person's feed, and 3 of 11 rows on 3 November
 * were by other people. Keeping the two names apart is what stops the second being read as the
 * first.
 */
interface HarvestedPost {
  activity_id: string;
  author_handle: string;
  author_name: string | null;
  url: string | null;
  posted_at: string | null;
  text: string;
}



/**
 * Answer the caller at once, then do the harvest.
 *
 * WHY, MEASURED
 *
 * `invoke_worker` (migration 0007) calls every worker through `net.http_post` with
 * `timeout_milliseconds => 30000`. A console harvest cannot fit in that: it starts a job on the
 * backend and polls it to completion, measured at 44 seconds for a single profile, against its own
 * ten-minute deadline (`scripts/lib/harvest.mjs`, `scripts/scrape-sentinels.mjs`). So this worker
 * was structurally unable to return inside the budget it is called with.
 *
 * It looked fine for fifteen days and 18 runs, because every one of those runs hit the off state
 * below and returned in milliseconds. The timeout could only appear on the first run that had
 * somebody to fetch. On 18 November Josh asked for the feature to be switched on, two creators
 * were added, the poll was run, and `net._http_response` held exactly one failure among 458 calls
 * that day:
 *
 *   id 157905  status_code NULL  "Timeout of 30000 ms reached. Total time: 30001.265000 ms"
 *
 * and nothing else anywhere. No `creator_posts`, no `comment_options`, no event, `last_polled_at`
 * still null, and no line in the edge logs at all, because the function never sent a response.
 *
 * THE EVENT LOG IS NOW THE ONLY RECORD, SO EVERY PATH MUST LEAVE ONE. Once the caller stops
 * waiting, the HTTP status says only that the run began. `poll` files `creator_poll_idle`,
 * `creator_poll_ran` or `creator_poll_backend_failed`; the catch here files `creator_poll_failed`;
 * and `creator_poll_started` goes in first so that a run torn down mid-flight leaves a start with
 * no finish beside it, rather than no trace at all. A worker that reports success and does nothing
 * is the defect this repository keeps paying for, and detaching the work is exactly how one gets
 * written by accident.
 *
 * `write` is passed through so a test can drive the whole path without a model call.
 */
export async function pollDetached(
  db: SupabaseClient,
  write: OptionWriter = optionsFor,
): Promise<Response> {
  await logEvent(db, "creator_poll_started", "info", {
    means: "The response goes out before the harvest finishes, because the harvest does not fit " +
      "in the 30 second budget invoke_worker allows. A start with no finish beside it is a run " +
      "that was torn down part-way.",
  }).catch(() => {});

  /*
   * The start is filed BEFORE the work begins, not alongside it.
   *
   * It was the other way round until a test caught it: the work promise starts
   * executing the moment it is created, and the first thing it does is load secrets, which
   * files an event of its own on failure. So the first event of a run could be a secrets
   * failure with no start above it — which is precisely the unreadable state this event was
   * added to prevent.
   */
  const work = (async () => {
    try {
      await loadSecrets(db);
      /*
       * NOT wrapped in withBudget any more. The budget sits on the harvest inside `poll`, which is
       * the only slow thing here — a deadline out here aborts the drafting as well, and on
       * 19 November at 12:33 that is exactly what it did: the harvest ran long, the 140s budget
       * rejected the whole poll, and a run with 34 posts waiting wrote nothing.
       *
       * The drafting is capped at three posts a run and makes one model call each, so it is not the
       * thing that needs a deadline. The isolate's own 150s kill is the backstop, and a run it
       * takes down now leaves a `creator_poll_started` with no finish, which `reportVanishedRuns`
       * turns into an error the next morning.
       */
      await poll(db, write);
    } catch (err) {
      // 13.2: failures surface rather than being swallowed, and this worker has no job row to
      // carry `last_error`. This event is the only place the failure can now appear.
      const message = err instanceof Error ? err.message : String(err);
      await logEvent(db, "creator_poll_failed", "error", { error: message.slice(0, 500) })
        .catch(() => {});
    }
  })();

  try {
    // The same hold used by `nudge` in jobs.ts: it keeps the isolate alive past the response on
    // Supabase's runtime, and is simply absent anywhere else.
    // deno-lint-ignore no-explicit-any
    const edge = (globalThis as any).EdgeRuntime;
    if (edge?.waitUntil) edge.waitUntil(work);
    else await work;
  } catch {
    // Not on Supabase's runtime, so finish the work here rather than dropping it.
    await work;
  }

  return json({
    ok: true,
    started: true,
    next: "The harvest runs on past this response. What happened is in the event log: " +
      "creator_poll_ran with the counts, creator_poll_idle if nobody is being watched, " +
      "creator_poll_backend_failed if the fetch could not answer, or creator_poll_failed. A " +
      "creator_poll_started with none of those beside it means the run did not reach the end.",
  });
}

/**
 * Which creators this run harvests, and how many are being watched in total.
 *
 * LONGEST-UNPOLLED FIRST, AND ONLY A FEW OF THEM.
 *
 * The read this replaces was every active creator ordered by handle, and the whole list went into
 * one harvest call. That is all-or-nothing: `last_polled_at` is stamped only after the harvest
 * returns, so a run torn down mid-fetch stores nothing, stamps nobody and leaves no trace of having
 * tried.
 *
 * It is not hypothetical. Josh named two creators on 18 November and the 15:02 run completed. Four
 * more were added at 15:24, and every run since — 15:39, then 07:00 the next morning — vanished
 * without filing an outcome. Measured on 19 November: FOUR OF THE SIX HAD NEVER BEEN POLLED ONCE.
 * The feature looked switched on and two thirds of his list had never been read.
 *
 * The budget cannot be raised to fix that. `withBudget` is already 240s and the isolate is torn
 * down before it fires, which is why nothing reported — code inside a process cannot report that
 * the process stopped existing. So the run gets smaller instead, and each one makes durable
 * progress: oldest first, nulls before everything, and the next run continues where this stopped.
 *
 * Separated from `poll` so it can be tested without a network: everything past this point in `poll`
 * reaches a scraping backend, which is why the only `poll` test for a long time was the empty list.
 */
export async function creatorsDueForPoll(
  db: SupabaseClient,
  batch: number = POLL_BATCH,
): Promise<{ list: Creator[]; activeTotal: number }> {
  const { data: creators, error } = await db
    .from("creators")
    .select("handle, display_name, profile_url")
    .eq("active", true)
    .order("last_polled_at", { ascending: true, nullsFirst: true })
    .limit(batch);
  if (error) throw new Error(`could not read creators: ${error.message}`);

  const { count } = await db
    .from("creators")
    .select("*", { count: "exact", head: true })
    .eq("active", true);

  const list = (creators ?? []) as Creator[];
  return { list, activeTotal: count ?? list.length };
}

/**
 * Everybody on his list, in one read.
 *
 * The console path submits one job for all of them, so there is nothing to choose between and no
 * rotation to get wrong. Ordered by handle rather than by `last_polled_at` because the order is
 * now cosmetic — every run takes the whole list — and an order that looks like a priority when it
 * is not is how `corpus_started` came to name a batch nobody fetched.
 */
export async function activeCreators(db: SupabaseClient): Promise<Creator[]> {
  const { data, error } = await db
    .from("creators")
    .select("handle, display_name, profile_url")
    .eq("active", true)
    .order("handle", { ascending: true });
  if (error) throw new Error(`could not read creators: ${error.message}`);
  return (data ?? []) as Creator[];
}

export async function poll(db: SupabaseClient, write: OptionWriter = optionsFor): Promise<Response> {
  const consoleKey = secret("XP_API_KEY");
  const everyone = await activeCreators(db);
  const activeTotal = everyone.length;
  /*
   * The console takes everybody; Apify is synchronous and still takes a batch. `list` is what this
   * run submits, and `polled` below is what it actually got an answer FOR — which on the console
   * path is the previous run's job and is not the same set.
   */
  const list = consoleKey ? everyone : (await creatorsDueForPoll(db)).list;

  /*
   * THE OFF STATE. No fetch, no model call, no notice — and an event, because "it ran and there was
   * nobody to poll" and "it did not run" are different facts and only one of them is fine.
   */
  if (list.length === 0) {
    await logEvent(db, "creator_poll_idle", "info", {
      means: "No creators are being watched, so nothing was fetched and nothing was spent. This " +
        "is the off state: the schedule runs regardless and does nothing until Josh names someone.",
    });
    return json({
      ok: true,
      creators: 0,
      means: "Nobody is being watched. Josh adds someone with watch_creator.",
    });
  }

  /*
   * A FAILED HARVEST MUST NOT STOP THE DRAFTING OF WHAT IS ALREADY STORED.
   *
   * This was `const harvest = await harvestFor(list, db);` with everything below it downstream of
   * the throw — so one empty answer from the scraper skipped the drafting entirely.
   *
   * Measured 19 November, and it is not a small effect. `creator_posts` held 41 posts across five
   * creators and 26 of them had never been drafted: the run that stored them was killed before it
   * got here, and every run since threw in the harvest above this line. Josh had three comment
   * options, from 18 November, while twenty-six of his creators' posts sat waiting behind a
   * third-party scraper that answers emptily about one time in three.
   *
   * The scraper's flakiness is not ours to fix. Letting it block work that needs no scraper is.
   */
  let harvest: { rows: unknown[]; source: string } | null = null;
  let harvestError: string | null = null;
  /*
   * WHO WAS ACTUALLY READ, which on the console path is not who was submitted.
   *
   * `last_polled_at` is stamped from this and nothing else. Stamping the submitted list would
   * claim a creator had been read the moment a job was accepted, and a job the scraper later
   * refuses would leave seven creators marked as read with nothing stored — the same class of
   * fault as a start event naming a batch that was never fetched.
   */
  let polled: string[] = [];
  let collectedJob: number | string | null = null;
  let submittedJob: number | string | null = null;
  try {
    /*
     * THE BUDGET BELONGS ON THE HARVEST, NOT ON THE WHOLE RUN.
     *
     * It wrapped `poll()` entirely until 19 November, which meant a HANGING harvest aborted the
     * drafting too — and the catch above only ever saw a harvest that THREW. The commit before this
     * one fixed the throwing case and proved it live at 12:19; at 12:33 the slow case came up and
     * the run produced zero options, because the 140s budget rejected the whole poll from outside.
     *
     * With it here, both shapes of failure arrive at the same catch, and the drafting below is
     * reached either way. Drafting needs no scraper, so nothing it does should depend on one.
     */
    if (consoleKey) {
      const run = await withBudget(
        consoleTwoPhase(db, everyone, {
          key: consoleKey,
          base: secret("XP_BASE") ?? undefined,
        }),
        HARVEST_BUDGET_MS,
        "the harvest",
      );
      collectedJob = run.collectedJob;
      submittedJob = run.submittedJob;
      polled = run.polled;
      /*
       * `null` when nothing was collected, which is the FIRST RUN and every run whose predecessor
       * is still in flight. That is not a failure and must not be reported as one: a job was
       * submitted and the next run will have it. `harvest` stays null so nothing is stamped and
       * nothing is stored, and the event below says which job it is waiting on.
       */
      harvest = collectedJob !== null ? { rows: run.rows, source: run.source } : null;
    } else {
      harvest = await withBudget(harvestFor(list, db), HARVEST_BUDGET_MS, "the harvest");
      polled = list.map((c) => c.handle);
    }
  } catch (err) {
    harvestError = err instanceof Error ? err.message : String(err);
  }

  let stored = { inserted: 0 };
  let rows: HarvestedPost[] = [];
  let foreign = 0;
  let unmapped: string[] = [];

  if (harvest) {
    // Every creator polled gets a timestamp whether or not they posted, or "the poll stopped" and
    // "nobody posted" become the same observation. Only on a harvest that actually answered: a
    // stamp after a failed fetch would claim they had been read.
    const polledAt = new Date().toISOString();
    for (const handle of polled) {
      await db.from("creators").update({ last_polled_at: polledAt }).eq("handle", handle);
    }

    /*
     * ATTRIBUTION IS GIVEN THE WHOLE LIST, not the handles this job covered.
     *
     * A profile fetch returns that person's feed, and sometimes a post in it was written by
     * somebody else Josh also watches — 3 of 11 rows on 3 November were by other people. Narrowing
     * this to the collected set would file a watched creator's own post as a stranger's and drop
     * it. The corpus worker gives `normaliseRows` all nine writers for exactly this reason.
     */
    const allowed = Object.fromEntries(everyone.map((c) => [c.handle, c.display_name ?? c.handle]));
    ({ rows, foreign, unmapped } = normaliseRows(harvest.rows, allowed) as
      { rows: HarvestedPost[]; foreign: number; unmapped: string[] });

    stored = await store(db, rows);
  }

  const drafted = await draftWaiting(db, write);

  await logEvent(db, "creator_poll_ran", "info", {
    creators: polled.length,
    // Both numbers, because "polled 3" alone cannot be read as either "that is everyone" or "there
    // are nine more waiting". A run that covered part of the list has to say so.
    active_total: activeTotal,
    creators_left_for_next_run: Math.max(0, activeTotal - polled.length),
    /*
     * The two job ids, because on this path the run that submits and the run that collects are
     * different runs. Without them a reader cannot tell "nothing came back" from "the thing that
     * came back belonged to a job submitted two runs ago", and the first is a fault while the
     * second is the design working.
     */
    collected_job: collectedJob,
    submitted_job: submittedJob,
    source: harvest?.source ?? "none",
    harvest_error: harvestError,
    rows_returned: harvest?.rows.length ?? 0,
    theirs: rows.length,
    dropped_not_on_the_list: foreign,
    unmapped,
    newly_stored: stored.inserted,
    posts_drafted: drafted.posts,
    options_written: drafted.options,
    still_waiting: drafted.remaining,
    /*
     * The window, and what it excluded. `still_waiting` counts only posts still worth commenting
     * on, so without these three it would look like the queue had emptied when in fact most of it
     * aged out — and on 30 November that difference is 37 posts.
     */
    window_hours: drafted.window_hours,
    options_discarded: drafted.dropped,
    discarded_because: drafted.dropped_why,
    too_old_to_comment_on: drafted.aged_out,
    /*
     * Of those, the ones we had in time. `too_old_to_comment_on` on its own could not distinguish a
     * back catalogue from posts the schedule lost, which is why Josh had to report the symptom
     * himself rather than the system reporting the fault.
     */
    expired_while_waiting: drafted.expired_while_waiting,
    undated_so_not_eligible: drafted.undated,
  });

  /*
   * A post that was fresh when we stored it and is now too old is a FAULT, not a statistic — the
   * poll's schedule or the per-run cap lost something it could have drafted. Said at warn level so
   * `worker-ops` carries it to Josh, and with the handles, because "two expired" and "two expired,
   * both of them the creator you comment on most" are different problems.
   */
  if (drafted.expired_while_waiting > 0) {
    await logEvent(db, "comment_posts_expired_unattempted", "warn", {
      count: drafted.expired_while_waiting,
      at_least: drafted.expired_sample_full,
      handles: drafted.expired_handles,
      window_hours: drafted.window_hours,
      means: "These were inside the window when the poll first stored them and were never " +
        "drafted, so they were ours to write and we did not get to them. Either the poll did not " +
        "run often enough or the per-run cap is too low for how much these creators post.",
    });
  }

  if (drafted.options > 0) await announce(db, drafted);

  /*
   * The harvest failure still surfaces, AFTER the drafting rather than instead of it.
   *
   * `worker-ops` aggregates `error` events and tells Josh once, so this is how a flaky scraper
   * reaches him. Filing it last means the useful work is already done and recorded when the bad
   * news goes in — the previous order threw here and the drafting never happened at all.
   */
  if (harvestError) {
    await logEvent(db, "creator_poll_failed", "error", {
      error: harvestError.slice(0, 500),
      drafted_anyway: drafted.options,
      means: "The scraper did not answer, so nobody was polled and no new post was stored. " +
        "Anything already waiting WAS drafted — see posts_drafted on the creator_poll_ran event " +
        "beside this one.",
    });
  }

  return json({
    ok: true,
    source: harvest?.source ?? "none",
    harvest_failed: harvestError !== null,
    creators: harvest ? list.length : 0,
    newly_stored: stored.inserted,
    drafted: drafted.posts,
    options: drafted.options,
    still_waiting: drafted.remaining,
    discarded: drafted.dropped,
    too_old_to_comment_on: drafted.aged_out,
    expired_while_waiting: drafted.expired_while_waiting,
    means: harvestError
      ? `The scraper did not answer, so nothing new was collected. ${drafted.options} option(s) ` +
        `were drafted from posts already stored.`
      : drafted.options > 0
      ? `${drafted.options} comment option(s) are waiting for Josh.`
      : drafted.dropped > 0
      // Said separately, because "nothing was worth a comment" would be wrong: something was
      // written and then thrown away for carrying a number he never gave.
      ? `${drafted.dropped} option(s) were written and discarded for citing a figure that is ` +
        `in neither the post nor anything he has given this system.`
      : stored.inserted > 0
      ? "New posts were stored but nothing was worth a comment."
      : drafted.aged_out > 0
      ? `Nothing inside the last ${drafted.window_hours} hours. ${drafted.aged_out} stored ` +
        `post(s) are older than that and will not be commented on.`
      : "Nobody on his list has posted anything new.",
  });
}

/* ── Fetching ─────────────────────────────────────────────────────────────── */

/**
 * The console first, Apify if it cannot answer.
 *
 * THE FALLBACK IS NOT OPTIONAL. Three profile jobs on 3 November 2026 returned 11 rows, 11 rows,
 * and then ZERO while reporting `status: succeeded` — the console flaps, and `fetchFromConsole`
 * throws on an empty result precisely so that a run like the third one hands over instead of
 * reporting that nobody posted. Without this, a flap is indistinguishable from a quiet day.
 */
/**
 * The console job submitted by an earlier run that nothing has collected yet.
 *
 * Mirrors `pendingConsoleJob` in corpus.ts, where this arrangement is already proven — and the
 * reasoning there applies here with a measurement of its own. Over the eight days to 30 November
 * the poll started twelve scheduled runs: **three brought posts back, four reported a backend
 * refusal, and five left a `creator_poll_started` with no finish of any kind beside it.** Those
 * five are the 150s kill landing mid-wait, and they are why Josh could say *"Mike Groeneveld
 * hasn't been polled since 20 November"* while the schedule was running twice a day.
 *
 * A job that is submitted and not waited for cannot be lost that way. The id is written down
 * before anything blocks, so an isolate torn down a second later costs nothing.
 */
export async function pendingPollJob(
  db: SupabaseClient,
): Promise<{ jobId: number | string; handles: string[] } | null> {
  const { data: submitted, error } = await db
    .from("system_events")
    .select("detail")
    .eq("kind", POLL_JOB_SUBMITTED)
    .order("id", { ascending: false })
    .limit(10);
  if (error || !submitted?.length) return null;

  const { data: finished } = await db
    .from("system_events")
    .select("detail")
    .in("kind", ["creator_poll_collected", "creator_poll_job_failed"])
    .order("id", { ascending: false })
    .limit(40);

  /*
   * An outcome with no `job` settles NOTHING. Every `creator_poll_failed` filed before today
   * carries no job id — there are several in the live log — and if a missing id matched, the first
   * of those would settle a job that is still running and its rows would be dropped on the floor.
   * The same trap was found in the corpus worker's tests before it could happen there.
   */
  const settled = new Set(
    (finished ?? [])
      .map((r) => (r as { detail?: { job?: unknown } }).detail?.job)
      .filter((j) => j !== null && j !== undefined)
      .map(String),
  );

  for (const row of submitted) {
    const detail = (row as { detail?: { job?: unknown; handles?: unknown } }).detail ?? {};
    const jobId = detail.job;
    if (jobId === null || jobId === undefined) continue;
    if (settled.has(String(jobId))) continue;
    return {
      jobId: jobId as number | string,
      handles: Array.isArray(detail.handles) ? detail.handles.map(String) : [],
    };
  }
  return null;
}

/**
 * Collect the job an earlier run submitted, then submit one for everybody.
 *
 * WHY THE BATCH IS NOW EVERYONE
 *
 * `POLL_BATCH = 3` existed solely because the run had to wait for the scraper inside an isolate
 * that dies at 150s. Nothing waits here, so there is nothing for a batch to protect — and a batch
 * is expensive in the one currency that matters to this feature. Three of seven creators per run,
 * against a success rate of one run in four, meant a given creator was successfully read about
 * once a week. A 72-hour comment window on top of that would have left Josh with almost nothing:
 * the window fix needs this one to deliver anything at all.
 *
 * One job for seven profiles is also cheaper than three jobs for seven, and the corpus worker has
 * already run nine profiles in a single job — 273s, 76 posts, and it completed, because nobody was
 * waiting for it.
 *
 * `handles` on the submitted event is what the next run uses to stamp `last_polled_at`. It must be
 * the list ACTUALLY SUBMITTED and nothing else: the corpus worker filed a start event naming one
 * batch while submitting another, and the rotation then marked writers attempted that were never
 * fetched. Here the event is written immediately after the submit call that produced the id.
 */
async function consoleTwoPhase(
  db: SupabaseClient,
  everyone: Creator[],
  // `base` is PRESENT and possibly undefined, not optional. The .mjs reads it off the object, so
  // an optional property fails to typecheck against it — corpus.ts builds its creds the same way.
  creds: { key: string; base: string | undefined },
): Promise<{
  rows: unknown[];
  source: string;
  polled: string[];
  collectedJob: number | string | null;
  submittedJob: number | string | null;
}> {
  const out = {
    rows: [] as unknown[],
    source: "console",
    polled: [] as string[],
    collectedJob: null as number | string | null,
    submittedJob: null as number | string | null,
  };

  // ── 1. Collect what is already waiting ──────────────────────────────────
  const pending = await pendingPollJob(db);
  if (pending) {
    const got = await collectConsoleHarvest({ jobId: pending.jobId, ...creds });
    if (!got.done) {
      await logEvent(db, "creator_poll_job_waiting", "info", {
        job: pending.jobId,
        status: got.status,
        means: "The job an earlier run submitted has not finished. Nothing is lost and no new job " +
          "is submitted on top of it — the next run collects this one.",
      });
      return out;
    }
    if (!got.won) {
      /*
       * Settled against its id, so the next run does not chase it again. Four of twelve runs in
       * the week to 30 November were refusals like this; without an id to settle, each one would
       * be retried by every later run instead of being written off.
       */
      await logEvent(db, "creator_poll_job_failed", "warn", {
        job: pending.jobId,
        handles: pending.handles,
        error: `job ${pending.jobId} ${got.status}: ${got.error}`,
        means: "The scraper refused this job. A fresh one is submitted below, so a refusal costs " +
          "one cycle rather than stalling the list.",
      });
    } else {
      out.rows = got.rows;
      out.polled = pending.handles;
      out.collectedJob = pending.jobId;
      await logEvent(db, "creator_poll_collected", "info", {
        job: pending.jobId,
        handles: pending.handles,
        rows: got.rows.length,
      });
    }
  }

  // ── 2. Submit the next one, and record it before anything can kill us ───
  const handles = everyone.map((c) => c.handle);
  const { jobId } = await submitConsoleHarvest({
    profileUrls: everyone.map((c) => c.profile_url),
    ...creds,
  });
  out.submittedJob = jobId;
  await logEvent(db, POLL_JOB_SUBMITTED, "info", {
    job: jobId,
    handles,
    means: "Submitted and deliberately not waited for. Five of twelve scheduled runs in the week " +
      "to 30 November were killed at 150s while waiting, leaving no outcome at all. The next run " +
      "collects this job; if this isolate dies now, the work is still on record.",
  });

  // ── 3. If there is time, finish it now rather than next run ─────────────
  if (out.collectedJob === null) {
    try {
      const landed = await withBudget(
        (async () => {
          let got = await collectConsoleHarvest({ jobId, ...creds });
          while (!got.done) {
            await new Promise((r) => setTimeout(r, 8_000));
            got = await collectConsoleHarvest({ jobId, ...creds });
          }
          return got;
        })(),
        POLL_OPPORTUNISTIC_MS,
        "waiting for the job just submitted",
      );
      if (landed.won) {
        out.rows = landed.rows;
        out.polled = handles;
        out.collectedJob = jobId;
        await logEvent(db, "creator_poll_collected", "info", {
          job: jobId,
          handles,
          rows: landed.rows.length,
          means: "Collected inside the same run that submitted it. A bonus, not the design.",
        });
      }
    } catch {
      /*
       * Deliberately swallowed, and the only place in this file where that is right.
       *
       * Running out of budget here is the EXPECTED path: the job is submitted, its id is on
       * record, and the next run collects it. Filing an error would train whoever reads these
       * events to ignore `creator_poll_failed`, which has to keep meaning something.
       */
    }
  }

  return out;
}

async function harvestFor(
  list: Creator[],
  db: SupabaseClient,
): Promise<{ rows: unknown[]; source: string }> {
  const profileUrls = list.map((c) => c.profile_url);
  const apifyToken = secret("APIFY_TOKEN");

  if (!apifyToken) {
    throw new Error(
      "neither XP_API_KEY nor APIFY_TOKEN is in the vault, so there is no way to fetch a post. " +
        "Set one with select vault.create_secret(...).",
    );
  }

  const attempts: Array<{ name: string; run: () => Promise<{ rows: unknown[]; source: string }> }> = [];
  if (apifyToken) {
    attempts.push({
      name: "apify",
      // One page of recent posts per profile is all a poll needs. The corpus-building runs that
      // want 250 are a different job on a laptop.
      run: () => fetchFromApify({ profileUrls, token: apifyToken, maxPosts: 20 }),
    });
  }

  let last = "";
  for (const attempt of attempts) {
    try {
      return await attempt.run();
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
      await logEvent(db, "creator_poll_backend_failed", "warn", {
        backend: attempt.name,
        error: last.slice(0, 400),
        means: attempts.length > 1
          ? "Trying the other backend. Unconfirmed, not confirmed bad."
          : "There is no other backend configured, so this run found nothing.",
      });
    }
  }
  throw new Error(`every backend failed. Last: ${last}`);
}

/* ── Storing ──────────────────────────────────────────────────────────────── */

/**
 * Upsert on `activity_id`, which is what makes a non-incremental poll safe to run twice a day.
 *
 * `drafted_at` and `seen_at` are never in the payload. Sending `drafted_at` would reset the queue
 * marker on every poll and the same post would be drafted again twice a day forever; sending
 * `seen_at` would make "new to us" unanswerable.
 *
 * And an empty value is deleted from the payload rather than written. `load-reference-posts.mjs`
 * learned this the expensive way: a merge that wrote null over the reaction and comment counts of
 * 1,900 reference rows, made permanent by the upsert, with one row of 1,900 surviving.
 */
export async function store(db: SupabaseClient, rows: HarvestedPost[]): Promise<{ inserted: number }> {
  if (rows.length === 0) return { inserted: 0 };

  const ids = rows.map((r) => r.activity_id);
  const { data: existing } = await db
    .from("creator_posts")
    .select("activity_id")
    .in("activity_id", ids);
  const known = new Set((existing ?? []).map((r) => r.activity_id as string));

  const payload = rows.map((r) => {
    const row: Record<string, unknown> = {
      activity_id: r.activity_id,
      handle: r.author_handle,
      text: r.text,
    };
    for (const [k, v] of Object.entries({
      author_name: r.author_name,
      url: r.url,
      posted_at: r.posted_at,
    })) {
      if (v !== null && v !== undefined && v !== "") row[k] = v;
    }
    return row;
  });

  const { error } = await db.from("creator_posts").upsert(payload, { onConflict: "activity_id" });
  if (error) throw new Error(`could not store posts: ${error.message}`);

  // Newest post per creator, for the staleness reading on his list.
  const newest = new Map<string, string>();
  for (const r of rows) {
    if (!r.posted_at) continue;
    const h = r.author_handle;
    if (!newest.has(h) || r.posted_at > (newest.get(h) as string)) newest.set(h, r.posted_at);
  }
  for (const [handle, posted] of newest) {
    await db.from("creators").update({ last_seen_posted_at: posted }).eq("handle", handle);
  }

  return { inserted: ids.filter((id) => !known.has(id)).length };
}

/* ── Drafting ─────────────────────────────────────────────────────────────── */

interface Drafted {
  posts: number;
  options: number;
  remaining: number;
  flagged: number;
  headlines: string[];
  /**
   * Options written, then thrown away rather than offered. Reported because a run that discarded
   * every option it wrote and one that wrote nothing look identical from the outside, and only one
   * of them means the writer is producing comments Josh has said he will not send.
   */
  dropped: number;
  dropped_why: string[];
  /** Undrafted posts now past the window. Not a backlog to drain — a backlog to stop counting. */
  aged_out: number;
  /**
   * The subset of `aged_out` that we HAD IN TIME and never got to: inside the window when it was
   * first seen, undrafted, and now too old.
   *
   * Split out on 9 December 2026 because the single `aged_out` count could not show the failure Josh
   * reported. A creator's ten-month back catalogue and a Friday post the schedule never came back
   * for landed in the same integer, and the comment above it called the whole number "a backlog to
   * stop counting" — so the fault was being reported as normal. These two are different facts: one
   * is material arriving old, which is expected, and the other is the poll or the cap losing posts
   * that were ours to draft.
   */
  expired_while_waiting: number;
  /** Which creators lost posts that way, so the warn event names them rather than just counting. */
  expired_handles: string[];
  /** True when the aged-out sample was full, so `expired_while_waiting` is a floor, not a total. */
  expired_sample_full: boolean;
  /** Undrafted posts whose date could not be read, so recency cannot be asserted either way. */
  undated: number;
  window_hours: number;
}

/**
 * Writes one post's options. The default asks a model; a test passes its own.
 *
 * The seam exists because everything AROUND the model call is what can be wrong and what nothing
 * else would exercise — the cap, the ordering, the stamping, whether a flag blocks. Leaving those
 * untestable because one line in the middle needs a network is how a cap that silently drafts
 * everything ships green.
 */
export type OptionWriter = (
  db: SupabaseClient,
  library: string,
  post: StoredPost,
  wanted: number,
) => Promise<Array<{ body: string; why: string; angle?: string }>>;

export async function draftWaiting(
  db: SupabaseClient,
  write: OptionWriter = optionsFor,
): Promise<Drafted> {
  const configured = Number(await getSetting(db, "comment_posts_per_run", 3));
  const cap = Math.max(0, Math.min(configured, HARD_POST_CEILING));
  const wanted = Math.max(1, Number(await getSetting(db, "comment_options_per_post", 3)));

  const hours = Math.max(
    1,
    Number(await getSetting(db, "comment_post_max_age_hours", COMMENT_MAX_AGE_HOURS)),
  );
  const cutoff = new Date(Date.now() - hours * 3_600_000).toISOString();

  const out: Drafted = {
    posts: 0,
    options: 0,
    remaining: 0,
    flagged: 0,
    headlines: [],
    dropped: 0,
    dropped_why: [],
    aged_out: 0,
    expired_while_waiting: 0,
    expired_handles: [],
    expired_sample_full: false,
    undated: 0,
    window_hours: hours,
  };

  /*
   * NEWEST FIRST, AND ONLY INSIDE THE WINDOW. See COMMENT_MAX_AGE_HOURS for what this replaced and
   * why the previous ordering was a considered decision that was still wrong here.
   *
   * `.gte` on `posted_at` also excludes rows whose date is null, which is deliberate and is NOT
   * free: a post we could not date can no longer be commented on at all. That is the right side to
   * err on when the whole requirement is recency — we cannot assert a null date is recent — but it
   * is a real loss, so it is counted below and reported rather than left to be discovered.
   */
  const { data: waiting, error } = await db
    .from("creator_posts")
    .select("activity_id, handle, author_name, url, posted_at, text")
    .is("drafted_at", null)
    .gte("posted_at", cutoff)
    .order("posted_at", { ascending: false })
    .limit(cap);
  if (error) throw new Error(`could not read the queue: ${error.message}`);

  /*
   * The three counts are taken whether or not anything is drafted, including when the cap is zero.
   * They are the only description of the queue's shape Josh ever sees, and "nothing to do" and
   * "thirty-seven posts, all of them too old to use" are different facts.
   */
  const queueCount = () =>
    db.from("creator_posts").select("activity_id", { count: "exact", head: true })
      .is("drafted_at", null);

  const { count: inWindow } = await queueCount().gte("posted_at", cutoff);
  const { count: agedOut } = await queueCount().lt("posted_at", cutoff);
  const { count: undated } = await queueCount().is("posted_at", null);
  out.aged_out = agedOut ?? 0;
  out.undated = undated ?? 0;

  /*
   * WHICH OF THE AGED-OUT POSTS WERE OURS TO DRAFT.
   *
   * `seen_at` is what tells them apart, and it was already on the row. A post whose gap between
   * `posted_at` and `seen_at` is INSIDE the window was fresh when the poll first stored it: we had
   * it in time and never got to it, so it expired in the queue. One already outside the window when
   * first seen simply arrived old, which is the back catalogue the window exists to absorb.
   *
   * Partitioned here rather than in the query because PostgREST cannot compare two columns in a
   * filter. The rows are narrow and the set is small — 37 on 30 November, the largest seen.
   */
  const STALE_SAMPLE = 500;
  const { data: stale } = await db
    .from("creator_posts")
    .select("handle, posted_at, seen_at")
    .is("drafted_at", null)
    .lt("posted_at", cutoff)
    // Ordered, because `row-ceiling.test.ts` is right: a limit without an order returns an
    // arbitrary slice, so the figure below would wobble between runs for no reason. Newest of the
    // expired first — those are the ones a schedule or cap problem would have just lost.
    .order("posted_at", { ascending: false })
    .limit(STALE_SAMPLE);
  const expired = (stale ?? []).filter((r) => {
    if (!r.posted_at || !r.seen_at) return false;
    const waitedFrom = new Date(r.seen_at).getTime() - new Date(r.posted_at).getTime();
    return waitedFrom < hours * 3_600_000;
  });
  out.expired_while_waiting = expired.length;
  out.expired_handles = [...new Set(expired.map((r) => r.handle as string))].sort();
  /*
   * "500" and "at least 500" are different facts, and a count that silently means the second is the
   * defect this repository keeps finding. The sample has never been close — 37 is the largest
   * backlog seen — but if it is ever the binding constraint the number must say so rather than
   * reading as a total.
   */
  out.expired_sample_full = (stale ?? []).length === STALE_SAMPLE;

  const queue = (waiting ?? []) as StoredPost[];

  /*
   * ONE SLOT HELD FOR THE OLDEST POST STILL INSIDE THE WINDOW.
   *
   * Newest-first plus a per-run cap and no aging term means a post at hour 50 sits behind every
   * newer post on every run until it expires — so the queue could lose a post it was never too
   * busy to draft, which is half of what Josh reported on 8 December. The ordering itself is right
   * and stays (see COMMENT_MAX_AGE_HOURS): the newest post is worth the most. This only guarantees
   * the BACK of the queue drains, by spending the last slot of a full run on the post closest to
   * expiring.
   *
   * It costs one of three slots only when the run is full AND something has been waiting a day,
   * which is exactly when starvation is possible.
   */
  if (queue.length === cap && cap > 0) {
    const reserveBefore = new Date(Date.now() - RESERVE_AFTER_HOURS * 3_600_000).toISOString();
    const { data: oldest } = await db
      .from("creator_posts")
      .select("activity_id, handle, author_name, url, posted_at, text")
      .is("drafted_at", null)
      .gte("posted_at", cutoff)
      .lt("posted_at", reserveBefore)
      .order("posted_at", { ascending: true })
      .limit(1);
    const starving = (oldest ?? [])[0] as StoredPost | undefined;
    if (starving && !queue.some((q) => q.activity_id === starving.activity_id)) {
      queue[queue.length - 1] = starving;
    }
  }
  if (cap === 0 || queue.length === 0) {
    out.remaining = Math.max(0, inWindow ?? 0);
    return out;
  }

  const count = inWindow;

  // One library read for the whole run, not one per post. 8.6 says a change reaches the very next
  // draft; a change mid-run reaching three of four comments would be worse than either.
  const library = await loadLibrary(db, "commenting");
  const banned = await uncleared(db);
  // One read for the whole run, same as the name screen above it.
  const figures = await hisFigures(db);

  for (const post of queue) {
    try {
      const options = await write(db, library.prompt, post, wanted);
      const kept: Record<string, unknown>[] = [];

      for (const o of options) {
        const flags = review(o.body, post.text, banned, figures, o.why);
        if (flags.some((f) => f.flag === "empty")) continue;
        /*
         * BLOCKING, not advisory. Only an unsourced figure — see check 4 in `review`, and Josh on
         * 29 November. `his_experience_invented` stays advisory on purpose: he asked for the
         * numbers gone and for the experience flags to be USED ("prefer the ones that make the
         * point in the third person"), and dropping both would leave most runs with nothing to
         * offer. Widening this is his call, not a tidy-up.
         */
        const blocking = flags.filter((f) => f.flag === "figure_not_his");
        if (blocking.length > 0) {
          out.dropped++;
          if (out.dropped_why.length < 10) out.dropped_why.push(blocking[0].detail);
          continue;
        }
        kept.push({
          activity_id: post.activity_id,
          body: o.body,
          why: `${o.why}${o.angle ? ` [${o.angle}]` : ""}`,
          flags,
        });
        if (flags.length > 0) out.flagged++;
      }

      if (kept.length > 0) {
        const { error: insertError } = await db.from("comment_options").insert(kept);
        if (insertError) throw new Error(`could not file options: ${insertError.message}`);
        out.options += kept.length;
        out.headlines.push(
          `${post.author_name ?? post.handle}: ${kept.length} option(s)` +
            (post.url ? `\n  ${post.url}` : ""),
        );
      }

      /*
       * Stamped whether or not anything was written. "Nothing worth saying about this one" is a
       * correct outcome the skill names explicitly, and a post left unstamped would be re-drafted
       * on every run for the same money and the same answer.
       */
      await db
        .from("creator_posts")
        .update({ drafted_at: new Date().toISOString() })
        .eq("activity_id", post.activity_id);
      out.posts++;
    } catch (err) {
      /*
       * One bad post does not take the run down, and it is NOT stamped — so it is retried next
       * time rather than silently skipped forever.
       */
      await logEvent(db, "comment_draft_failed", "warn", {
        activity_id: post.activity_id,
        handle: post.handle,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 400),
      });
    }
  }

  out.remaining = Math.max(0, (count ?? queue.length) - out.posts);
  return out;
}

export async function optionsFor(
  db: SupabaseClient,
  library: string,
  post: StoredPost,
  wanted: number,
): Promise<Array<{ body: string; why: string; angle?: string }>> {
  const reply = await callStructured(
    CommentOptionsSchema,
    {
      // MID, not STRONG. A comment is two to five sentences against a post that is already in the
      // prompt; the gate and the drafter are where the strong model earns its cost.
      model: MODELS.SONNET,
      system: COMMENT_SYSTEM(library),
      messages: [{
        role: "user",
        content: COMMENT_USER({
          authorName: post.author_name ?? post.handle,
          authorHandle: post.handle,
          postText: post.text,
          postedAt: post.posted_at,
          wanted,
        }),
      }],
      maxTokens: 1200,
      effort: "medium",
      purpose: "comment_options",
      promptVersion: PROMPT_VERSION,
    },
    { db },
  );

  if (!reply.options?.length) {
    await logEvent(db, "comment_nothing_to_add", "info", {
      activity_id: post.activity_id,
      handle: post.handle,
      reason: (reply.nothing_to_add ?? "").slice(0, 300),
      means: "Not a failure. The skill says to say so rather than write something: a comment he " +
        "has to think about before deciding not to leave it has cost him more than it saved.",
    });
    return [];
  }
  return reply.options.slice(0, wanted);
}

/* ── The three checks ─────────────────────────────────────────────────────── */

export interface Flag {
  flag: string;
  detail: string;
}

/**
 * Every name the system holds that Josh has NOT cleared, as lower-case words to look for.
 *
 * `moment_names` is per-moment and a comment has no moment, so clearance cannot be read the way
 * `handlers/draft.ts` reads it. What carries over is the useful half: a name on file and uncleared
 * is a name nobody has given permission to use, and a comment is the most exposed place it could
 * appear. `isRealName` is reused so the three role words that got recorded as names — "CFO" twice
 * and "Josh" once — do not flag every comment he could ever leave.
 */
export async function uncleared(db: SupabaseClient): Promise<string[]> {
  const { data, error } = await db.from("moment_names").select("name, cleared").eq("cleared", false);
  if (error) {
    // Reported, not thrown. A comment with no name screen is worse than no comment only if nobody
    // is told, and this is advisory anyway.
    await logEvent(db, "comment_name_screen_unavailable", "warn", {
      error: error.message.slice(0, 300),
      means: "THE NAME SCREEN DID NOT RUN. Options from this run carry no named_someone flag, " +
        "which is not the same as carrying a clean one.",
    });
    return [];
  }
  const names = new Map<string, string>();
  for (const r of data ?? []) {
    const name = String(r.name ?? "").trim();
    // Deduplicated case-insensitively, but the spelling that is KEPT is his. The same name can be
    // on file against several moments.
    if (name && isRealName(name) && !names.has(name.toLowerCase())) {
      names.set(name.toLowerCase(), name);
    }
  }
  return [...names.values()];
}

/** Sentences, counted the blunt way. Good enough to catch a comment the length of a post. */
export function sentenceCount(text: string): number {
  return (text.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 1).length;
}

/**
 * What the deterministic checks found. ADVISORY: a flag is a prompt for him, not a verdict, and an
 * empty list must never be read as "safe to post".
 *
 * ADVISORY EXCEPT ONE. `figure_not_his` blocks — `draftWaiting` discards the option rather than
 * offering it — and every other flag is a prompt for him to read. Do not state how many checks
 * there are: this comment said "three" from the day it was written and there have been five since
 * 19 November, which is the same defect as a rules document claiming the gate runs eight checks
 * when it runs ten. Count them below if the number matters.
 *
 * Banned phrases are deliberately NOT here — that section is in the `commenting` library view, so
 * the writer has been told them, and clause 8.7 forbids copying a rule out of the library into
 * code where Josh cannot see or change it. The thing none of these can catch is the composite that
 * actually identifies a company: a figure plus a niche plus a date. No string search will ever
 * find that.
 */
export function review(
  body: string,
  postText: string,
  bannedNames: string[],
  hisFigures: Set<string> | null = null,
  why: string | null = null,
): Flag[] {
  const flags: Flag[] = [];
  const text = (body ?? "").trim();

  if (!text) return [{ flag: "empty", detail: "The model returned a comment with no text." }];

  /* 1 — a name nobody cleared. */
  // Matched case-insensitively against the body as written. Not against a lowercased copy: a
  // second representation of the same string is one more thing that can disagree with itself.
  const named = bannedNames.filter((n) => new RegExp(`\\b${escapeRe(n)}\\b`, "i").test(text));
  if (named.length > 0) {
    flags.push({
      flag: "named_someone",
      detail: `Names nobody has cleared: ${named.join(", ")}. A comment sits under someone else's ` +
        `post, often in the same niche being discussed.`,
    });
  }

  /* 2 — the poster's own words, handed back to them. */
  const index = new Set(shinglesOf(postText).map(hashRun));
  const mirrored = borrowedRuns(text, index);
  if (mirrored.length > 0) {
    const longest = mirrored.reduce((a, b) => (b.length > a.length ? b : a));
    flags.push({
      flag: "mirrors_the_post",
      detail: `Reuses the post's own wording: "${longest.slice(0, 120)}". Take the shape, never ` +
        `the words — it applies to the person he is replying to as well.`,
    });
  }

  /* 3 — the length band. */
  const sentences = sentenceCount(text);
  if (sentences > MAX_SENTENCES) {
    flags.push({
      flag: "too_long",
      detail: `${sentences} sentences against a band of ${MIN_SENTENCES}-${MAX_SENTENCES}. A ` +
        `comment the length of a post reads as an attempt to hijack the thread.`,
    });
  } else if (sentences < MIN_SENTENCES) {
    flags.push({
      flag: "too_short",
      detail: `${sentences} sentence against a band of ${MIN_SENTENCES}-${MAX_SENTENCES}.`,
    });
  }

  /*
   * 4 — A FIGURE THAT IS NOT HIS. Added 19 November, after the first real run produced one.
   *
   * The header above used to say these checks "cannot catch an invented number". It was right, and
   * within minutes of the feature being switched on that is exactly what arrived. The 07:00 poll
   * drafted a comment reading "you're looking at a 15-20% drop in accuracy on mobile numbers within
   * 60 days", and labelled its own reasoning "[his_number]". Searched across every raw input, every
   * material field and the receipts section: zero hits. The figure exists nowhere Josh has ever
   * spoken or supplied, and `flags` came back empty, so nothing stood between it and a comment
   * published in his name under somebody else's post.
   *
   * A draft cannot do this — the claim ledger refuses an unsourced number outright. A comment had
   * no equivalent, and "in a session the writer is the check" assumes the writer knows which
   * figures are his, which nothing told them.
   *
   * SO THIS IS THE SAME TEST THE LEDGER APPLIES, in the one place it was missing. A number is his
   * if it appears anywhere in his own material. It is also allowed if it appears in the post being
   * replied to, because quoting their figure back is legitimate and common.
   *
   * HOW WEAK THIS IS, MEASURED, because it would be easy to read it as more than it is.
   *
   * Josh's material holds 241 distinct figures. Run against the real comment above, the check
   * flags "60" and NOTHING ELSE: "15" and "20" both appear somewhere in his notes in unrelated
   * contexts, so "a 15-20% drop" passes on its digits. It caught that comment by one number out of
   * three, and a differently worded invention using only common figures would pass entirely.
   *
   * A whole-corpus match cannot tell "15 appears in his material" from "15% of mobile numbers
   * decay in 60 days". Only a per-comment claim ledger could, and comments do not have one. So this
   * is a floor that happens to catch the case that occurred, not a guarantee against the next one.
   *
   * ADVISORY, like the other three, and for one reason beyond the above: a year, a round number in
   * a turn of phrase, and a figure he gave in a session that was never filed would all trip it. It
   * is a prompt to check, and the detail says which figure. If the read of his material failed,
   * that is reported rather than passed over — a check that did not run is not one that found
   * nothing.
   */
  {
    /*
     * WHAT CHANGED ON 30 NOVEMBER, AND WHY THE NOTE ABOVE IS NOW A RECORD OF A FIXED FAULT.
     *
     * Everything above was right about its own weakness and it played out exactly as written.
     * Josh, 29 November 2026, listing what reached him: *"48 hours of latency" and "12%" off the
     * final deal value across Series B teams, "cut their forecast variance by half", "about 15%
     * lower" meeting conversion, "20% churn in the BDR team", "18 days" off onboarding ramp. Only
     * one, a 60%, was flagged as a made-up figure.*
     *
     * Six inventions, one flag. The reason is the `hisFigures.has(n)` clause: his material holds
     * 241 distinct figures, so 12, 15, 18, 20 and half are all pre-cleared by a digit appearing
     * somewhere in an unrelated note. A whole-corpus match cannot tell "15 appears in his material"
     * from "15% lower meeting conversion", and the note above says so.
     *
     * His rule, same email: *"A comment goes out under my name with nothing checking it, so I
     * don't want any number in one that I haven't given the system."*
     *
     * That is not the test we were applying. "Did he give this number" is per-claim, and a comment
     * has no claim ledger to hold one — so the only honest version of his rule is the narrow one:
     * A FIGURE IS ALLOWED IF IT IS IN THE POST BEING REPLIED TO, AND OTHERWISE IT IS NOT. Quoting
     * their own number back at them is legitimate and common; everything else goes.
     *
     * `hisFigures` is still read, and still decides what the detail SAYS, because "this number is
     * nowhere" and "this number is in his notes but we cannot tell it was meant for this" are
     * different messages to put in front of him. What it no longer does is grant a pass.
     *
     * And this flag now BLOCKS — `draftWaiting` discards the option instead of offering it with a
     * label. Advisory was the right standing while the check was this weak; it is the wrong one
     * once the rule is "no number", because a flag he has to act on 24 times is a flag he stops
     * reading, and he asked for these not to reach him at all.
     *
     * WHY `figures_not_checked` IS GONE, rather than kept for safety.
     *
     * It existed because the old rule could not run without his material: a failed read meant
     * nothing had been compared, and saying so was the honest outcome. The new rule needs only the
     * post being replied to, so the check now runs whether or not that read succeeded, and a flag
     * reading "NOT a pass — nothing looked" would be false. The read still shapes the DETAIL, and
     * when it fails the detail says so. A check that did run must not claim it didn't, for the
     * same reason one that didn't must not claim it did.
     */
    const theirs = new Set(extractNumbers(postText ?? ""));
    const unsourced = extractNumbers(text).filter((n) => !theirs.has(n));
    if (unsourced.length > 0) {
      const inHisNotes = hisFigures ? unsourced.filter((n) => hisFigures.has(n)) : null;
      flags.push({
        flag: "figure_not_his",
        detail: `Cites ${unsourced.join(", ")}, which does not appear in the post being replied ` +
          `to. ` +
          (inHisNotes === null
            ? `His own material could not be read, so this cannot say whether any of these are ` +
              `his — the rule no longer depends on that read. `
            : inHisNotes.length > 0
            ? `${inHisNotes.join(", ")} does appear somewhere in his own material, but nothing ` +
              `says it was given for THIS claim, and a digit matching across 241 figures is how ` +
              `six invented numbers reached him on 29 November. `
            : `None of it appears anywhere in his own material either. `) +
          `His instruction: no number in a comment that he has not given the system. Discarded ` +
          `rather than offered.`,
      });
    }
  }

  /*
   * FIFTH CHECK: AN ACCOUNT OF SOMETHING JOSH DID, SAW OR WAS TOLD.
   *
   * CLAUDE.md names this as the one to watch of the four that stay refused however they are
   * declared: *"'I ran the same test' and 'a founder told me the same' are inventions with a label
   * on."* A draft cannot carry one — the ledger refuses it. A comment had nothing.
   *
   * Found by reading what this feature actually wrote on 19 November, hours after the invented
   * statistic was fixed. Of nine options, SIX carried fabricated first-person experience, and the
   * three sampled by eye were all genuine:
   *
   *   "I have seen reps lose credibility by trying to be too casual in a room that wanted an
   *    agenda."                                                   — flags: []
   *   "When my reps stop relying on a script, the first thing I look for..."
   *                                                               — flags: []
   *   "I have used similar automated summaries for 1:1 prep, and the risk I found was..."
   *                                                               — flags: []
   *
   * Josh runs a consultancy. He does not have "my reps", and he never told this system about a room
   * that wanted an agenda. Each of those would have been refused outright in a draft.
   *
   * The `why` is scanned as well as the body, because that is where the model states its grounds —
   * "drawing on my experience diagnosing rep performance" — and that sentence is what Josh reads
   * when deciding whether to use the comment.
   *
   * ADVISORY, like the four above. 46% of the reference posts match this pattern, which is why it
   * may never scan a draft body; a comment is different because nothing sources a comment at all.
   */
  const firstPerson = [text, why ?? ""].filter((s) => FIRST_PERSON_FACT.test(s));
  if (firstPerson.length > 0) {
    flags.push({
      flag: "his_experience_invented",
      detail: "Claims something he did, saw or was told. Nothing sources a comment, so there is " +
        "no way for this to be true unless he says it is — and a model reaching for 'I have " +
        "found' is the commonest way an invention gets a label on it. Either he confirms it or " +
        "the point gets made in the third person.",
    });
  }

  return flags;
}

/**
 * Every figure Josh has ever supplied, for the check above.
 *
 * Read once per run, like the name screen beside it. Across ALL of his material rather than one
 * moment's, because a comment is not written from a moment — he is replying to somebody, and any
 * number he has ever given is fair for him to use again.
 *
 * Returns null when the read fails, which `review` reports as a check that did not run. Swallowing
 * it and returning an empty set would flag every figure in every comment, and a check that cries
 * wolf on everything is one nobody reads.
 */
export async function hisFigures(db: SupabaseClient): Promise<Set<string> | null> {
  try {
    const out = new Set<string>();

    /*
     * PAGED AND ORDERED, because the first version was neither.
     *
     * It read `.limit(2000)` with no order, and `row-ceiling.test.ts` failed it immediately: a
     * limited read with no order on a table that grows returns an arbitrary slice, so which of his
     * figures the screen knew about would depend on row order. Worse, the 2000 was a fiction —
     * PostgREST truncates any response at 1,000 rows however many are asked for, silently.
     *
     * This has to see ALL of it or the check quietly weakens as the bank grows: a figure it misses
     * is a figure flagged as not his. So it pages until a short page ends it, ordered by id so the
     * pages cannot overlap or skip.
     */
    const PAGE = 500;
    /*
     * `key` is a parameter because the two tables do not share one. `material` has NO `id` column
     * at all — it is keyed on `moment_id`, one row per moment — and the first version of this
     * ordered both by `id`, so the whole screen returned null against the live schema and every
     * comment would have carried figures_not_checked for ever.
     *
     * The fake client did not catch it: its `order()` on a column that does not exist sorts on
     * undefined and its select list is ignored. Only running it against the real database did.
     */
    const pageThrough = async (
      table: string,
      key: string,
      select: string,
      take: (row: Record<string, unknown>) => string,
    ) => {
      for (let from = 0;; from += PAGE) {
        const { data, error } = await db
          .from(table)
          .select(select)
          .order(key, { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) throw new Error(`${table}: ${error.message}`);
        // Through `unknown`: the select list is built at runtime, so the client cannot type it.
        const rows = (data ?? []) as unknown as Record<string, unknown>[];
        for (const row of rows) {
          for (const n of extractNumbers(take(row))) out.add(n);
        }
        if (rows.length < PAGE) return;
      }
    };

    await pageThrough(
      "raw_inputs",
      "id",
      "id, transcript, text_body",
      (r) => `${r.transcript ?? ""} ${r.text_body ?? ""}`,
    );
    await pageThrough(
      "material",
      "moment_id",
      `moment_id, ${SOURCE_FIELDS.join(", ")}`,
      (r) => Object.values(r).join(" "),
    );

    const receipts = await db.from("library_sections").select("body").eq("key", "receipts")
      .maybeSingle();
    if (receipts.data?.body) {
      for (const n of extractNumbers(String(receipts.data.body))) out.add(n);
    }

    return out;
  } catch (err) {
    await logEvent(db, "comment_figure_screen_unavailable", "warn", {
      error: err instanceof Error ? err.message : String(err),
      means: "Comments from this run carry a figures_not_checked flag rather than a silent pass.",
    }).catch(() => {});
    return null;
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ── Telling him ──────────────────────────────────────────────────────────── */

/**
 * ONE notice per run, built from an accumulated list — the shape worker-ops uses.
 *
 * Never one per post. `system_status` reads fifteen unread notices, so four posts a day for four
 * days would push everything else out of his view, and the thing it would push out first is the
 * approval that actually blocks the pipeline.
 */
async function announce(db: SupabaseClient, d: Drafted): Promise<void> {
  const lines = [
    `${d.options} comment option(s) are waiting, across ${d.posts} post(s) from your list.`,
    "",
    ...d.headlines,
  ];
  if (d.flagged > 0) {
    lines.push(
      "",
      `${d.flagged} of them carry a flag — a name nobody cleared, the poster's own wording, or ` +
        `a length outside the band. Nothing is blocked; read the flag and decide.`,
    );
  }
  if (d.remaining > 0) {
    lines.push("", `${d.remaining} more post(s) are stored and undrafted. The next run takes them.`);
  }
  lines.push(
    "",
    "These are UNCHECKED: no gate, no claim ledger, no shingle guard reads a comment. Read any " +
      "number in one before you use it.",
  );

  await notice(db as SupabaseClient, "comments_ready", lines.join("\n"), {
    severity: d.flagged > 0 ? "warn" : "info",
    actedOn: ["list_comment_options", "record_comment_used"],
  });
}
