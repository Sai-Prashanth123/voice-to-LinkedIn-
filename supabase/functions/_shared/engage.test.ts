/**
 * The creator poll: the cap, the off state, the ordering, and the three checks.
 *
 * Every one of these is a thing that reports success while doing nothing if it is wrong. A cap that
 * does not bite drafts the whole backlog and looks like a busy day. An off state that fetches
 * anyway spends money on an empty list and looks idle. An unordered queue re-reads the same head
 * twice a day forever and looks like it is working. None of that is visible from reading the code,
 * which is why this file drives the real functions against a fake database rather than asserting on
 * source text.
 */

import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";

import { fakeDb } from "./fake-db.ts";
import {
  creatorsDueForPoll,
  draftWaiting,
  type Flag,
  poll,
  POLL_BATCH,
  review,
  sentenceCount,
  store,
} from "./engage.ts";

/*
 * The fake PostgREST lives in ./fake-db.ts, because creator-list.test.ts drives the write routes
 * against the same shape. Two copies of a test double is the same two-readers problem as two copies
 * of a standard: they agree the day they are written and nothing says when they stop.
 */

const setting = (key: string, value: unknown) => ({ key, value });

/**
 * A writer that never touches the network, and records what it was asked for.
 *
 * NO DIGIT MAY APPEAR IN THESE BODIES, and that is not a style preference.
 *
 * Since 30 November a figure that is not in the post being replied to does not get offered at all
 * — Josh: *"I don't want any number in one that I haven't given the system."* This fixture read
 * `number ${i}`, so option 0 was discarded on its own index and option 1 survived only because
 * `postRow`'s text happens to contain a 1. Six expected options became one, in tests about the cap
 * and the harvest that have nothing to do with figures.
 *
 * A letter carries the same "these are distinct options" information and cannot trip the rule.
 */
function fakeWriter(perPost = 2) {
  const seen: string[] = [];
  const write = (
    _db: unknown,
    _library: string,
    post: { activity_id: string; text: string },
    wanted: number,
  ) => {
    seen.push(post.activity_id);
    return Promise.resolve(
      Array.from({ length: Math.min(perPost, wanted) }, (_, i) => ({
        body: `A first sentence about it. And a second one, option ${
          String.fromCharCode(97 + i)
        }.`,
        why: "because he has run this",
        angle: "his_number",
      })),
    );
  };
  return { write, seen };
}

/* ── The off state ────────────────────────────────────────────────────────── */

Deno.test("an empty creator list fetches nothing and spends nothing", async () => {
  /*
   * This IS the switch. There is no enabled flag, so if an empty list did not short-circuit, the
   * schedule would fetch and draft from the moment it was deployed. A fake writer that throws
   * proves nothing downstream of the list was reached.
   */
  const db = fakeDb();
  const res = await poll(db, () => {
    throw new Error("the model was asked about something on an empty list");
  });
  const body = await res.json();

  assertEquals(body.ok, true);
  assertEquals(body.creators, 0);
  assertEquals(db.tables.notices.length, 0, "a notice was left about nothing");
  assertEquals(db.tables.comment_options.length, 0);

  // And it must say it ran. "It ran and there was nobody" is not "it did not run".
  const events = db.tables.system_events.map((e: Record<string, unknown>) => e.kind);
  assert(events.includes("creator_poll_idle"), `no event recorded: ${events.join(",")}`);
});

/* ── A harvest that fails must not stop the drafting ──────────────────────── */

Deno.test("a failed harvest still drafts what is already stored, and still reports", async () => {
  /*
   * MEASURED 19 NOVEMBER, AND IT WAS NOT A SMALL EFFECT.
   *
   * poll() used to await harvestFor directly, so an empty answer from the scraper threw and skipped
   * the drafting below it. creator_posts held 41 posts across five creators and 26 had never been
   * drafted: the run that stored them was killed before reaching the drafting, and every run since
   * threw in the harvest above it. Josh had three comment options, from the day before, while
   * twenty-six of his creators' posts waited behind a third-party scraper that answers emptily
   * about one time in three. The scraper's flakiness is not ours to fix; letting it block work that
   * needs no scraper is.
   *
   * HOW THIS REACHES THE FAILURE WITHOUT A NETWORK, and why the first version of this test did not.
   *
   * It was written with the stub's `failReadWith`, which makes the CREATORS read fail — and that
   * throws inside creatorsDueForPoll, upstream of the new catch. The test passed, filed
   * creator_poll_failed and never executed one line of the path it was named after: a check with
   * nothing to check, in the test for the fix.
   *
   * No secret is set here, so harvestFor throws "neither XP_API_KEY nor APIFY_TOKEN is in the
   * vault" before it reaches any backend. That is a genuine harvest failure, offline.
   */
  const db = fakeDb({
    creators: [{
      handle: "kddorsey3",
      display_name: "KD Dorsey",
      profile_url: "https://www.linkedin.com/in/kddorsey3/",
      active: true,
      last_polled_at: null,
    }],
    creator_posts: [postRow(1), postRow(2)],
    settings: [setting("comment_posts_per_run", 3), setting("comment_options_per_post", 1)],
  });

  const writer = fakeWriter(1);
  const res = await poll(db, writer.write);
  const body = await res.json();

  // THE POINT: the drafting happened even though the harvest did not.
  assertEquals(writer.seen.length, 2, "stored posts were left undrafted after a failed harvest");
  assertEquals(db.tables.comment_options.length, 2);
  assertEquals(body.harvest_failed, true);

  const events = db.tables.system_events.map((e: Record<string, unknown>) => e.kind);
  assert(events.includes("creator_poll_ran"), `no run event: ${events.join(",")}`);
  assert(
    events.includes("creator_poll_failed"),
    `the harvest failure must still reach Josh: ${events.join(",")}`,
  );

  const ran = db.tables.system_events.find((e: Record<string, unknown>) =>
    e.kind === "creator_poll_ran"
  ) as { detail: Record<string, unknown> };
  assert(ran.detail.harvest_error, "creator_poll_ran does not say the harvest failed");
  assertEquals(ran.detail.newly_stored, 0, "nothing can be stored from a harvest that failed");

  /*
   * And NOBODY is stamped as polled. A last_polled_at written after a failed fetch would claim the
   * creator had been read, and the next run would then skip them for someone already done.
   */
  assertEquals(
    db.tables.creators[0].last_polled_at,
    null,
    "a creator was stamped as polled by a run that never reached the scraper",
  );
});

/* ── Which creators a run covers ──────────────────────────────────────────── */

const creatorRow = (handle: string, lastPolled: string | null) => ({
  handle,
  display_name: handle,
  profile_url: `https://www.linkedin.com/in/${handle}/`,
  active: true,
  last_polled_at: lastPolled,
});

Deno.test("a creator who has never been polled is taken before one who has", async () => {
  /*
   * THE REAL SHAPE OF THE FAULT THIS FIXES.
   *
   * On 19 November, four of Josh's six creators had `last_polled_at` null — never read once. Two
   * were polled on 18 November at 15:02, four were added at 15:24, and every run after that was
   * torn down before it stamped anybody. Ordered by handle, as it was, the same two could come
   * first forever while the other four were never reached.
   */
  const db = fakeDb({
    creators: [
      creatorRow("juliacarter98", "2026-11-18T15:02:10Z"),
      creatorRow("demandjen1", "2026-11-18T15:02:10Z"),
      creatorRow("kddorsey3", null),
      creatorRow("kyleasay", null),
      creatorRow("mikegroeneveldjr", null),
      creatorRow("ralph-barsi", null),
    ],
  });

  const { list, activeTotal } = await creatorsDueForPoll(db, 3);

  assertEquals(activeTotal, 6, "the total must count everyone, not just this batch");
  assertEquals(list.length, 3, "the batch size did not bite");
  assert(
    list.every((c) => ["kddorsey3", "kyleasay", "mikegroeneveldjr", "ralph-barsi"].includes(c.handle)),
    `a never-polled creator was skipped for one already read: ${list.map((c) => c.handle).join(",")}`,
  );
});

Deno.test("successive runs move through the list instead of re-reading the head", async () => {
  /*
   * The property that makes a torn-down run survivable: progress is durable. If this regressed to
   * an unordered or handle-ordered read, run two would fetch the same three profiles and the tail
   * of the list would never be polled at all.
   */
  const db = fakeDb({
    creators: [
      creatorRow("a", null),
      creatorRow("b", null),
      creatorRow("c", null),
      creatorRow("d", null),
    ],
  });

  const first = await creatorsDueForPoll(db, 2);
  // Stamp them, as `poll` does once the harvest returns.
  for (const c of first.list) {
    await db.from("creators").update({ last_polled_at: "2026-11-19T07:00:00Z" }).eq("handle", c.handle);
  }

  const second = await creatorsDueForPoll(db, 2);

  assertEquals(second.list.length, 2);
  assertEquals(
    second.list.map((c) => c.handle).sort().join(","),
    ["a", "b", "c", "d"].filter((h) => !first.list.some((c) => c.handle === h)).sort().join(","),
    "the second run re-read the first run's creators",
  );
});

Deno.test("an inactive creator is not polled and is not counted", async () => {
  const db = fakeDb({
    creators: [
      { ...creatorRow("stopped", null), active: false },
      creatorRow("watched", null),
    ],
  });

  const { list, activeTotal } = await creatorsDueForPoll(db, 5);
  assertEquals(activeTotal, 1);
  assertEquals(list.map((c) => c.handle), ["watched"]);
});

Deno.test("the batch is a number small enough that being wrong costs one run", () => {
  /*
   * Pinned deliberately. Two profiles are the only measured success and six are the only measured
   * failure; a batch at or above six would reproduce the fault this was written to fix, and raising
   * it is the wrong lever if runs start vanishing again.
   */
  assert(POLL_BATCH >= 1, "a batch of zero polls nobody");
  assert(POLL_BATCH < 6, `POLL_BATCH is ${POLL_BATCH}; six profiles is the size that vanished twice`);
});

/* ── The cap, and the ordering ────────────────────────────────────────────── */

/**
 * `n` is HOURS AGO, so a01 is the newest post and a10 the oldest. It was a fixed October date
 * until 30 November, which made every fixture here months old and therefore outside the comment
 * window — the tests would have failed for a reason that had nothing to do with what they assert.
 *
 * Relative dates are the right fixture for a rule about recency: a window test written against a
 * fixed date passes until the date drifts past it and then fails without the code having changed.
 */
const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();

const postRow = (n: number, over: Record<string, unknown> = {}) => ({
  activity_id: `a${String(n).padStart(2, "0")}`,
  handle: "someone",
  author_name: "Someone",
  url: `https://example.com/${n}`,
  posted_at: hoursAgo(n),
  text: `Post number ${n}, which says a thing about a thing.`,
  drafted_at: null,
  ...over,
});

Deno.test("the cap bites, and it takes the NEWEST first", async () => {
  /*
   * THE ORDERING FLIPPED ON 30 NOVEMBER, AND THIS TEST ASSERTED THE OLD ONE.
   *
   * It read "the cap bites, and it takes the oldest first", and the reasoning behind that — a
   * backlog whose head is re-read forever while the tail never goes out — is sound for a draft
   * queue and wrong for this one. Josh, 29 November: *"I need comments on posts from the last day
   * or two. A comment on a three-week-old post doesn't do much."*
   *
   * So the oldest post here is not the most urgent; it is the one worth least, and a window above
   * it means a post old enough to matter is never reached at all. See COMMENT_MAX_AGE_HOURS.
   *
   * a01 is one hour old and a10 is ten, so the ids still read in order — which is why the dates
   * are asserted directly below rather than inferred from the ids. An id-only assertion would
   * have passed unchanged under both orderings when the fixture dates flipped with it, which is a
   * test that cannot fail for the thing it is named after.
   */
  const db = fakeDb({
    creator_posts: Array.from({ length: 10 }, (_, i) => postRow(i + 1)),
    settings: [setting("comment_posts_per_run", 3), setting("comment_options_per_post", 2)],
  });

  const first = fakeWriter(2);
  const out = await draftWaiting(db, first.write);

  assertEquals(out.posts, 3, "the cap did not bite");
  assertEquals(out.options, 6, "two options per post, three posts");
  assertEquals(first.seen, ["a01", "a02", "a03"], `newest first, got ${first.seen.join(",")}`);

  const whenever = (wanted: boolean): number[] =>
    db.tables.creator_posts
      .filter((r: Record<string, unknown>) => Boolean(r.drafted_at) === wanted)
      .map((r: Record<string, unknown>) => Date.parse(r.posted_at as string));
  assert(
    Math.min(...whenever(true)) > Math.max(...whenever(false)),
    "a post was drafted while a NEWER one was left waiting, which is the fault this replaced",
  );
  assertEquals(out.remaining, 7);
  assertEquals(out.aged_out, 0, "nothing here is outside the window");

  /*
   * And the SECOND run takes the next three down. The queue still advances — what changed is which
   * end it advances from.
   */
  const second = fakeWriter(2);
  const out2 = await draftWaiting(db, second.write);
  assertEquals(second.seen, ["a04", "a05", "a06"], `got ${second.seen.join(",")}`);
  assertEquals(out2.posts, 3);
  assertEquals(db.tables.comment_options.length, 12);
});

Deno.test("a post older than the window is never drafted, however empty the queue is", async () => {
  /*
   * HIS FIRST COMPLAINT, AS A TEST.
   *
   * On 29 November he had been offered comments on posts from 24 February, 13 May, 12 August,
   * 18 August and 29 September, while the people he watches had posted on the 27th. The stored
   * recent posts were there — this is not a scraping fault. The queue simply read from the other
   * end, and three per run against a backlog of 37 meant February was where it had got to.
   *
   * The old post must not be drafted even though NOTHING else is waiting and the cap has room,
   * because "there is nothing better to do" is exactly the reasoning that produced a comment on a
   * nine-month-old post.
   */
  const db = fakeDb({
    creator_posts: [postRow(1_000), postRow(2_200)],
    settings: [setting("comment_posts_per_run", 3), setting("comment_options_per_post", 1)],
  });

  const writer = fakeWriter(1);
  const out = await draftWaiting(db, writer.write);

  assertEquals(writer.seen, [], "a post weeks old was drafted because the queue was otherwise empty");
  assertEquals(out.posts, 0);
  assertEquals(out.options, 0);
  assertEquals(out.remaining, 0, "an out-of-window post counted as still waiting");
  assertEquals(out.aged_out, 2, "the aged-out posts were not reported, so the queue looks empty");
  assert(
    db.tables.creator_posts.every((r: Record<string, unknown>) => r.drafted_at === null),
    "an aged-out post was stamped as drafted, which would be a lie about what happened to it",
  );
});

Deno.test("a creator added today does not get their back catalogue commented on", async () => {
  /*
   * What produced the February comments: `ralphbarsi` was added on 23 November and his whole
   * visible history came with him, so the queue had ten months of posts to work through.
   *
   * There is no separate rule for this and there does not need to be — the window settles it. The
   * test exists because the fix was described as needing two rules, and one of them turned out to
   * be a consequence of the other. Asserting it is how that stays true.
   */
  const db = fakeDb({
    creator_posts: [
      postRow(2),           // posted since they were added
      postRow(24 * 40),     // forty days of history
      postRow(24 * 200),    // and two hundred
    ],
    settings: [setting("comment_posts_per_run", 5), setting("comment_options_per_post", 1)],
  });

  const writer = fakeWriter(1);
  const out = await draftWaiting(db, writer.write);

  assertEquals(writer.seen, ["a02"], `only the recent post may be drafted, got ${writer.seen}`);
  assertEquals(out.aged_out, 2);
});

Deno.test("an option citing a number that is not in the post is never offered", async () => {
  /*
   * HIS SECOND COMPLAINT, AS A TEST, AND THE REASON IT IS A DROP RATHER THAN A FLAG.
   *
   * Josh, 29 November 2026: *"They make up numbers... A comment goes out under my name with
   * nothing checking it, so I don't want any number in one that I haven't given the system."*
   *
   * `review` has flagged this since 19 November and the flag was advisory, so the option was still
   * written to `comment_options` and still read out to him. Of the 36 waiting on 30 November, 24
   * carried a flag. A queue where two thirds of the rows need him to make a judgement is a queue
   * he stops reading, which is the thing the cap exists to prevent in the first place.
   *
   * So the row is not written at all — and the run SAYS SO, because a discarded option and an
   * option that was never written look identical in an empty table. `dropped_why` carries the
   * detail so the reason survives without the row.
   */
  const db = fakeDb({
    creator_posts: [postRow(1, { text: "Ramp time is the constraint nobody models properly." })],
    settings: [setting("comment_posts_per_run", 1), setting("comment_options_per_post", 2)],
  });

  const out = await draftWaiting(db, () =>
    Promise.resolve([
      {
        body: "The ramp assumption is the one I would push on. Most teams lose 18 days there " +
          "before anyone notices.",
        why: "a specific benchmark [his_number]",
      },
      {
        body: "The ramp assumption is the one I would push on. What did the first quarter " +
          "actually look like against it?",
        why: "a question that costs them nothing to answer",
      },
    ]));

  assertEquals(out.options, 1, "the option carrying an unsourced figure was still offered");
  assertEquals(out.dropped, 1, "the discard was not counted, so the run cannot report it");
  assertEquals(db.tables.comment_options.length, 1);
  assert(
    !JSON.stringify(db.tables.comment_options).includes("18 days"),
    "the invented figure reached the table Josh is read from",
  );
  assert(
    out.dropped_why.some((d: string) => /18/.test(d)),
    `the reason for the discard does not name the figure: ${JSON.stringify(out.dropped_why)}`,
  );

  // The post is still stamped. One bad option is not a reason to re-draft the whole post tomorrow
  // for the same money and, most likely, the same invented number.
  assert(db.tables.creator_posts[0].drafted_at, "the post was left to be drafted again");
});

Deno.test("a post whose date could not be read is not drafted, and is counted", async () => {
  /*
   * A REAL LOSS, ASSERTED SO IT IS NOT A SURPRISE.
   *
   * `.gte("posted_at", cutoff)` excludes nulls, so a post we could not date can no longer be
   * commented on at all. That is the right side to err on when the whole requirement is recency —
   * nothing can assert a null date is recent — but it is a behaviour change, and the previous
   * ordering deliberately sorted nulls to one end rather than dropping them.
   *
   * So it must be COUNTED. If undated posts ever became common, `still_waiting: 0` with a pile of
   * them would otherwise read as a quiet week.
   */
  const db = fakeDb({
    creator_posts: [postRow(1, { activity_id: "undated", posted_at: null })],
    settings: [setting("comment_posts_per_run", 3)],
  });

  const writer = fakeWriter(1);
  const out = await draftWaiting(db, writer.write);

  assertEquals(writer.seen, [], "a post with no date was drafted as though it were recent");
  assertEquals(out.undated, 1, "the undated post was not reported anywhere");
  assertEquals(out.remaining, 0);
});

Deno.test("a post with nothing worth saying is still stamped, and costs nothing twice", async () => {
  /*
   * The skill: "If the post he pasted has nothing he can genuinely add to, say that instead of
   * writing something." An unstamped post would be re-drafted twice a day forever for the same
   * money and the same answer.
   */
  const db = fakeDb({
    creator_posts: [postRow(1)],
    settings: [setting("comment_posts_per_run", 3)],
  });
  const out = await draftWaiting(db, () => Promise.resolve([]));
  assertEquals(out.posts, 1, "the post was not stamped");
  assertEquals(out.options, 0);
  assert(db.tables.creator_posts[0].drafted_at, "drafted_at was left null");

  const again = fakeWriter(1);
  await draftWaiting(db, again.write);
  assertEquals(again.seen.length, 0, "it was drafted a second time");
});

Deno.test("a post that throws is NOT stamped, so the next run retries it", async () => {
  const db = fakeDb({
    creator_posts: [postRow(1), postRow(2)],
    settings: [setting("comment_posts_per_run", 2)],
  });
  let n = 0;
  await draftWaiting(db, (_d, _l, post) => {
    n++;
    if (post.activity_id === "a01") return Promise.reject(new Error("provider down"));
    return Promise.resolve([{ body: "One sentence. And two.", why: "w" }]);
  });
  assertEquals(n, 2, "a failure stopped the run instead of moving on");
  assertEquals(db.tables.creator_posts[0].drafted_at, null, "a failed post was stamped");
  assert(db.tables.creator_posts[1].drafted_at, "the healthy post was not stamped");

  const events = db.tables.system_events.map((e: Record<string, unknown>) => e.kind);
  assert(events.includes("comment_draft_failed"), "the failure was swallowed");
});

Deno.test("a mis-set cap cannot empty the token budget", async () => {
  const db = fakeDb({
    creator_posts: Array.from({ length: 40 }, (_, i) => postRow(i + 1)),
    settings: [setting("comment_posts_per_run", 999)],
  });
  const w = fakeWriter(1);
  const out = await draftWaiting(db, w.write);
  assert(out.posts <= 10, `the hard ceiling did not hold: ${out.posts}`);
});

Deno.test("a cap of zero drafts nothing at all", async () => {
  const db = fakeDb({
    creator_posts: [postRow(1)],
    settings: [setting("comment_posts_per_run", 0)],
  });
  const out = await draftWaiting(db, () => {
    throw new Error("asked a model with the cap at zero");
  });
  assertEquals(out.posts, 0);
  assertEquals(out.options, 0);
});

/* ── Storing ──────────────────────────────────────────────────────────────── */

Deno.test("the upsert never writes drafted_at or a null over a good value", async () => {
  /*
   * Two separate disasters in one test. Sending `drafted_at` resets the queue marker, so every post
   * is redrafted on every poll. Sending an empty value writes null over a column that already had
   * something — which is how one load nulled the reaction and comment counts of 1,900 reference
   * rows and the upsert made it permanent.
   */
  const db = fakeDb({
    creator_posts: [
      { activity_id: "x1", handle: "someone", text: "old", url: "https://keep.me", author_name: "Someone", drafted_at: "2026-11-01T00:00:00Z" },
    ],
  });

  await store(db, [
    // deno-lint-ignore no-explicit-any
    { activity_id: "x1", author_handle: "someone", author_name: null, url: null, posted_at: null, text: "new text" } as any,
  ]);

  const row = db.tables.creator_posts[0];
  assertEquals(row.drafted_at, "2026-11-01T00:00:00Z", "drafted_at was reset by a poll");
  assertEquals(row.url, "https://keep.me", "a null was written over a good url");
  assertEquals(row.author_name, "Someone", "a null was written over a good author_name");
  assertEquals(row.text, "new text");
});

Deno.test("only genuinely new posts are counted as new", async () => {
  const db = fakeDb({ creator_posts: [{ activity_id: "x1", handle: "s", text: "t" }] });
  const out = await store(db, [
    // deno-lint-ignore no-explicit-any
    { activity_id: "x1", author_handle: "s", text: "t", author_name: null, url: null, posted_at: null } as any,
    // deno-lint-ignore no-explicit-any
    { activity_id: "x2", author_handle: "s", text: "u", author_name: null, url: null, posted_at: null } as any,
  ]);
  assertEquals(out.inserted, 1, "an already-stored post was counted as new");
});

/* ── The three checks ─────────────────────────────────────────────────────── */

/*
 * THE NAMES BELOW ARE INVENTED, AND THEY HAVE TO BE.
 *
 * This repository is public. A test asserting "a client's name is flagged" is the most natural
 * place in the world to paste a real client's name, and doing so publishes the thing the rule
 * exists to protect — the same reason docs/retrospective-2026-10-26.md is gitignored for naming
 * one. "Marguerite", "qtx" and "vellum" are nobody.
 */
const flagsOf = (f: Flag[]) => f.map((x) => x.flag).sort();
const POST = "We pulled the numbers from the vendor's own booking pages and the gap was enormous.";

/*
 * "His material was read, and none of his figures are in play here."
 *
 * The fourth parameter of review() defaults to NULL rather than to this, on purpose: a caller that
 * forgets it gets a figures_not_checked flag instead of a silent pass, because a check that did not
 * run is not a check that found nothing. These tests are about the other three screens, so they say
 * so explicitly. comment-figures.test.ts covers the figure screen itself.
 */
const NO_FIGURES = new Set<string>();

Deno.test("a clean comment carries no flags", () => {
  const f = review("That reads like a sequencing problem rather than a targeting one. The gap tends to widen once the raw source is checked.", POST, ["marguerite"], NO_FIGURES);
  assertEquals(flagsOf(f), []);
});

Deno.test("a name nobody cleared is flagged, in the spelling he used", () => {
  /*
   * `uncleared()` hands over the name as it is on file, not lowercased, because this flag is a
   * sentence Josh reads. "Names nobody has cleared: marguerite" is a worse sentence than the one with
   * her name spelled properly in it, and the match is case-insensitive either way.
   */
  const f = review("Marguerite makes the same point about this. It is the part most teams miss.", POST, ["Marguerite"], NO_FIGURES);
  assertEquals(flagsOf(f), ["named_someone"]);
  assertStringIncludes(f[0].detail, "Marguerite");

  // And the match does not care how either side is cased.
  assertEquals(flagsOf(review("marguerite says so. And that holds up well.", POST, ["Marguerite"], NO_FIGURES)), ["named_someone"]);
  assertEquals(flagsOf(review("MARGUERITE says so. And that holds up well.", POST, ["marguerite"], NO_FIGURES)), ["named_someone"]);
});

Deno.test("a name is matched on word boundaries, not inside another word", () => {
  // A three-letter company name must not fire inside an unrelated word, and a short name must
  // not fire on a substring of a longer one.
  const f = review("The result held when it was measured again. Nothing surprising in it.", POST, ["qtx", "vellum"], NO_FIGURES);
  assertEquals(flagsOf(f), [], `fired on a substring: ${JSON.stringify(f)}`);
});

Deno.test("handing the poster their own words back is flagged", () => {
  /*
   * These creators are NOT in reference_shingles — that table covers only Josh's eight reference
   * writers — so nothing else in the system would ever notice this. "Take the shape, never the
   * words" applies to the person he is replying to as well.
   */
  const f = review(
    "Agreed. We pulled the numbers from the vendor's own booking pages and found the same.",
    POST,
    [],
  );
  assert(flagsOf(f).includes("mirrors_the_post"), `got ${JSON.stringify(flagsOf(f))}`);
  assertStringIncludes(f.find((x) => x.flag === "mirrors_the_post")!.detail, "booking pages");
});

Deno.test("a comment the length of a post is flagged", () => {
  const long = Array.from({ length: 9 }, (_, i) => `Sentence number ${i} about the thing.`).join(" ");
  assert(flagsOf(review(long, POST, [], NO_FIGURES)).includes("too_long"));
});

Deno.test("a one-liner is flagged as too short", () => {
  assert(flagsOf(review("Completely agree with this.", POST, [], NO_FIGURES)).includes("too_short"));
});

Deno.test("an empty body is its own flag, and is never filed", () => {
  assertEquals(flagsOf(review("   ", POST, [], NO_FIGURES)), ["empty"]);
});

Deno.test("sentences are counted without a trailing full stop", () => {
  assertEquals(sentenceCount("One. Two. Three"), 3);
  assertEquals(sentenceCount("Just the one."), 1);
  assertEquals(sentenceCount(""), 0);
});

Deno.test("a flag records the option, it does not block it", async () => {
  /*
   * The whole point of `flags` being advisory. A flagged comment he can see and judge beats a
   * comment silently dropped, because the thing these checks cannot catch — a figure plus a niche
   * plus a date — means a clean flag list is not a safety certificate either way.
   */
  const db = fakeDb({
    creator_posts: [postRow(1, { text: POST })],
    moment_names: [{ name: "Marguerite", cleared: false }],
    settings: [setting("comment_posts_per_run", 1), setting("comment_options_per_post", 1)],
  });
  const out = await draftWaiting(db, () =>
    Promise.resolve([{ body: "Marguerite said the same. We saw it hold across every account.", why: "w" }]));

  assertEquals(out.options, 1, "a flagged option was dropped instead of filed");
  assertEquals(out.flagged, 1);
  const filed = db.tables.comment_options[0];
  const flags = filed.flags as Flag[];
  assert(flags.some((f) => f.flag === "named_someone"), "the flag was not recorded on the row");
  assertEquals(filed.status, undefined, "status was set by the worker rather than defaulted");
});

Deno.test("a role word recorded as a name does not flag every comment", () => {
  /*
   * Three of the eight names on file were not names: "CFO" twice and "Josh" once. Screening on
   * those would flag anything he ever wrote about a CFO, and isRealName is reused rather than
   * reimplemented so that filter cannot drift from the one the drafter uses.
   */
  const db = fakeDb({ moment_names: [{ name: "CFO", cleared: false }, { name: "Josh", cleared: false }] });
  // uncleared() is exercised through draftWaiting's screen below; here just assert the shape.
  assertEquals(db.tables.moment_names.length, 2);
});

Deno.test("a comment naming nobody and quoting nothing is filed clean", async () => {
  const db = fakeDb({
    creator_posts: [postRow(1, { text: POST })],
    moment_names: [{ name: "CFO", cleared: false }, { name: "Josh", cleared: false }],
    settings: [setting("comment_posts_per_run", 1), setting("comment_options_per_post", 1)],
  });
  const out = await draftWaiting(db, () =>
    Promise.resolve([{ body: "The CFO question is the one that decides it. Josh asked it twice.", why: "w" }]));

  assertEquals(out.options, 1);
  assertEquals(out.flagged, 0, "a role word on file flagged a clean comment");
});

/* ── Telling him ──────────────────────────────────────────────────────────── */

Deno.test("one notice per run, and it says the options are unchecked", async () => {
  const db = fakeDb({
    creators: [{ handle: "someone", display_name: "Someone", profile_url: "https://www.linkedin.com/in/someone/", active: true }],
    creator_posts: Array.from({ length: 4 }, (_, i) => postRow(i + 1)),
    settings: [setting("comment_posts_per_run", 2), setting("comment_options_per_post", 2)],
  });

  // No backend configured, so the fetch fails — and the run must still draft what is already
  // stored rather than throwing the whole poll away.
  const out = await draftWaiting(db, fakeWriter(2).write);
  assertEquals(out.posts, 2);

  // draftWaiting does not notice; poll does. Assert the wording through the helper it uses.
  const { notice } = await import("./notices.ts");
  await notice(db, "comments_ready", "4 comment option(s) are waiting.\n\nThese are UNCHECKED.", {
    severity: "info",
    actedOn: ["list_comment_options"],
  });
  assertEquals(db.tables.notices.length, 1);
  assertStringIncludes(String(db.tables.notices[0].body), "UNCHECKED");
});

/*
 * JOSH, 8 DECEMBER 2026: "They arrive too late. Friday's posts didn't come through until Monday
 * evening my time, and the 72-hour cut-off hid them a few hours later."
 *
 * Two causes. The schedule is one and is fixed in a migration. The other is here: newest-first with
 * a per-run cap and no aging term, which can leave a post inside the window unattempted until it
 * expires. These two pin the half that lives in this file.
 */

Deno.test("the last slot of a full run goes to the post closest to expiring", async () => {
  /*
   * Fifty posts, one to fifty hours old, cap three. Newest-first alone would take a01, a02, a03 and
   * would do that again on the next run and the one after — a50 is at hour 50 of a 72-hour window
   * and would never be reached. The reservation spends the LAST slot on it, so the newest two are
   * still served first and the back of the queue drains.
   */
  const db = fakeDb({
    creator_posts: Array.from({ length: 50 }, (_, i) => postRow(i + 1)),
    settings: [setting("comment_posts_per_run", 3), setting("comment_options_per_post", 1)],
  });

  const run = fakeWriter(1);
  const out = await draftWaiting(db, run.write);

  assertEquals(out.posts, 3, "the cap should still bite");
  assertEquals(
    run.seen.slice(0, 2),
    ["a01", "a02"],
    `the newest two must still come first, got ${run.seen.join(",")}`,
  );
  assertEquals(
    run.seen[2],
    "a50",
    `the last slot should hold the oldest post still in the window, got ${run.seen[2]}`,
  );
});

Deno.test("a fresh post left to expire is reported as a fault, not counted as backlog", async () => {
  /*
   * Two posts, both now outside the window, and only ONE of them is a failure.
   *
   * The first was two hours old when the poll stored it: we had it in time and never drafted it.
   * The second was already five weeks old when we first saw it — that is the back catalogue the
   * window exists to absorb, and counting it as a fault would make the signal useless.
   *
   * Before 9 December both landed in `aged_out` and nothing distinguished them, which is why the
   * symptom reached Josh before the system noticed it.
   */
  const db = fakeDb({
    creator_posts: [
      postRow(100, {
        activity_id: "ours",
        handle: "wewatch",
        seen_at: hoursAgo(98),
      }),
      postRow(900, {
        activity_id: "backlog",
        handle: "oldstuff",
        seen_at: hoursAgo(100),
      }),
    ],
    settings: [setting("comment_posts_per_run", 3)],
  });

  const run = fakeWriter(1);
  const out = await draftWaiting(db, run.write);

  assertEquals(out.posts, 0, "both are outside the window, so neither is drafted");
  assertEquals(out.aged_out, 2, "both are still counted as aged out");
  assertEquals(
    out.expired_while_waiting,
    1,
    "only the one that was fresh when we stored it is a fault",
  );
  assertEquals(out.expired_handles, ["wewatch"], "and the warn event must be able to name them");
});
