/**
 * The comment window has two readers, and this is what stops them disagreeing.
 *
 * WHY THERE ARE TWO AT ALL
 *
 * `COMMENT_MAX_AGE_HOURS` in `supabase/functions/_shared/engage.ts` decides what the poll DRAFTS.
 * `COMMENT_WINDOW_HOURS` in `mcp-server/tools/read.mjs` decides what `list_comment_options` OFFERS.
 * They are the same rule applied at the two ends of it, and read.mjs cannot import the Deno
 * constant: engage.ts pulls in the Supabase client and the scraping module, and this side runs
 * under Node.
 *
 * WHAT GOES WRONG IF THEY DRIFT, in both directions, because neither is harmless:
 *
 *   read > draft — he is offered nothing for posts the poll did write comments on, and the
 *                  feature looks broken while working.
 *   read < draft — comments are written and then never shown, so the poll spends model calls on
 *                  options nobody will ever read. That is the more expensive one and the harder to
 *                  notice, because every event says the run succeeded.
 *
 * This is the same arrangement `needsAClearanceDecision` has, minus a shared module: one rule, two
 * callers, and a test that fails if they stop agreeing. Asserted on the SOURCE TEXT rather than by
 * importing either, which is the only way to read a literal out of a module this runtime will not
 * load.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (p) => readFile(new URL(p, import.meta.url), "utf8");

/** The one number out of a `export const NAME = 72;` style declaration. */
function literal(source, name) {
  const m = new RegExp(`(?:export )?const ${name} = (\\d+)`).exec(source);
  assert.ok(m, `${name} is no longer declared as a plain number literal`);
  return Number(m[1]);
}

test("the drafting window and the offering window are the same number", async () => {
  const drafts = literal(await read("../supabase/functions/_shared/engage.ts"), "COMMENT_MAX_AGE_HOURS");
  const offers = literal(await read("./tools/read.mjs"), "COMMENT_WINDOW_HOURS");

  assert.equal(
    offers,
    drafts,
    `the poll drafts comments on posts up to ${drafts}h old and list_comment_options offers ` +
      `them up to ${offers}h. One of those two is wrong, and whichever it is, nobody would see ` +
      `an error — the queue would just be quieter or more wasteful than it looks.`,
  );
});

test("both sides read the same setting, so changing it moves both", async () => {
  /*
   * The literals above are only the FALLBACK. The live value comes from the `settings` row, and
   * the whole point of a setting is that Josh's number wins without a deploy — so both sides have
   * to be reading the same key. A test on the literals alone would pass while one side ignored the
   * row entirely, which is the shape of defect this repository keeps finding.
   */
  const key = "comment_post_max_age_hours";
  const engage = await read("../supabase/functions/_shared/engage.ts");
  const reader = await read("./tools/read.mjs");

  assert.ok(
    engage.includes(`"${key}"`),
    `worker-engage does not read the ${key} setting, so its window cannot be changed without a deploy`,
  );
  assert.ok(
    reader.includes(`"${key}"`),
    `list_comment_options does not read the ${key} setting, so Josh changing it would move only ` +
      `what gets written and not what he is shown`,
  );
});
