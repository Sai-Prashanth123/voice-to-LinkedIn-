#!/usr/bin/env node
/**
 * cc-agent — reads Claude Code session logs on Josh's machine and sends digests (4.4).
 *
 * WHY THIS RUNS LOCALLY AND SENDS A DIGEST RATHER THAN THE LOGS
 *
 * Measured on a comparable machine: 558 .jsonl files totalling 625 MB — but only 40 of those are
 * actual sessions. The other 518 are `subagents/` transcripts containing none of the user's own
 * words. Real sessions have a median of ~600 KB and run to 239 MB at the extreme.
 *
 * Josh has roughly 1,400 sessions across two months. Shipping raw logs to a model would be
 * unaffordable, and it would also put client code into a third-party context, which clause 15.4
 * forbids. So this filters locally and sends a small digest of what Josh SAID and DECIDED — never
 * code, never tool output.
 *
 * BEFORE TRUSTING THE THRESHOLD, run `node eval/calibrate-cc.mjs` on Josh's machine. The default
 * was set against a 40-session corpus that is not his, and 4.4.3 makes the cost of getting this
 * wrong asymmetric: too many candidates and he stops reading them, which kills the input entirely.
 *
 * THE HIGH BAR (4.4.2)
 *
 * Only genuinely unusual sessions are worth surfacing: something broke and got fixed in an odd way,
 * something got built that had not been built before, an assumption turned out to be wrong, a
 * decision changed. Routine work produces nothing and the system stays silent about it.
 *
 * "A version of this that surfaces ten candidates a day is worse than no version at all, because
 *  Josh will stop reading them." (4.4.3)
 *
 * So this pass is deliberately harsh. It discards most sessions before a model ever sees them; the
 * server applies a second filter and a hard daily cap on top.
 *
 * Usage:
 *   node cc-agent/index.mjs            # send digests for anything new
 *   node cc-agent/index.mjs --dry-run  # show what it would send, send nothing
 *
 * Needs CONTENT_SYSTEM_URL and CONTENT_SYSTEM_KEY in the environment.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { pathToFileURL } from "node:url";

/**
 * A FUNCTION, not a constant, so a test can point it somewhere.
 *
 * It was `const PROJECTS_DIR = ~/.claude/projects`, which meant nothing could drive `scan()` against
 * a fixture tree — and the property most worth a test is that `scan({ bar: Infinity })` sends
 * nothing, because that is what stops the weekly 30-day calibration becoming a 30-day send run.
 * Untestable and load-bearing is a bad pair.
 */
export const projectsDir = () =>
  process.env.CC_PROJECTS_DIR ?? path.join(os.homedir(), ".claude", "projects");

const STATE_FILE = path.join(os.homedir(), ".claude", ".content-system-state.json");
const MAX_DIGEST_CHARS = 6000;
const LOOKBACK_DAYS = Number(process.env.CC_LOOKBACK_DAYS ?? 3);
/** 4.4.3 — only the strongest few per run ever reach Josh, whatever the heuristics decide. */
const MAX_PER_RUN = Number(process.env.CC_MAX_PER_RUN ?? 3);

/*
 * THESE LIVE HERE RATHER THAN IN scanner.mjs, AND IT IS NOT TIDINESS.
 *
 * `embed-scanner.mjs` embeds exactly two files and `setup_session_tracking` downloads exactly two.
 * A third file under cc-agent/ would 404 on download, and the laptop would fail at import with no
 * server-side trace beyond a machine that stopped reporting — which reads as a stale machine rather
 * than a broken install. So anything both files need is defined in this one and imported by the
 * other.
 */
export const HOME = path.join(os.homedir(), ".claude", "content-system");
export const CONFIG = path.join(HOME, "config.json");
export const CALIBRATION_DAYS = 30;
export const EVERY_HOURS = 2;

/**
 * How many sessions a week the SERVER should get to read. Not how many ideas Josh gets.
 *
 * The old bar aimed at 2 a week, and that was a candidate budget pretending to be a read budget —
 * which is precisely why the laptop was the real judge of what was interesting. The candidate
 * budget is `cc_candidates_per_day`, default 3, enforced server-side by subtraction.
 *
 * 10 a week is ~43 model reads a month against the ~700 the cost model budgets, so there is room,
 * and it gives the reader judge enough to be wrong about visibly rather than invisibly.
 */
export const READ_PER_WEEK = Number(process.env.CC_READ_PER_WEEK ?? 10);

/**
 * Which selector produced a bar, so a machine recalibrates when the scale changes under it.
 *
 * Without this a laptop still on the schedule carries a bar from the old scoring for up to seven
 * days — and 2.1 on the old scale passes literally everything on this one.
 */
export const SELECTOR_VERSION = "substance-1";

/**
 * The fallback bar on a machine with no config yet. Calibration replaces it within a minute.
 *
 * 12, which is about the median of the 23 real sessions measured on 4 December (the spread runs
 * 5.4 to 26.9 on this scale — see the note on `substance`). It errs permissive on purpose: the
 * server is the judge now, so a machine that has not calibrated yet should send a moderate amount
 * rather than nothing. The old default of 12 on the OLD scale did the opposite — the best session
 * on the first real machine scored 4.4, so nothing ever passed and the input looked finished while
 * being silent. Same number, different scale, opposite behaviour; which is why `SELECTOR_VERSION`
 * forces a recalibration rather than trusting a stored bar.
 */
export const MIN_SCORE = Number(process.env.CC_MIN_SCORE ?? 12);

/**
 * Below this there is not enough of Josh in the file to be worth a model read.
 *
 * Both halves matter. Three messages with no sentences in them is a session he steered rather than
 * thought in; 600 characters of prose across two messages is one instruction. Neither is a
 * judgement about whether the work was interesting — that is the server's question now.
 */
const FLOOR = { messages: 3, prose_chars: 600 };

/**
 * How long a session must have been quiet before it is read.
 *
 * `worker-triage` dedupes on `triage:<source>:<session_id>`, so THE FIRST DIGEST OF A SESSION WINS
 * FOREVER. Catch a session while Josh is still in it and the finding — which has not happened yet —
 * is locked out permanently. At two-hourly runs a 45-minute settle costs at most one cycle.
 */
export const SETTLE_MINUTES = Number(process.env.CC_SETTLE_MINUTES ?? 45);

/**
 * The scan itself, separated from the command that prints it.
 *
 * Extracted so the MCP server's `scan_sessions` tool runs THIS code rather than a copy of it. The
 * local filter is the part that must not be duplicated: it is what keeps 625 MB of session logs and
 * anything resembling client code off the wire (15.4), and a second implementation of it would
 * diverge silently — the reader would look fine and be sending more than it should.
 *
 * Deliberately does no I/O of its own beyond reading the logs. It never saves state and never
 * sends; the caller decides both. That is not tidiness — saving state here was a real bug, where an
 * empty dry run marked all 558 sessions as seen and the next real run had nothing left to look at.
 */
export async function scan(
  {
    bar = configuredBar().bar,
    lookbackDays = LOOKBACK_DAYS,
    ignoreSeen = false,
    maxFiles = null,
  } = {},
) {
  const dir = projectsDir();
  if (!fs.existsSync(dir)) {
    return {
      available: false,
      dir,
      changed: 0,
      digests: [],
      skipped: 0,
      overflow: 0,
      below_floor: 0,
      below_bar: 0,
      unreadable: 0,
      still_open: 0,
      scanned_of_available: 0,
      bar,
      allScores: [],
      state: null,
    };
  }

  const state = loadState();
  const cutoff = Date.now() - lookbackDays * 86_400_000;
  const settleBefore = Date.now() - SETTLE_MINUTES * 60_000;

  let stillOpen = 0;
  let files = findSessions(dir).filter((f) => {
    const stat = fs.statSync(f);
    if (stat.mtimeMs < cutoff) return false;
    // Still being written. Counted rather than dropped silently, because "nothing to do" and
    // "you are in the middle of it" are different answers.
    if (stat.mtimeMs > settleBefore) {
      stillOpen++;
      return false;
    }
    const seen = state.seen[f];
    return ignoreSeen || !seen || seen.mtime !== stat.mtimeMs;
  });

  /*
   * A CEILING FOR CALIBRATION ONLY, newest first.
   *
   * The 30-day calibration pass reads every session on the machine with `ignoreSeen: true`. The
   * Windows task is capped at 30 minutes with `MultipleInstancesPolicy: IgnoreNew`, and state is
   * saved only after a successful POST — so on a big corpus calibration can be killed mid-run
   * every time, forever, and the bar never gets set. Nothing would say so: the machine just looks
   * stale. Reported as `scanned_of_available` so the cap is visible rather than silent.
   */
  const available = files.length;
  if (maxFiles != null && files.length > maxFiles) {
    files = files
      .map((f) => ({ f, m: fs.statSync(f).mtimeMs }))
      .sort((a, b) => b.m - a.m)
      .slice(0, maxFiles)
      .map((x) => x.f);
  }

  const kept = [];
  const allScores = [];
  let belowFloor = 0;
  let belowBar = 0;
  let unreadable = 0;

  for (const file of files) {
    const stat = fs.statSync(file);

    try {
      const session = await readSession(file);
      const verdict = substance(session, bar);
      allScores.push(verdict.score ?? 0);

      if (!verdict.interesting) {
        if (verdict.below_floor) belowFloor++;
        else belowBar++;
        state.seen[file] = { mtime: stat.mtimeMs };
        continue;
      }

      kept.push({
        file,
        mtime: stat.mtimeMs,
        digest: {
          session_id: path.basename(file, ".jsonl"),
          digest: buildDigest(session, verdict),
          started_at: session.startedAt,
          score: verdict.score,
        },
      });
    } catch (err) {
      console.warn(`  skipped ${path.basename(file)}: ${err.message}`);
      unreadable++;
      state.seen[file] = { mtime: stat.mtimeMs };
    }
  }

  // 4.4.3 — the cap is the backstop. Even if the scoring drifts, Josh never gets a wall of
  // candidates, because only the strongest few per run are ever sent.
  kept.sort((a, b) => b.digest.score - a.digest.score);
  const overflow = Math.max(0, kept.length - MAX_PER_RUN);
  const sending = kept.slice(0, MAX_PER_RUN);

  /*
   * SEEN IS MARKED AFTER THE TRIM, not before, and the difference is permanent data.
   *
   * It used to be set at the top of the loop, before the sort. So the fourth-best digest of a run
   * was marked seen and never offered again — invisible, because `overflow` was reported as a
   * count and the files behind it were already burned. With a bar aimed at two a week that never
   * happened; with one aimed at ten it happens on the first run. An overflowed session is now left
   * unseen so the next run picks it up.
   */
  for (const k of sending) state.seen[k.file] = { mtime: k.mtime };

  return {
    available: true,
    dir,
    changed: files.length,
    digests: sending.map((k) => k.digest),
    // Kept as the sum, because `http.mjs` and the scanner both already report it. The three
    // numbers beside it are the ones that say WHICH silence this was.
    skipped: belowFloor + belowBar + unreadable,
    below_floor: belowFloor,
    below_bar: belowBar,
    unreadable,
    still_open: stillOpen,
    scanned_of_available: `${files.length} of ${available}`,
    bar,
    overflow,
    allScores,
    state,
  };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const result = await scan();

  if (!result.available) {
    console.log(`No Claude Code sessions at ${result.dir} — nothing to do.`);
    return;
  }

  const { digests, skipped, overflow, allScores, state } = result;

  console.log(`${result.changed} session(s) changed in the last ${LOOKBACK_DAYS} days.`);
  console.log(
    `${digests.length} worth a look, ${skipped + overflow} set aside ` +
      `(most sessions producing nothing is the expected result).`,
  );

  // CC_HISTOGRAM=1 prints the score distribution across the corpus. This is how the threshold was
  // chosen, and how it should be re-chosen against Josh's own sessions rather than assumed.
  if (process.env.CC_HISTOGRAM) {
    const buckets = new Map();
    for (const sc of allScores) {
      const b = Math.max(0, Math.floor(sc / 3) * 3);
      buckets.set(b, (buckets.get(b) ?? 0) + 1);
    }
    console.log(`\nscore distribution across ${allScores.length} sessions:`);
    let cumulative = allScores.length;
    for (const k of [...buckets.keys()].sort((a, b) => a - b)) {
      const pct = ((cumulative / allScores.length) * 100).toFixed(1);
      console.log(`  threshold >=${String(k).padStart(3)} would pass ${String(cumulative).padStart(4)} (${pct}%)`);
      cumulative -= buckets.get(k);
    }
  }

  // A dry run must never mutate state — including when nothing passed the filter. Saving here was
  // a real bug: an empty dry run marked all 558 sessions as seen, so the next real run had nothing
  // left to look at.
  if (dryRun) {
    for (const d of digests) {
      console.log(`\n─── ${d.session_id} (score ${d.score}) ───\n${d.digest.slice(0, 800)}…`);
    }
    return;
  }

  if (digests.length === 0) {
    saveState(state);
    return;
  }

  await send(digests);
  saveState(state);
  console.log(`Sent ${digests.length} digest(s).`);
}

/**
 * Josh's own sessions only.
 *
 * `subagents/` holds agent-to-agent transcripts, and on a real machine they are the overwhelming
 * majority of the files: 518 of 558 in the corpus this was calibrated against. They contain none of
 * Josh's words, so they can never evidence what he thought — reading them would burn cost and
 * dilute the signal for nothing.
 */
function findSessions(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "subagents") continue;
      out.push(...findSessions(path.join(dir, entry.name)));
    } else if (entry.name.endsWith(".jsonl")) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

/**
 * Streams the file line by line. Some sessions run to hundreds of megabytes, so this never loads a
 * whole log into memory, and it keeps only the fields it needs.
 */
async function readSession(file) {
  const stream = fs.createReadStream(file, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  const userMessages = [];
  const assistantSummaries = [];
  const filesWritten = new Set();
  const commands = [];
  let errors = 0;
  let startedAt = null;
  let turns = 0;

  for await (const line of rl) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    startedAt ??= event.timestamp ?? null;

    /*
     * `api-request-blob` IS NOT JOSH TALKING, and treating it as such was behind every
     * digest-quality problem found on 4 December — all four of them, one cause.
     *
     * The harness logs a replay of each API request it sends, as an event of type
     * `api-request-blob` whose `message.role` is "user" because that is the API's shape. So
     * `event.message?.role ?? event.type` saw "user" and counted it as a turn. What is inside one:
     *
     *   · a second copy of the real message he just typed  → EVERY message appeared twice
     *   · "Base directory for this skill: … # Brainstorming …"  → skill preambles, as his words
     *   · "Tool loaded."                                    → harness output, as his words
     *   · "The user sent a new message while you were working: … This is how Claude Code
     *     surfaces messages…"                               → harness wrapper around his words
     *   · the <system-reminder> blocks that `hisOwnWords` had to strip downstream
     *
     * Reading a real digest is what showed it: "hi / hi", every line duplicated, and a brainstorming
     * skill's preamble filed under "WHAT JOSH SAID". The scrubbing added earlier that morning was
     * treating symptoms one at a time; this is the source.
     *
     * It also inflated `substance`: duplicates doubled his prose count, so the local score was
     * measuring the harness as much as the man.
     *
     * A genuine turn is `type: "user"`. `isSidechain` marks a subagent's conversation, which is
     * another model's words — the same reason `findSessions` skips a `subagents/` directory.
     */
    /*
     * Resolved to "other" rather than falling back to `event.type`, which is the bug a test caught
     * in the first version of this fix: a sidechain event has `type: "user"`, so a fallback of
     * `event.type` handed it straight back as a user turn and the subagent exclusion did nothing.
     * Anything not positively recognised is neither.
     */
    const onMainThread = event.isSidechain !== true;
    const role = event.type === "user" && onMainThread
      ? "user"
      : event.type === "assistant" && onMainThread
      ? "assistant"
      : "other";
    const content = event.message?.content;

    if (role === "user" && typeof content === "string") {
      turns++;
      const his = hisOwnWords(content);
      if (his) userMessages.push(his);
    } else if (role === "user" && Array.isArray(content)) {
      /*
       * ONCE PER EVENT, not once per text block.
       *
       * `turns++` was inside the block loop, so a single message arriving as three text blocks
       * counted as three turns. Nothing scores on `turns` any more, but it is printed in the digest
       * for the judge to read, and an inflated count is a lie to the judge — a "40-turn session"
       * that was twelve exchanges reads as far busier than it was.
       */
      turns++;
      for (const block of content) {
        if (block.type === "text" && block.text) {
          // THE SAME FILTER AS THE STRING BRANCH. It had none, which is half of how injected
          // context reached the digest — see hisOwnWords.
          const his = hisOwnWords(block.text);
          if (his) userMessages.push(his);
        }
        // tool_result blocks are deliberately ignored: that is where code and output live.
        if (block.type === "tool_result" && typeof block.content === "string") {
          if (/error|exception|failed|traceback/i.test(block.content.slice(0, 500))) errors++;
        }
      }
    } else if (role === "assistant" && Array.isArray(content)) {
      for (const block of content) {
        if (block.type === "text" && block.text) {
          const t = block.text.trim();
          if (t.length > 40 && t.length < 1200) assistantSummaries.push(t);
        }
        if (block.type === "tool_use") {
          const name = block.name ?? "";
          if (name === "Write" && block.input?.file_path) filesWritten.add(block.input.file_path);
          if ((name === "Bash" || name === "PowerShell") && block.input?.command) {
            const cmd = String(block.input.command);
            if (/^git (commit|revert|reset)/.test(cmd.trim())) commands.push(cmd.slice(0, 200));
          }
        }
      }
    }
  }

  return { file, startedAt, turns, userMessages, assistantSummaries, filesWritten, commands, errors };
}

/**
 * Read the bar this machine calibrated for itself.
 *
 * WHY scan() DEFAULTS TO THIS, AND WHAT IT FIXES.
 *
 * `scan()` defaulted to `MIN_SCORE`, and `scanner.mjs` passed `config.bar`. So the scheduled job
 * used the calibrated bar and `scan_sessions` — the MCP tool, the one path with a test — used the
 * hard-coded default, on the same machine, with nothing anywhere saying they differed. One bar now.
 *
 * Reads the file rather than caching it, because `--recalibrate` rewrites it between runs.
 */
export function configuredBar() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
    if (typeof cfg.bar === "number" && Number.isFinite(cfg.bar)) {
      return {
        bar: cfg.bar,
        calibrated: cfg.calibration?.calibrated === true,
        selector: cfg.calibration?.selector ?? null,
      };
    }
  } catch { /* not installed, or a config this version cannot read */ }
  return { bar: MIN_SCORE, calibrated: false, selector: null };
}

/**
 * Blocks that Claude Code injects into a user-role event and that Josh never typed.
 *
 * Matched as whole elements, closing tag or not, because `<system-reminder>` is sometimes
 * unterminated at the end of a message.
 */
const INJECTED_BLOCK =
  /<(system-reminder|command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|pasted_content|task-notification|untrusted-data[^>]*)\b[\s\S]*?(<\/\1>|$)/gi;

/** A line of an injected block that survived as plain text, e.g. a stray closing tag. */
const STRAY_TAG = /<\/?[a-z][a-z0-9_-]*(\s[^>]*)?>/gi;

/**
 * Credential shapes, redacted before anything leaves this machine.
 *
 * FOUND BY READING A REAL DIGEST, 4 December 2026, and it is the reason to read output rather than
 * reason about it. A session on this laptop contained a GitHub personal access token — pasted into
 * the chat by hand, twice — and the digest was about to carry it to a model. The old filter could
 * not have caught it: the message was ordinary prose with a token in the middle, so there was no
 * tag to strip and no reason to drop it.
 *
 * Clause 15.4 is why the digest carries no code and no tool output. A pasted secret is a third
 * category nobody had thought of, and it is the worst of the three: an email address identifies
 * someone, a key lets somebody act.
 *
 * REDACTED, NOT DROPPED. The sentence around a token is usually his — "this is the github access
 * token, use it" is a real instruction and part of what happened. Losing the sentence to protect
 * the token would be the over-correction; the judge needs the former and must never see the latter.
 *
 * The list is shapes we can recognise, not a guarantee. It is a floor, like every other screen in
 * this system, and an unrecognised secret still gets through — which is worth saying rather than
 * implying the digest is now safe by construction.
 */
const SECRET_SHAPES = [
  // GitHub: classic, fine-grained, and the app/OAuth families.
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  // OpenAI / Anthropic style, including the project-scoped shapes.
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  // Supabase's current key prefixes, and anything JWT-shaped (the older service keys).
  /\bsb_(secret|publishable)_[A-Za-z0-9_-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  // Apify, Slack, Google, AWS.
  /\bapify_api_[A-Za-z0-9]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  // A long opaque value introduced as a credential, whatever the vendor.
  /\b(?:token|api[_-]?key|secret|password|passwd|bearer)\b\s*[:=]\s*["']?[A-Za-z0-9_\-.]{20,}["']?/gi,
  /*
   * `<prefix>_live_<...>` and friends — the shape most SaaS vendors use, and the one that caught
   * this system's own console key. Found on 4 December in a real session: `xp_live_9b12845d_…`,
   * pasted by hand, which is the key `worker-engage` uses to scrape LinkedIn. Not a shape any of
   * the vendor-specific patterns above would have matched.
   */
  /\b[a-z][a-z0-9]{1,12}_(?:live|test|prod|secret|key)_[A-Za-z0-9_-]{12,}/gi,
  /*
   * A bare long hex string, which is what most of these degrade to once the prefix is stripped.
   *
   * 48 and not 40, deliberately: a git SHA is exactly 40 hex and commit commands reach the digest
   * legitimately. Redacting those would lose real context to catch nothing — no credential this
   * system has ever seen is exactly 40 characters of hex.
   */
  /\b[0-9a-f]{48,}\b/g,
];

/** Replace anything credential-shaped with a marker that says what was removed. */
function withoutSecrets(text) {
  let out = text;
  for (const shape of SECRET_SHAPES) out = out.replace(shape, "[credential redacted]");
  return out;
}

/**
 * Harness text that arrives as a user message with no tag around it, and is not Josh.
 *
 * Found by reading a real digest: three of the first fifteen "things Josh said" in one session were
 * `Another Claude session sent a message: [Subagent hand-back] The text below is the final report of
 * a subagent…` — another model's output, in a block headed "his words only", in a prompt whose job
 * is to work out what HE thinks. A judge reading that would attribute a subagent's reasoning to him.
 *
 * Matched as a prefix on the whole message rather than stripped, because unlike a `<system-reminder>`
 * stapled to the end of something he typed, these messages are injected whole: there is no part of
 * them that is his.
 */
const NOT_HIS_MESSAGE = [
  "another claude session sent a message",
  "[subagent hand-back]",
  "this session is being continued from a previous conversation",
  "caveat: the messages below were generated by the user while running local commands",
  "[request interrupted",
  "api error",
  /*
   * A skill's own preamble, which Claude Code injects as a genuine `type: "user"` event — so the
   * api-request-blob fix does not catch it. Seen in real digests as "Base directory for this skill:
   * …/brainstorming # Brainstorming You are very good at building…", filed under "WHAT JOSH SAID".
   * It is instructions to a model, and a judge reading it would take a skill's opinions for his.
   */
  "base directory for this skill:",
];

/**
 * What of this event is actually JOSH, in his own words. Returns "" when none of it is.
 *
 * WHY THIS EXISTS, AND IT IS THE MOST IMPORTANT FUNCTION IN THIS FILE.
 *
 * The digest is sent off this machine to a model. Clause 15.4 is why it carries no code and no tool
 * output — and the filter that was supposed to keep injected context out was
 *
 *     if (content.length < 2000 && !content.startsWith("<")) userMessages.push(content.trim())
 *
 * which is wrong three ways, and running it on a real session showed all three at once:
 *
 *   1. It tested the RAW string. A message beginning with a newline before its tag — which the
 *      `/export` and `/resume` command records do — does not "start with <", so the whole
 *      `<command-name>…` record went into the digest as something Josh said.
 *   2. It only rejected a message that STARTS with a tag. A compaction message starts with "This
 *      session is being continued from a previous conversation" and carries `<system-reminder>`
 *      blocks inline — and those reminders contain, among other things, **the user's email
 *      address**. That was being shipped to a model, attributed to Josh, from a function whose
 *      header says it carries nothing but his words.
 *   3. The array branch had no filter at all.
 *
 * So the blocks are stripped from WITHIN the text rather than used to reject it, what is left has
 * to still be a real sentence, and both branches go through here.
 *
 * It is deliberately a strip-and-keep rather than a reject: a message where he says something and
 * a reminder was appended is still something he said, and throwing it away would lose his words to
 * protect them.
 */
function hisOwnWords(raw) {
  const text = withoutSecrets(
    String(raw ?? "").replace(INJECTED_BLOCK, " ").replace(STRAY_TAG, " "),
  ).trim();
  if (!text) return "";

  // Injected whole, so dropped whole. See NOT_HIS_MESSAGE.
  const head = text.slice(0, 120).toLowerCase();
  if (NOT_HIS_MESSAGE.some((p) => head.includes(p))) return "";

  // The length cap is applied AFTER stripping, so a short message with a long reminder stapled to
  // it is no longer discarded for being 4,000 characters of somebody else's text.
  if (text.length >= 2000) return text.slice(0, 2000);
  return text;
}

/**
 * Is this one of Josh's sentences, or is it him steering the work?
 *
 * The distinction the old selector tried to make with a keyword list and got backwards. A session
 * of "y", "continue", "fix that", "/clear" has turns, errors and file writes, and contains none of
 * his thinking. A session of three paragraphs explaining what he wants and why is the opposite. The
 * test is FORM, not content: nothing here looks at what he said, only at whether he said it in
 * sentences.
 */
function isProse(m) {
  const t = collapse(m, 4000);
  if (!t) return false;
  // A slash command or a pasted block is not him talking.
  if (t.startsWith("/") || t.startsWith("```")) return false;
  const words = t.match(/[A-Za-z][A-Za-z'\u2019-]+/g) ?? [];
  if (words.length < 8) return false;
  // Punctuation-dense means a path, a snippet or a stack trace rather than a sentence.
  const punct = (t.match(/[/\{};=<>|$]/g) ?? []).length;
  return punct / t.length < 0.08;
}

/**
 * THE LOCAL FILTER, AND IT NO LONGER JUDGES WHETHER A SESSION IS INTERESTING.
 *
 * Replaced `assess()` on 4 December 2026. What `assess` did, and why it had to go:
 *
 *   const decisionHits = DECISION_MARKERS.filter((m) => text.includes(m));
 *   if (decisionHits.length === 0) return { interesting: false };
 *
 * Reflective keywords — "actually", "turns out", "i was wrong" — were the ONLY route to a non-zero
 * score, so a session was discarded before any model saw it unless Josh happened to narrate a
 * realisation out loud. It ran once, on 5 October, produced three candidates in two months, and all
 * three were killed or parked. Josh asked for a different question on 29 November: read them the
 * way his reader would. That is a judgement about an audience, and this file cannot make it — there
 * is no model here and there must not be a key on a laptop.
 *
 * So the split: this measures HOW MUCH OF JOSH IS IN THE FILE, and `worker-triage` decides whether
 * his reader would care, against the `audience` section of his own library. Neither does the other's
 * job, and this number never enters a prompt — a judge handed something labelled "score" will use it
 * to pick a strength.
 *
 * THE NUMERIC CONTRACTS THIS MUST HOLD, each of which something else silently depends on:
 *
 *   1. `interesting` is `score >= bar` as the LAST expression. `calibrate()` passes `bar: Infinity`
 *      to guarantee a 30-day pass sends nothing. Decide `interesting` any earlier and the weekly
 *      recalibration becomes an unattended 30-day send run.
 *   2. Floor-rejected scores exactly 0; anything that passes the floor scores strictly above 0.
 *      `pickBar` filters `n > 0` to mean "worth a model read", and takes a percentile of what is
 *      left. `assess` broke this: `score -= boring * 4` and `-5` for a long session could push a
 *      passing session negative, so the live calibrated bar has been computed on a sample that
 *      silently excluded exactly the sessions its penalties fired on. Here no term is negative and
 *      600 characters of prose forces `volume >= 3.6`, so the invariant holds structurally.
 *   3. Scores are fractional and spread. `scan` sorts by score and truncates to MAX_PER_RUN; a
 *      coarse or constant score makes that sort a no-op and the survivors filesystem order.
 */
function substance(s, bar = configuredBar().bar) {
  const prose = s.userMessages.filter(isProse);
  /*
   * COUNTED AT 4,000 CHARACTERS PER MESSAGE, not in full, and that is deliberate.
   *
   * One 200,000-character paste is not fifty times the thinking of a 4,000-character one — it is
   * usually a document he dropped in. So each message contributes at most 4,000, and a session gets
   * its volume from HAVING MANY MESSAGES rather than from one enormous one. The real corpus runs
   * from 3 to 2,150 of his messages, so that is where the spread actually comes from.
   *
   * Worth knowing when writing a fixture: three giant messages saturate at ~12,000 and look like a
   * medium session, which is correct behaviour and caught a wrong test rather than a wrong rule.
   */
  const chars = prose.reduce((n, m) => n + collapse(m, 4000).length, 0);
  const words = new Set(
    prose.join(" ").toLowerCase().match(/[a-z][a-z'\u2019-]+/g) ?? [],
  );

  const measured = {
    his_messages: s.userMessages.length,
    prose_messages: prose.length,
    his_prose_chars: chars,
    distinct_words: words.size,
    files_written: s.filesWritten.size,
    notable_commands: s.commands.length,
  };

  // The floor. Not a judgement about merit — a statement that there is too little of him here for a
  // model read to be worth paying for.
  if (s.userMessages.length < FLOOR.messages || chars < FLOOR.prose_chars) {
    return { interesting: false, score: 0, below_floor: true, measured };
  }

  /*
   * THE DIVISORS ARE MEASURED, NOT CHOSEN, and the first version of them was wrong.
   *
   * Written with `chars / 200`, `words / 40` and a cap of 12, every term saturated on the smallest
   * real session: 23 of 26 sessions on this machine scored between 27.0 and 28.5. The score was
   * effectively constant, which breaks the one contract `scan` depends on — it sorts by score and
   * truncates to MAX_PER_RUN, so a constant score makes the survivors filesystem order rather than
   * merit. `eval/calibrate-cc.mjs` caught it on the first run, which is the whole reason this repo
   * says to measure a threshold before trusting it.
   *
   * Measured across the 23 sessions above the floor on 4 December 2026:
   *
   *   his prose chars    2,498 .. 635,830   median 13,584    p75 46,647
   *   prose messages         3 .. 2,150     median     46    p75    111
   *   distinct words       158 .. 5,495     median    507    p75    834
   *   prose share         0.31 .. 1.00      median   0.64
   *
   * So the divisors sit at the BOTTOM of each real range rather than below it, and the logs spread
   * two and a half orders of magnitude instead of flattening them. A median session now scores
   * about 15, p75 about 18, the largest about 29 — which is a sort that discriminates.
   */

  // How much of his own prose there is. Log, because volume saturates: a 600,000-character session
  // is not fifty times the session a 13,000-character one is.
  const volume = Math.min(12, 5 * Math.log10(1 + chars / 2500));
  // What fraction of his turns were sentences rather than instructions. 0.31 to 1.00 in practice.
  const share = 6 * (prose.length / Math.max(1, s.userMessages.length));
  // How much subject matter is present. One sentence repeated has no breadth.
  const breadth = Math.min(6, 4 * Math.log10(1 + words.size / 150));
  /*
   * How much of his prose the digest will physically carry.
   *
   * This one SHOULD saturate, and that is not the flaw above: `buildDigest` samples 25 of his
   * messages, so beyond 25 his words never reach the server and there is nothing more to pay for.
   * Kept small for exactly that reason — it rewards having enough to fill the digest and then stops
   * having an opinion.
   */
  const reach = 3 * Math.min(1, prose.length / 25);
  // Concrete fields for the judge to anchor on. Capped so it can never carry a session alone.
  const artefacts = (s.filesWritten.size > 0 ? 1 : 0) + (s.commands.length > 0 ? 1 : 0);

  const score = Math.round((volume + share + breadth + reach + artefacts) * 10) / 10;

  return { interesting: score >= bar, score, below_floor: false, measured };
}

/**
 * What gets sent: Josh's own words and the shape of what happened. Never code, never tool output,
 * never file contents (15.4).
 */
function buildDigest(s, verdict) {
  const parts = [];
  parts.push(`SESSION: ${path.basename(s.file, ".jsonl")}`);
  parts.push(`Started: ${s.startedAt ?? "unknown"} | Turns: ${s.turns} | Failures seen: ${s.errors}`);

  /*
   * WHAT THE LOCAL FILTER MEASURED — counts only, and no verdict.
   *
   * This line used to read `Local filter flagged: worked something out in his own words (actually,
   * turns out)`. That is a novelty claim injected straight into the judge's prompt, from a filter
   * whose whole premise was wrong, and the judge had no instruction telling it what the line was or
   * how much to trust it. The score is deliberately NOT here either: a number labelled "score"
   * anchors `strength`, which is the other model's job.
   */
  const m = verdict.measured ?? {};
  parts.push(
    `What the local filter measured (counts, not a verdict — it judged only whether there was ` +
      `enough of Josh here to be worth reading): ${m.prose_messages ?? 0} of ` +
      `${m.his_messages ?? 0} of his messages were sentences, ${m.his_prose_chars ?? 0} characters.`,
  );
  parts.push("");

  /*
   * HIS FIRST 15 AND HIS LAST 10, labelled, instead of the first 25.
   *
   * The judge is hunting a finding, and findings land at the END of a session — the last thing he
   * says is usually what he worked out. The old slice showed the first 25 and nothing after, so in
   * a 61-message session the last 46 of his messages were invisible while the last 5 of the
   * assistant's were not. Said out loud as a sample of N, because a judge that thinks it has seen
   * everything reasons differently from one that knows it has not.
   */
  const total = s.userMessages.length;
  const head = s.userMessages.slice(0, 15);
  const tail = total > 25 ? s.userMessages.slice(-10) : s.userMessages.slice(15);

  parts.push(
    total > 25
      ? `WHAT JOSH SAID (his words only — his first 15 and his last 10, of ${total}):`
      : "WHAT JOSH SAID (his words only):",
  );
  for (const msg of head) parts.push(`  - ${collapse(msg, 300)}`);
  if (total > 25) parts.push(`  ... ${total - 25} message(s) not shown ...`);
  for (const msg of tail) parts.push(`  - ${collapse(msg, 300)}`);

  if (s.assistantSummaries.length > 0) {
    parts.push("");
    parts.push("WHAT WAS WORKED OUT (assistant explanation, for context only):");
    for (const a of s.assistantSummaries.slice(-5)) parts.push(`  - ${collapse(a, 300)}`);
  }
  if (s.filesWritten.size > 0) {
    parts.push("");
    parts.push(`FILES CREATED: ${[...s.filesWritten].slice(0, 15).map((f) => path.basename(f)).join(", ")}`);
  }
  if (s.commands.length > 0) {
    parts.push(`NOTABLE COMMANDS: ${s.commands.slice(0, 5).join(" | ")}`);
  }

  /*
   * ONE LAST PASS OVER THE WHOLE THING, which is the only guarantee worth having.
   *
   * `hisOwnWords` already redacts what he typed, but his messages are not the only thing in here:
   * the assistant explanations are quoted, and NOTABLE COMMANDS carries real shell text including
   * commit messages. A secret can arrive by any of those routes, and scrubbing each producer
   * separately means the next field somebody adds is unprotected by default.
   *
   * This is the single point everything passes through on its way off the machine, so the sweep
   * belongs here. Cheap, and it makes the guarantee a property of the digest rather than of
   * remembering.
   */
  return withoutSecrets(parts.join("\n")).slice(0, MAX_DIGEST_CHARS);
}

function collapse(text, max) {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

/**
 * Hand the digests to worker-triage, which applies the SECOND filter and the daily cap (4.4.3).
 *
 * Never a direct database write, from here or from anywhere else that calls this. The local pass is
 * a heuristic and heuristics drift; the server pass is the backstop that stops a drifted heuristic
 * becoming a wall of candidates Josh stops reading. A caller that inserted straight into `moments`
 * would skip it, so no caller is given that option.
 *
 * `opts` exists so the MCP tool can pass its own credentials rather than inheriting this process's.
 */
export async function send(digests, opts = {}) {
  const url = opts.url ?? process.env.CONTENT_SYSTEM_URL;
  const key = opts.key ?? process.env.CONTENT_SYSTEM_KEY;
  if (!url || !key) throw new Error("CONTENT_SYSTEM_URL and CONTENT_SYSTEM_KEY must be set");

  const res = await fetch(`${url.replace(/\/$/, "")}/worker-triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ source: "claude_code", digests }),
  });
  if (!res.ok) throw new Error(`upload failed: ${res.status} ${await res.text()}`);
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return { seen: {} };
  }
}

function saveState(state) {
  // Keep the file from growing without bound as sessions accumulate.
  const entries = Object.entries(state.seen);
  if (entries.length > 5000) {
    state.seen = Object.fromEntries(entries.slice(-3000));
  }
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}



// Exported so the calibration harness (eval/calibrate-cc.mjs) and the unit tests can exercise the
// filter directly. Threshold choices should be made against Josh's own corpus, not assumed.
//
// `assess` and `DECISION_MARKERS` are GONE rather than renamed, deliberately. `eval/calibrate-cc.mjs`
// imported both by name and kept its own inline copy of the gate conditions, and it is not in
// `npm test` — so a rename would have left it printing a confident, well-formatted funnel describing
// a selector that no longer exists. A deleted export fails at module load instead.
export {
  buildDigest,
  findSessions,
  hisOwnWords,
  isProse,
  LOOKBACK_DAYS,
  readSession,
  saveState,
  substance,
};

/**
 * The bar for ONE machine, chosen from that machine's own sessions.
 *
 * The default of 12 was set against a corpus that was not Josh's. On the first machine this was
 * installed on, the best session in three days scored 4.4, so the default meant nothing would ever
 * pass and the input would stay silent while looking finished.
 *
 * Target: about `perWeek` sessions a week over the scored window (4.4.3 — a few a week, never ten a
 * day). Only scores above zero count, and that filter is load-bearing: zero means the session did
 * not clear `substance`'s floor, so there is not enough of Josh in it to be worth a model read and
 * no bar should let it through. `substance` guarantees the invariant structurally — floor-rejected
 * scores exactly 0, floor-passed scores strictly above 0, and no term is ever negative.
 *
 * `assess` did NOT hold that, which is worth knowing before trusting any bar calibrated before
 * 4 December: its `-= boring * 4` and `-5` for a long session could push a passing session
 * negative, so those sessions were dropped from this sample and every bar was a percentile of a
 * set that silently excluded exactly the sessions its penalties fired on.
 *
 * `perWeek` is a MODEL-READ budget, not a candidate budget. The caller passes `READ_PER_WEEK`; the
 * candidate budget is `cc_candidates_per_day`, enforced server-side.
 *
 * A machine with FEWER reflective sessions than the target gets a bar every one of them clears. An
 * earlier version kept the default of 12 whenever there were under ten, and the first real machine
 * — three reflective sessions a month — was installed, scheduled and reporting, with a bar nothing
 * on it could ever reach. Three a month is already under the target, so there is nothing to hold
 * back. Only a machine with no reflective session at all keeps the default.
 */
export function pickBar(scores, { spanDays, perWeek = 2 } = {}) {
  const positive = scores.filter((n) => n > 0).sort((a, b) => b - a);
  if (positive.length === 0) {
    return {
      bar: MIN_SCORE,
      calibrated: false,
      sample: 0,
      why: `no session in ${spanDays} days had reflective language yet, so the default bar of ${MIN_SCORE} stays until the next calibration`,
    };
  }
  const target = Math.max(1, Math.round(perWeek * Math.max(spanDays / 7, 1)));
  // Ties at the boundary all pass. Stepping above them could shut out every session when the scores
  // are bunched, and the per-run and daily caps already hold the volume.
  const bar = positive[Math.min(target, positive.length) - 1];
  return {
    bar,
    calibrated: true,
    sample: positive.length,
    why: positive.length <= target
      ? `${positive.length} reflective sessions in ${spanDays} days is under ${perWeek} a week, so all of them clear it`
      : `about ${perWeek} a week, measured across ${positive.length} reflective sessions in ${spanDays} days`,
  };
}

// Only run when invoked directly, so importing the filter does not start a send.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(`cc-agent failed: ${err.message}`);
    process.exit(1);
  });
}
