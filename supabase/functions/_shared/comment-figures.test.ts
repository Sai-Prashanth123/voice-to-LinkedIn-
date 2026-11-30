/**
 * A figure in a comment that is not his — EXECUTED, against the one that actually got through.
 *
 * WHAT HAPPENED
 *
 * 19 November, 07:00. The creator poll ran on its schedule for the first time and drafted three
 * comment options — the first this system has ever produced. One of them read:
 *
 *   "I've found that even with a waterfall, you're looking at a 15-20% drop in accuracy on mobile
 *    numbers within 60 days. Have you tested this against a direct-dial verification process yet?"
 *
 * and the model's own note on it said "[his_number]". Searched across every raw_inputs row, every
 * material field and the receipts section: ZERO hits for that figure. It exists nowhere Josh has
 * spoken or supplied. `flags` came back empty.
 *
 * A draft cannot do this: the claim ledger refuses an unsourced number outright and nothing is
 * stored. A comment had no equivalent — engage.ts said so in its own header, "they cannot catch an
 * invented number" — and a comment goes out in his name under somebody else's post.
 *
 * These tests hold the fourth check down with that exact comment as the fixture, so the regression
 * is the real one rather than an invented one.
 */

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { review } from "./engage.ts";

/** The comment that got through on 19 November, verbatim. */
const THE_ONE_THAT_GOT_THROUGH =
  "This works for the initial build, but the decay on that data is the part that usually kills " +
  "it. I've found that even with a waterfall, you're looking at a 15-20% drop in accuracy on " +
  "mobile numbers within 60 days. Have you tested this against a direct-dial verification " +
  "process yet?";

/** Julia Carter's post it was replying to, shortened. It carries no figures. */
const THEIR_POST =
  "Since LinkedIn blocks any sort of AI scraping and keeps most profiles in login jail, it can be " +
  "kind of tricky to build solid account plans with up to date information.";

const flagsOf = (f: { flag: string }[]) => f.map((x) => x.flag);

Deno.test("the comment that got through on 19 November is flagged now", () => {
  // Josh's material, as far as these figures are concerned: empty. That is what the search found.
  const flags = review(THE_ONE_THAT_GOT_THROUGH, THEIR_POST, [], new Set<string>());
  assert(
    flagsOf(flags).includes("figure_not_his"),
    `the real comment is still not flagged; flags were ${JSON.stringify(flagsOf(flags))}`,
  );
  const detail = flags.find((f) => f.flag === "figure_not_his")!.detail;
  assert(/15|20|60/.test(detail), `the flag does not name the figure to check: ${detail}`);
});

Deno.test("a figure of his own is flagged too now, because nothing says he gave it for THIS", () => {
  /*
   * THIS TEST ASSERTED THE OPPOSITE UNTIL 30 NOVEMBER, AND THE OPPOSITE IS WHAT FAILED HIM.
   *
   * It read "a figure he has actually given is not flagged", and the allowance it protected is
   * precisely what let six invented numbers reach him. Josh, 29 November 2026, listing them:
   * *"48 hours of latency" and "12%" off the final deal value across Series B teams, "cut their
   * forecast variance by half", "about 15% lower" meeting conversion, "20% churn in the BDR team",
   * "18 days" off onboarding ramp. Only one, a 60%, was flagged as a made-up figure.*
   *
   * His material holds 241 distinct figures, so 12, 15, 18 and 20 are all pre-cleared by a digit
   * appearing in some unrelated note. A whole-corpus match cannot tell "15 appears in his
   * material" from "15% lower meeting conversion", and engage.ts said so in its own comment before
   * any of this happened.
   *
   * His rule: *"A comment goes out under my name with nothing checking it, so I don't want any
   * number in one that I haven't given the system."* Per-claim sourcing is what a draft's ledger
   * does and a comment has no ledger, so the only honest version is the narrow one — in the post
   * or not at all.
   *
   * The cost is real and is accepted: he cannot be offered a comment carrying his own measured
   * figure without adding it himself. He chose that trade in plain words.
   */
  const body = "We looked at 2,206 companies and the ratio held. Worth testing on yours?";
  const flags = review(body, THEIR_POST, [], new Set(["2206"]));
  assert(
    flagsOf(flags).includes("figure_not_his"),
    `a figure absent from the post was offered because it appears somewhere in his notes; ` +
      `flags were ${JSON.stringify(flagsOf(flags))}`,
  );
  // And the detail must say WHICH of the two cases this is, or he cannot tell "I never said this"
  // from "I said this once, about something else".
  const detail = flags.find((f) => f.flag === "figure_not_his")!.detail;
  assert(
    /does appear somewhere in his own material/.test(detail),
    `the detail does not distinguish his own figure from an invention: ${detail}`,
  );
});

Deno.test("a figure quoted from their own post is not flagged", () => {
  /*
   * Quoting the number someone put in their own post back to them is legitimate and common, and a
   * check that flagged it would fire on half of all comments.
   */
  const theirs = "We tested this across 40 accounts last quarter and the pattern held.";
  const body = "The 40 accounts is the part I would push on. What did the tail look like?";
  const flags = review(body, theirs, [], new Set<string>());
  assertEquals(
    flagsOf(flags).includes("figure_not_his"),
    false,
    `a figure from their own post was flagged; flags were ${JSON.stringify(flagsOf(flags))}`,
  );
});

Deno.test("a comment with no figures raises no FIGURE flag", () => {
  /*
   * This fixture was labelled "option 2 from the same run, which was genuinely clean" when it was
   * written on 19 November, and asserted that it raised no flags at all. Both were wrong, by my
   * hand: it opens "I have found the error rate..." — an account of something Josh found, which the
   * ledger refuses outright in a draft and which the fifth check now flags on a comment.
   *
   * It was clean OF FIGURES, which is this file's subject, so the assertion is narrowed to that
   * rather than the fixture being softened. A test for the figure check must not also silently
   * assert that nothing else fires, or the next check added makes it fail for an unrelated reason.
   */
  const body =
    "How are you handling the feedback loop when these selected accounts turn out to be poor " +
    "fits? I have found the error rate in the selection logic bubbles up later in the sequencer.";
  const flags = review(body, THEIR_POST, [], new Set<string>());
  assertEquals(
    flagsOf(flags).includes("figure_not_his"),
    false,
    `no figure here, yet one was flagged: ${JSON.stringify(flags)}`,
  );
  assertEquals(
    flagsOf(flags).includes("figures_not_checked"),
    false,
    "his figures were supplied, so the not-checked flag must not fire",
  );
});

Deno.test("a failed read of his material no longer stops the check running", () => {
  /*
   * WHY `figures_not_checked` IS GONE, AND WHY THAT IS NOT A WEAKENING.
   *
   * This asserted that a null — a failed read of his material — produced `figures_not_checked` and
   * NOT `figure_not_his`, on the grounds that a check with nothing to compare against must say so
   * rather than pass quietly. That was right while the rule needed his material.
   *
   * It does not any more. The rule is now "in the post being replied to, or not at all", and the
   * post is always in hand — so the check runs whether or not his material could be read, and a
   * flag reading "NOT a pass, nothing looked" would be false. What the failed read costs is the
   * DETAIL: it can no longer say whether the figure is one of his, and it says that instead of
   * implying either answer.
   *
   * So the old flag disappearing is the check getting stronger, not quieter — which is worth
   * asserting, because a removed check that looks like a removed check is how this would be read
   * in six months.
   */
  const flags = review(THE_ONE_THAT_GOT_THROUGH, THEIR_POST, [], null);
  assert(
    flagsOf(flags).includes("figure_not_his"),
    `a failed read of his material let an unsourced figure through; ` +
      `flags were ${JSON.stringify(flagsOf(flags))}`,
  );
  assertEquals(
    flagsOf(flags).includes("figures_not_checked"),
    false,
    "the check ran, so it must not report that nothing looked",
  );
  const detail = flags.find((f) => f.flag === "figure_not_his")!.detail;
  assert(
    /could not be read/.test(detail),
    `the detail claims to know whether these are his when the read failed: ${detail}`,
  );
});

Deno.test("the other three checks still fire alongside it", () => {
  // Adding a fourth must not displace the three that were already load-bearing.
  const body = "Acme saw this too. " + THE_ONE_THAT_GOT_THROUGH;
  const flags = review(body, THEIR_POST, ["Acme"], new Set<string>());
  assert(flagsOf(flags).includes("named_someone"), "the name screen stopped firing");
  assert(flagsOf(flags).includes("figure_not_his"), "the figure screen stopped firing");
});
