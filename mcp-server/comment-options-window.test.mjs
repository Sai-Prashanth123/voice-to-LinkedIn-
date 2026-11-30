/**
 * `list_comment_options`, EXECUTED — because the fault Josh reported lived on this side too.
 *
 * WHAT HE SAW, 29 November 2026
 *
 *   "They're on old posts, not new ones. The poll's running, but the newest post with comments is
 *    from 10 November, while the people I'm watching have posted as recently as the 27th. For
 *    Ralph Barsi it went back to posts from February."
 *
 * Two separate causes, and fixing either alone leaves him with the complaint:
 *
 *   worker-engage drafted the OLDEST undrafted post first, deliberately, so a backlog drained.
 *   this tool ordered by `comment_options.created_at` — when the COMMENT was written, not when the
 *   POST was. So a comment drafted this morning about a February post sat at the top of the list.
 *
 * The second one also decides what happens to the 36 options that already exist on stale posts.
 * They are suppressed here rather than deleted or marked `discarded`, because `discarded` means HE
 * passed it over and he never saw most of them — recording that would be a fabrication about his
 * behaviour, in the one field this feature uses to learn whether it is worth running at all.
 *
 * Driven against a fake `db.select` rather than asserted on source text: the ordering, the window
 * and the suppression count are all things that can be individually right and jointly wrong.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { readTools } from "./tools/read.mjs";

const tool = readTools.find((t) => t.name === "list_comment_options");

const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();

/**
 * Answers the three reads the handler makes, in the shape `db.select(table, query)` returns.
 *
 * `creator_posts` honours the `posted_at: "gte.<iso>"` filter, because that filter IS the window
 * and a stub that ignored it would let every one of these tests pass while the handler did nothing.
 */
function fakeDb({ posts = [], options = [], settings = {} } = {}) {
  const reads = [];
  return {
    reads,
    select(table, query = {}) {
      reads.push({ table, query });
      if (table === "settings") {
        const key = String(query.key ?? "").replace(/^eq\./, "");
        return Promise.resolve(key in settings ? [{ value: settings[key] }] : []);
      }
      if (table === "creators") return Promise.resolve([{ handle: "someone" }]);
      if (table === "creator_posts") {
        let rows = posts;
        const gte = String(query.posted_at ?? "").replace(/^gte\./, "");
        if (gte) rows = rows.filter((p) => p.posted_at >= gte);
        return Promise.resolve(
          [...rows].sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1)),
        );
      }
      if (table === "comment_options") {
        let rows = options;
        if (query.status === "eq.offered") rows = rows.filter((o) => o.status === "offered");
        return Promise.resolve(rows);
      }
      return Promise.resolve([]);
    },
  };
}

const post = (id, hours) => ({
  activity_id: id,
  handle: "someone",
  author_name: "Someone",
  url: `https://example.com/${id}`,
  posted_at: hoursAgo(hours),
  text: `A post about a thing, ${id}.`,
});

const option = (id, activity_id, over = {}) => ({
  id,
  activity_id,
  body: "A first sentence. And a second one.",
  why: "the mechanism behind it",
  flags: [],
  status: "offered",
  created_at: hoursAgo(1),
  ...over,
});

test("a comment on a post from February is not offered, however recently it was drafted", async () => {
  const db = fakeDb({
    posts: [post("feb", 24 * 270), post("fresh", 4)],
    // The stale one is drafted MORE RECENTLY, which is exactly how it reached the top of the list.
    options: [option(1, "feb", { created_at: hoursAgo(0) }), option(2, "fresh", { created_at: hoursAgo(20) })],
  });

  const out = await tool.handler({}, { db });

  assert.equal(out.waiting, 1, "a comment on a nine-month-old post was still offered");
  assert.equal(out.suppressed_as_stale, 1);
  assert.equal(out.groups.length, 1);
  assert.equal(out.groups[0].post.handle, "someone");
  assert.equal(out.groups[0].options[0].option_id, 2, "the fresh post's option was not the one kept");
});

test("the newest POST comes first, not the newest comment", async () => {
  /*
   * The ordering bug in one assertion. Both posts are inside the window, so nothing is suppressed
   * and the only thing being tested is which end the list starts from. The option on the OLDER
   * post is drafted later, so an order by `comment_options.created_at` puts it first — which is
   * what he was reading.
   */
  const db = fakeDb({
    posts: [post("older", 60), post("newer", 2)],
    options: [
      option(1, "older", { created_at: hoursAgo(0) }),
      option(2, "newer", { created_at: hoursAgo(30) }),
    ],
  });

  const out = await tool.handler({}, { db });

  assert.equal(out.suppressed_as_stale, 0);
  assert.deepEqual(
    out.groups.map((g) => g.post.url),
    ["https://example.com/newer", "https://example.com/older"],
    "the groups are not newest-post-first, so a two-day-old post outranks a two-hour-old one",
  );
});

test("Josh's setting wins over the built-in window, in both directions", async () => {
  /*
   * The fallback is 72 hours and the row is the source. If this read the literal only, changing
   * the setting would move what the poll WRITES and not what he is SHOWN — comments drafted and
   * then never offered, with every event reporting a successful run.
   */
  const posts = [post("day_old", 30)];
  const options = [option(1, "day_old")];

  const wide = await tool.handler({}, { db: fakeDb({ posts, options }) });
  assert.equal(wide.waiting, 1, "a 30-hour-old post is inside the default 72-hour window");

  const narrow = await tool.handler({}, {
    db: fakeDb({ posts, options, settings: { comment_post_max_age_hours: 12 } }),
  });
  assert.equal(narrow.waiting, 0, "the setting did not narrow the window");
  assert.equal(narrow.suppressed_as_stale, 1);
  assert.match(narrow.means, /12 hours/, `the message does not state the window used: ${narrow.means}`);
});

test("an empty queue with stale options held back says so, and does not read as a quiet week", async () => {
  /*
   * THE DIFFERENCE THAT MATTERS TO HIM. "Nobody has posted" and "36 comments are written and all
   * of them are too old to use" are different facts, and the second one is the one that explains
   * why a feature he is paying attention to has gone quiet.
   */
  const db = fakeDb({
    posts: [post("ancient", 24 * 100)],
    options: [option(1, "ancient"), option(2, "ancient")],
  });

  const out = await tool.handler({}, { db });

  assert.equal(out.waiting, 0);
  assert.equal(out.suppressed_as_stale, 2);
  assert.match(out.means, /not offered/);
  assert.doesNotMatch(
    out.means,
    /nothing they posted was worth a comment/,
    "held-back options were reported as nobody having posted anything worth replying to",
  );
});

test("nothing anywhere still reads as nothing, not as something suppressed", async () => {
  // The other side of the test above: a genuinely empty queue must not claim options were held.
  const out = await tool.handler({}, { db: fakeDb({}) });
  assert.equal(out.options.length, 0);
  assert.match(out.means, /Nothing is waiting/);
});

test("the post is read once, not once for the window and again for the grouping", async () => {
  /*
   * It used to read `creator_posts` a second time, by activity_id, to attach the post to each
   * group. Two reads of one table are two answers: a post stored between them appears in one and
   * not the other, and the grouping then reported "no longer readable" for a post that was there.
   */
  const db = fakeDb({ posts: [post("fresh", 3)], options: [option(1, "fresh")] });
  await tool.handler({}, { db });

  const postReads = db.reads.filter((r) => r.table === "creator_posts");
  assert.equal(
    postReads.length,
    1,
    `creator_posts was read ${postReads.length} times; the second read is the one that can disagree`,
  );
});
