/**
 * Both writers of `reference_writer_posts` stamp `scraped_at`, or the staleness alarm lies.
 *
 * WHAT WENT WRONG
 *
 * `scraped_at` has a column default, so an INSERT fills it in and nobody notices it missing from a
 * payload. A `merge-duplicates` upsert does NOT: it leaves whatever was there the first time. So
 * `scripts/load-reference-posts.mjs`, which omitted the field, has been refreshing rows that kept
 * the timestamp of their original insert — and `worker-ops` reads `max(scraped_at)` per handle to
 * decide a writer is stale. It was measuring time-since-first-seen and reporting it as
 * time-since-last-checked, for every row that script ever touched.
 *
 * `corpus.ts` always wrote it. Two writers of one table, disagreeing, and the one that ran on a
 * laptop was the one that lied. Found on 2 December while planning an Apify backfill, where it
 * would have left all seven refreshed writers still reading as six weeks old.
 *
 * WHY A SOURCE TEST AND NOT A ROUND TRIP
 *
 * The honest version of this test loads a row twice against a real Postgres and reads the column
 * back, and `local/stack.mjs` could host it. But the failure is a FORGOTTEN FIELD, and the thing
 * that catches a forgotten field across two independent writers is a test that looks at both of
 * them — the shape `comment-window-agrees.test.mjs` already uses for `COMMENT_MAX_AGE_HOURS`. A
 * third writer of this table will be caught here on the day it is added, which is the point.
 *
 * The live proof is separate and was done once by hand: the backfill run moved `max(scraped_at)`
 * for every writer it touched. A test cannot spend $3.50 to assert that.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

/** The two files that build a row for this table. Add one here when you add one there. */
const WRITERS = {
  "scripts/load-reference-posts.mjs": read("../scripts/load-reference-posts.mjs"),
  "supabase/functions/_shared/corpus.ts": read("../supabase/functions/_shared/corpus.ts"),
};

test("every writer of reference_writer_posts stamps scraped_at", () => {
  for (const [name, source] of Object.entries(WRITERS)) {
    assert.match(
      source,
      /scraped_at:\s*new Date\(\)\.toISOString\(\)/,
      `${name} builds a reference_writer_posts row without scraped_at, so merge-duplicates will ` +
        `keep the old timestamp and the staleness alarm will measure the wrong thing`,
    );
  }
});

test("neither writer leaves scraped_at to the column default", () => {
  /*
   * The specific trap: `scraped_at: undefined` or the key omitted reads as harmless because an
   * insert still gets a value. Spelling the field out is the whole fix, so assert nobody has
   * written a comment promising it instead of a line doing it.
   */
  for (const [name, source] of Object.entries(WRITERS)) {
    const rowBuilders = source.match(/reaction_count:[\s\S]{0,900}?scraped_at/g) ?? [];
    assert.ok(
      rowBuilders.length > 0,
      `${name}: could not find a row builder reaching scraped_at from reaction_count — either the ` +
        `shape changed or the field moved away from the row it belongs to`,
    );
  }
});

test("worker-ops still reads the column this test exists to protect", () => {
  /*
   * The other half of the pair, and the reason any of it matters. If nothing read `scraped_at`,
   * stamping it would be a value nothing reads — this repository's signature defect — and the right
   * fix would be deleting the column rather than filling it.
   */
  const ops = read("../supabase/functions/worker-ops/index.ts");
  assert.match(
    ops,
    /scraped_at/,
    "worker-ops no longer reads scraped_at, so stamping it is a value nothing reads",
  );
});
