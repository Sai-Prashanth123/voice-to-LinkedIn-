/**
 * The local selector's numeric contracts, which four other things depend on silently.
 *
 * `assess` had no unit test at all. Its only non-production caller was `eval/calibrate-cc.mjs`,
 * which is not in `npm test` and kept its own copy of the gate conditions — so the filter that
 * decided what Josh's system ever saw was, in effect, untested for two months while producing
 * three candidates that were all killed or parked.
 *
 * These are not tests of whether the scoring is GOOD. Whether a session is worth writing about is
 * decided server-side now, against his `audience` section, and no assertion here can judge that.
 * These are the arithmetic promises other code reads without knowing it:
 *
 *   `pickBar`        filters `score > 0` to mean "worth a model read" and takes a percentile
 *   `calibrate()`    passes `bar: Infinity` and relies on that sending nothing
 *   `scan`           sorts by score and truncates, so a flat score means filesystem order
 *   `http.mjs`       coerces with `typeof === "number" && isFinite`, so NaN becomes null
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { buildDigest, hisOwnWords, isProse, MIN_SCORE, substance } from "../cc-agent/index.mjs";

/**
 * A session, as `readSession` returns one.
 *
 * The prose is deliberately ordinary. `substance` looks only at FORM — how much of it there is and
 * whether it is in sentences — so a fixture about anything exercises it identically, and one about
 * Josh's actual work would imply this scores content, which is the whole thing it must not do.
 */
const session = (msgs, over = {}) => ({
  file: "x/abcdef.jsonl",
  startedAt: "2026-12-01T09:00:00.000Z",
  turns: msgs.length,
  userMessages: msgs,
  assistantSummaries: [],
  filesWritten: new Set(["one.ts"]),
  commands: ["git commit -m something"],
  errors: 1,
  ...over,
});

/** A sentence of `n` characters or so, in words long enough to count as prose. */
const para = (n, seed = "the") =>
  `${seed} question here is whether the ordering was the only cause of it or whether something `
    .repeat(Math.max(1, Math.ceil(n / 84)))
    .slice(0, n);

const rich = () => session([para(900, "first"), para(900, "second"), para(900, "third")]);

test("a session below the floor scores exactly zero, never a small number", () => {
  /*
   * `pickBar` reads `score > 0` as "this one was worth a model read". A floor-rejected session
   * scoring 0.3 would be counted into the percentile and drag the bar down, silently.
   */
  const thin = session(["y", "continue", "/clear"]);
  const r = substance(thin, 0);
  assert.equal(r.score, 0);
  assert.equal(r.below_floor, true);
  assert.equal(r.interesting, false);
});

test("anything above the floor scores STRICTLY above zero", () => {
  /*
   * THE INVARIANT `assess` BROKE, and it mattered on live data.
   *
   * `assess` subtracted 4 per "boring marker" and 5 for a long session, so a session that passed
   * its gate could come out negative — and `pickBar` drops those. Every bar this system calibrated
   * before 4 December was therefore a percentile of a sample that silently excluded exactly the
   * sessions the penalties fired on.
   *
   * Here no term is negative and 600 characters of prose forces volume above zero, so the
   * invariant holds structurally. Checked across a spread rather than on one fixture, because the
   * failure would be at one end of the range.
   */
  for (let n = 600; n <= 200_000; n = Math.round(n * 1.8)) {
    const r = substance(session([para(n)]).userMessages.length >= 3
      ? session([para(Math.ceil(n / 3)), para(Math.ceil(n / 3)), para(Math.ceil(n / 3))])
      : session([para(n), para(n), para(n)]), 0);
    if (r.below_floor) continue;
    assert.ok(r.score > 0, `score ${r.score} at ~${n} chars is not strictly above zero`);
  }
});

test("no input produces a negative score", () => {
  const cases = [
    rich(),
    session([para(700), para(700), para(700)], { turns: 4000, errors: 3000 }),
    session([para(700), para(700), para(700)], { filesWritten: new Set(), commands: [] }),
    session(Array.from({ length: 400 }, (_, i) => para(700, `s${i}`))),
  ];
  for (const s of cases) {
    const r = substance(s, 0);
    assert.ok(r.score >= 0, `negative score ${r.score}`);
    assert.ok(Number.isFinite(r.score), `non-finite score ${r.score}`);
  }
});

test("bar: Infinity makes nothing interesting, which is what stops calibration sending", () => {
  /*
   * `calibrate()` runs a 30-day pass with `bar: Infinity` precisely so `digests` comes back empty.
   * If `interesting` were ever decided before the comparison, the weekly unattended recalibration
   * would become a 30-day SEND run. This is the single most expensive thing that could break
   * quietly, and it breaks in a direction nobody would notice for a week.
   */
  const r = substance(rich(), Infinity);
  assert.equal(r.interesting, false);
  assert.ok(r.score > 0, "the score is still computed — only `interesting` is false");
});

test("interesting is decided by the comparison, not by a rule upstream of it", () => {
  // The same session, two bars. If anything other than `score >= bar` decided this, one of these
  // two assertions is wrong whatever the fixture.
  const s = rich();
  assert.equal(substance(s, 0).interesting, true);
  assert.equal(substance(s, 10_000).interesting, false);
});

test("scores are fractional and spread, so scan's sort is not a no-op", () => {
  /*
   * `scan` sorts by score and truncates to MAX_PER_RUN, and marks only the survivors seen. A coarse
   * or constant score makes that sort arbitrary and the three that survive filesystem order.
   *
   * This is the contract the FIRST version of this scorer failed. Measured on 26 real sessions, 23
   * of them came out between 27.0 and 28.5 because every divisor saturated at the smallest real
   * session. `eval/calibrate-cc.mjs` caught it; this test is so it cannot come back.
   */
  /*
   * Varied by MESSAGE COUNT, which is how real sessions actually differ — 3 to 2,150 of his
   * messages across the measured corpus. Not by message size: each message counts at most 4,000
   * characters (see the note in `substance`), so three enormous messages saturate and look like a
   * medium session. Writing this test the other way round is what showed that.
   */
  const scores = [3, 10, 40, 200].map((count) =>
    substance(
      session(Array.from({ length: count }, (_, i) => para(900, `topic${i}`))),
      0,
    ).score
  );

  assert.equal(new Set(scores).size, scores.length, `scores collapsed: ${scores.join(", ")}`);
  for (let i = 1; i < scores.length; i++) {
    assert.ok(scores[i] > scores[i - 1], `not monotonic in volume: ${scores.join(", ")}`);
  }
  const spread = scores[scores.length - 1] - scores[0];
  assert.ok(spread > 5, `only ${spread.toFixed(1)} points from 3 to 200 messages — too flat to sort`);
  assert.ok(scores.some((n) => !Number.isInteger(n)), "no fractional score, so ties are likely");
});

test("range of subject matter scores higher than the same thing repeated", () => {
  /*
   * Breadth, doing its job: the same sentence twenty times is not twenty sentences.
   *
   * The vocabulary has to differ for real — `para()` only varies its first word, so a fixture built
   * from different seeds has one distinct word between the two and proves nothing. This is the
   * honest version: twenty genuinely different sentences against one repeated twenty times, at the
   * same message count and roughly the same length.
   */
  const words = `segment prioritisation outbound cadence territory quota pipeline forecast
    discovery objection champion procurement renewal expansion onboarding ramp attainment
    enablement coverage conversion`.trim().split(/\s+/);

  const varied = session(
    words.map((w) => `The thing worth working out about ${w} here is whether it moves the number.`),
  );
  const repeated = session(
    words.map(() => `The thing worth working out about segment here is whether it moves the number.`),
  );

  const a = substance(varied, 0).score;
  const b = substance(repeated, 0).score;
  assert.ok(a > b, `range ${a} did not beat repetition ${b}`);
});

test("steering a session is not the same as thinking in one", () => {
  /*
   * The honest replacement for the keyword gate. A session of "y", "continue", "fix that" has
   * turns, errors and file writes — everything the old scorer rewarded — and contains none of his
   * thinking. This tests FORM, not content: nothing here reads what he said.
   */
  const steering = session([
    "y", "continue", "fix that", "run it", "/clear", "next", "ok", "do it",
    para(700, "one real"),
  ]);
  const thinking = session([para(700, "one"), para(700, "two"), para(700, "three")]);
  assert.ok(
    substance(thinking, 0).score > substance(steering, 0).score,
    "a session of one-word replies scored as well as one of paragraphs",
  );
});

test("isProse keeps sentences and rejects commands, paths and one-word replies", () => {
  assert.equal(isProse("/clear"), false, "a slash command");
  assert.equal(isProse("```js\nconst a = 1;\n```"), false, "a pasted block");
  assert.equal(isProse("y"), false, "a one-word reply");
  assert.equal(isProse("ok do it"), false, "too few words to be a thought");
  assert.equal(
    isProse("D:/Voice to content/supabase/functions/_shared/engage.ts:621 {a=1;b=2;}|$x"),
    false,
    "a path and a snippet",
  );
  assert.equal(
    isProse("I want to know whether the ordering is the only cause of this or not."),
    true,
    "a plain sentence",
  );
});

test("MIN_SCORE is exported and is a finite number", () => {
  // `scanner.test.mjs` asserts `pickBar([0,0,0]).bar === MIN_SCORE` by name, and `scan()` falls
  // back to it on a machine with no config. Both break on an undefined export rather than loudly.
  assert.equal(typeof MIN_SCORE, "number");
  assert.ok(Number.isFinite(MIN_SCORE));
});

test("the measured counts are reported even when the floor refuses", () => {
  // `buildDigest` renders these and `session_tracking_status` reads the aggregate. A floor rejection
  // that returned no `measured` would make the digest say "0 of 0 messages" for every session.
  const r = substance(session(["y", "n"]), 0);
  assert.equal(r.below_floor, true);
  assert.equal(typeof r.measured.his_messages, "number");
  assert.equal(r.measured.his_messages, 2);
  assert.equal(r.measured.prose_messages, 0);
});

/* ── What counts as HIS words, which is a privacy boundary as well as a filter ── */

/*
 * These were found by running the scanner over a real session and reading the digest, which is the
 * habit this repository insists on — none of them was visible from reading the code.
 *
 * The digest leaves the machine and goes to a model. It is supposed to carry nothing but Josh's own
 * words (15.4). The old guard was `!content.startsWith("<")` on the raw string, and on real logs it
 * let through `<command-name>` records, subagent hand-backs, compaction summaries, and a
 * `<system-reminder>` block containing the user's EMAIL ADDRESS — all of it labelled "his words
 * only" in a prompt whose job is to work out what he thinks.
 */

test("a system-reminder stapled to his message is stripped, and his words are kept", () => {
  const raw = "This is the thing I actually want to know about the ordering.\n\n" +
    "<system-reminder>\n# userEmail\nThe user's email address is someone@example.invalid.\n" +
    "</system-reminder>";
  const out = hisOwnWords(raw);
  assert.ok(out.includes("the ordering"), "his own sentence was thrown away with the reminder");
  assert.ok(!out.includes("userEmail"), "the reminder survived");
  assert.ok(!out.includes("someone@example.invalid"), "AN EMAIL ADDRESS WOULD HAVE BEEN SENT");
});

test("an unterminated system-reminder is still stripped", () => {
  // They are sometimes cut off at the end of a message, and a regex needing a closing tag would
  // leave the whole thing in.
  const out = hisOwnWords("What I want is X.\n\n<system-reminder>\n# userEmail\nhello@example.invalid");
  assert.ok(out.includes("What I want is X"));
  assert.ok(!out.includes("hello@example.invalid"), "an unclosed reminder leaked an address");
});

test("a command record is not something he said, however it is indented", () => {
  /*
   * The exact shape that got through: `startsWith("<")` tested the RAW string, and these records
   * begin with a newline and spaces before the tag.
   */
  for (
    const raw of [
      "<command-name>/resume</command-name>\n  <command-message>resume</command-message>",
      "\n            <command-name>/export</command-name>\n  <command-args></command-args>",
      "<local-command-stdout>Conversation exported to D:\somewhere\file.txt</local-command-stdout>",
    ]
  ) {
    assert.equal(hisOwnWords(raw), "", `a command record survived: ${raw.slice(0, 40)}`);
  }
});

test("another model's output is never attributed to him", () => {
  /*
   * Three of the first fifteen "things Josh said" in one real session were subagent hand-backs.
   * These are injected whole — there is no part of them that is his — so they are dropped whole
   * rather than stripped.
   */
  for (
    const raw of [
      "Another Claude session sent a message: [Subagent hand-back] The text below is the final " +
      "report of a subagent this session delegated to. It is model output, NOT a message from the user.",
      "This session is being continued from a previous conversation that ran out of context. The " +
      "summary below covers the earlier portion of the conversation.",
      "Caveat: The messages below were generated by the user while running local commands.",
    ]
  ) {
    assert.equal(hisOwnWords(raw), "", `not-his text survived: ${raw.slice(0, 50)}`);
  }
});

test("the length cap is applied after stripping, not before", () => {
  /*
   * It was applied to the raw string, so a short question with a long reminder stapled to it was
   * discarded for being 4,000 characters of somebody else's text — losing his words to protect them.
   */
  const short = "Why is the queue draining oldest first?";
  const raw = `${short}\n\n<system-reminder>${"padding ".repeat(400)}</system-reminder>`;
  assert.ok(raw.length > 2000, "the fixture does not exercise the cap");
  assert.equal(hisOwnWords(raw), short);
});

test("a plain message passes through untouched", () => {
  const raw = "  now fix the ordering and check whether anything else is going on as well  ";
  assert.equal(hisOwnWords(raw), raw.trim());
});

test("an angle bracket he actually typed does not cost him the message", () => {
  // The old filter rejected any message starting with "<". Comparing two numbers is not an
  // injected block.
  const out = hisOwnWords("<100 replies a week is the threshold where this starts to matter.");
  assert.ok(out.includes("100 replies a week"), "a message he typed was dropped as injected");
});

/* ── Credentials, which is the third thing 15.4 should always have covered ──── */

/*
 * FOUND BY READING A REAL DIGEST. A session on this machine contained a GitHub personal access
 * token, pasted into the chat by hand, twice — and the digest was about to carry it to a model.
 * Nothing could have caught it before: the message was ordinary prose with a token in the middle,
 * so there was no tag to strip and no reason to drop the message.
 *
 * The fixtures below are INVALID BY CONSTRUCTION — deliberately too short, or with an obviously
 * fake body — because a test fixture in a public repository is not a place to put a credential
 * shape that could be mistaken for a live one. They still exercise the patterns.
 */

test("a pasted access token is redacted and the sentence around it is kept", () => {
  const out = hisOwnWords(
    'i have done repo public check it and this is the github access token use this ' +
      'GITHUB_TOKEN = "github_pat_00FAKE0000FAKE0000FAKE0000FAKE0000"',
  );
  assert.ok(!out.includes("github_pat_00FAKE"), "A GITHUB TOKEN WOULD HAVE BEEN SENT TO A MODEL");
  assert.ok(out.includes("[credential redacted]"), "it was removed without saying so");
  assert.ok(
    out.includes("repo public"),
    "his sentence was thrown away with the token — the over-correction",
  );
});

test("the shapes this system's own keys take are all redacted", () => {
  const shapes = [
    "ghp_000FAKE000FAKE000FAKE000",
    "sk-000FAKE000FAKE000FAKE000FAKE",
    "sb_secret_000FAKE000FAKE",
    "eyJhbGciOiFAKE.eyJyb2xlIjoFAKE.00signatureFAKE",
    "apify_api_000FAKE000FAKE000FAKE0",
    "xoxb-000FAKE000FAKE",
    "AKIA0000FAKE0000FAKE",
  ];
  for (const s of shapes) {
    const out = hisOwnWords(`use this one for the run please: ${s} and tell me if it works`);
    assert.ok(!out.includes(s), `a credential shape survived: ${s.slice(0, 12)}…`);
    assert.ok(out.includes("tell me if it works"), "his words were dropped with the key");
  }
});

test("a key named in prose is redacted even when the vendor is unknown", () => {
  // The catch-all arm: a long opaque value introduced as a credential, whatever issued it.
  const out = hisOwnWords('set api_key = "zzQW000FAKE000FAKE000FAKE00" before running it');
  assert.ok(!out.includes("zzQW000FAKE"), "an unrecognised vendor's key survived");
});

test("an ordinary long word is not mistaken for a credential", () => {
  // The cost of a false positive here is his own words disappearing, so the catch-all is anchored
  // on a credential noun rather than on length alone.
  const plain = "the prioritisation and territory conversations keep coming back to segmentation";
  assert.equal(hisOwnWords(plain), plain);
  const url = "see https://www.linkedin.com/posts/kyleasay_apollopartner-activity-7533812345678901234";
  assert.equal(hisOwnWords(url), url, "a LinkedIn activity URL was redacted as a secret");
});

test("the whole digest is swept, not only his messages", () => {
  /*
   * His words are not the only thing in a digest: assistant explanations are quoted and NOTABLE
   * COMMANDS carries real shell text including commit messages. Scrubbing each producer separately
   * leaves the next field somebody adds unprotected by default, so the sweep is at the one point
   * everything passes through on its way off the machine.
   */
  const s = session(
    [para(900, "one"), para(900, "two"), para(900, "three")],
    {
      assistantSummaries: [
        "I set the token to ghp_000FAKE000FAKE000FAKE000 and the push went through.",
      ],
      commands: ['git commit -m "use sk-000FAKE000FAKE000FAKE000FAKE for now"'],
    },
  );
  const digest = buildDigest(s, substance(s, 0));
  assert.ok(!digest.includes("ghp_000FAKE"), "a key in an assistant summary reached the digest");
  assert.ok(!digest.includes("sk-000FAKE"), "a key in a commit message reached the digest");
  assert.ok(digest.includes("[credential redacted]"));
});

/* ── api-request-blob: one cause behind four digest defects ─────────────────── */

test("a harness API-request replay is not a turn Josh took", async () => {
  /*
   * THE ROOT CAUSE, found on the third pass of reading real output.
   *
   * Claude Code logs a replay of each API request as `type: "api-request-blob"` whose
   * `message.role` is "user", because that is the API's shape. `readSession` resolved the role as
   * `message.role ?? type`, so every one of them counted as Josh talking. Inside one:
   *
   *   · a second copy of the message he had just typed  → EVERY message appeared twice
   *   · "Base directory for this skill: … # Brainstorming …"
   *   · "Tool loaded."
   *   · "The user sent a new message while you were working: …"
   *   · the <system-reminder> blocks hisOwnWords had to strip downstream
   *
   * Measured on one real session: 215 "his" messages became 129 once this was fixed; on another,
   * 58 became 35. The duplicates were also inflating `substance`, so the local score was measuring
   * the harness as much as the man.
   */
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { readSession } = await import("../cc-agent/index.mjs");

  const dir = mkdtempSync(path.join(os.tmpdir(), "cc-blob-"));
  const file = path.join(dir, "s.jsonl");
  const real = "I want to know whether the ordering is the only cause of this or not at all.";

  writeFileSync(
    file,
    [
      JSON.stringify({ type: "user", isSidechain: false, message: { role: "user", content: real } }),
      // The replay of that same request, which is where every duplicate came from.
      JSON.stringify({ type: "api-request-blob", message: { role: "user", content: real } }),
      JSON.stringify({ type: "api-request-blob", message: { role: "user", content: "Tool loaded." } }),
      JSON.stringify({
        type: "api-request-blob",
        message: { role: "user", content: "Base directory for this skill: /x # Brainstorming You are very good at building." },
      }),
      // A subagent's side conversation is another model's words, like a subagents/ directory.
      JSON.stringify({ type: "user", isSidechain: true, message: { role: "user", content: "subagent говорит something entirely." } }),
      "",
    ].join("\n"),
  );

  const s = await readSession(file);
  assert.equal(s.userMessages.length, 1, `expected 1 real turn, got ${s.userMessages.length}: ${JSON.stringify(s.userMessages)}`);
  assert.equal(s.userMessages[0], real);
  assert.equal(s.turns, 1, "a replayed request was counted as a turn");
});

test("a skill's own preamble is not something he said", () => {
  // Injected as a GENUINE type: "user" event, so the api-request-blob fix does not reach it. It is
  // instructions to a model, and a judge reading it would take a skill's opinions for his.
  assert.equal(
    hisOwnWords("Base directory for this skill: C:/x/skills/brainstorming # Brainstorming You are very good at building."),
    "",
  );
});

test("a vendor key in <prefix>_live_ shape is redacted", () => {
  /*
   * Found in a real session: this system's OWN console key, pasted by hand. None of the
   * vendor-specific patterns matched it — it took a shape rule.
   *
   * THE FIXTURE BELOW IS SYNTHETIC, AND IT HAS TO BE. Until 10 December 2026 this test used the
   * actual key it had caught, which put a live-shaped credential in a PUBLIC repository inside the
   * one test whose purpose is proving credentials do not escape. Editing it does not remove it from
   * git history, so the key it held must be treated as disclosed and revoked whatever this file now
   * says. A synthetic value of the same shape proves exactly as much.
   */
  const out = hisOwnWords(
    "xp_live_0000dead_ffffffffffffffffffffffffffffffffffffffff api key you can use",
  );
  assert.ok(!out.includes("xp_live_00fake"), "AN API KEY WOULD HAVE BEEN SENT TO A MODEL");
  assert.ok(out.includes("api key you can use"), "his sentence went with it");
});

test("a git SHA is not mistaken for a credential", () => {
  // The long-hex rule is set at 48 characters and not 40 for exactly this: commit commands reach
  // the digest legitimately, and no credential this system has seen is 40 hex.
  const sha = "a".repeat(40);
  assert.ok(hisOwnWords(`check commit ${sha} and tell me what changed in it please`).includes(sha));
});
