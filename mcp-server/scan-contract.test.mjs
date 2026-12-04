/**
 * What `scan()` promises the rest of the pipeline, driven against a fixture tree.
 *
 * None of this could be tested before: `PROJECTS_DIR` was a module constant pointing at
 * `~/.claude/projects`, so the only way to exercise `scan` was to have real sessions on the machine
 * running the tests. `projectsDir()` reads `CC_PROJECTS_DIR` instead, which is the whole reason it
 * became a function.
 *
 * The property that most needed this: `scan({ bar: Infinity })` sends nothing. `calibrate()` relies
 * on it to keep a weekly, unattended, 30-day pass from becoming a 30-day SEND run, and it was
 * resting on a line of reasoning rather than on anything that checked.
 *
 * WHY IT WRITES ITS OWN SEEN-LIST: `scan` reads and mutates `~/.claude/.content-system-state.json`
 * through `loadState`, which is not redirectable. So these tests assert on the `state` object
 * `scan` RETURNS — which is what `saveState` would have persisted — rather than on the file. That
 * is the same object the real callers decide about, so it is the right thing to assert on anyway.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WORDS = `segment prioritisation outbound cadence territory quota pipeline forecast discovery
  objection champion procurement renewal expansion onboarding ramp attainment enablement coverage
  conversion`.trim().split(/\s+/);

/** A session file with `n` messages of real sentences, so it clears the substance floor. */
function sessionFile(dir, name, n, { ageMinutes = 240 } = {}) {
  const lines = [];
  for (let i = 0; i < n; i++) {
    lines.push(JSON.stringify({
      type: "user",
      timestamp: "2026-12-01T09:00:00.000Z",
      message: {
        role: "user",
        content: `The thing worth working out about ${WORDS[i % WORDS.length]} here is whether it ` +
          `moves the number at all, or whether it only looks like it does from this angle.`,
      },
    }));
  }
  const file = path.join(dir, `${name}.jsonl`);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  const when = Date.now() - ageMinutes * 60_000;
  fs.utimesSync(file, when / 1000, when / 1000);
  return file;
}

function tree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cc-scan-"));
  fs.mkdirSync(path.join(root, "proj-a"), { recursive: true });
  fs.mkdirSync(path.join(root, "proj-a", "subagents"), { recursive: true });
  return root;
}

/** Imported fresh per test, because `projectsDir()` is read at call time but the module caches. */
async function freshScan(root, extraEnv = {}) {
  const before = { ...process.env };
  process.env.CC_PROJECTS_DIR = root;
  Object.assign(process.env, extraEnv);
  try {
    const mod = await import(`../cc-agent/index.mjs?t=${Math.random()}`);
    return mod;
  } finally {
    for (const k of Object.keys(extraEnv)) delete process.env[k];
    if (before.CC_PROJECTS_DIR === undefined) delete process.env.CC_PROJECTS_DIR;
    else process.env.CC_PROJECTS_DIR = before.CC_PROJECTS_DIR;
  }
}

test("bar: Infinity scores every session and sends none of them", async () => {
  /*
   * THE ONE THAT PAYS FOR THIS WHOLE FILE.
   *
   * `calibrate()` runs `scan({ lookbackDays: 30, ignoreSeen: true, bar: Infinity })` every week,
   * unattended, and the only thing stopping it posting a month of sessions to the server is that
   * `substance` ends on `score >= bar`. A refactor that decided `interesting` any earlier would
   * turn calibration into the largest send this system can make, and nothing would have caught it.
   */
  const root = tree();
  const dir = path.join(root, "proj-a");
  sessionFile(dir, "aaaa", 30);
  sessionFile(dir, "bbbb", 60);

  const { scan } = await freshScan(root);
  process.env.CC_PROJECTS_DIR = root;
  const r = await scan({ bar: Infinity, ignoreSeen: true, lookbackDays: 30 });
  delete process.env.CC_PROJECTS_DIR;

  assert.equal(r.available, true);
  assert.equal(r.digests.length, 0, "calibration would have SENT these");
  assert.ok(r.allScores.length >= 2, "nothing was scored, so there is no distribution to calibrate");
  assert.ok(r.allScores.every((n) => n > 0), `a floor-passing session scored zero: ${r.allScores}`);
});

test("a session held back by the per-run cap is NOT marked seen", async () => {
  /*
   * PERMANENT DATA LOSS, FIXED. `state.seen[file]` was set at the top of the loop, before the sort
   * and the trim — so the fourth-best digest of a run was marked seen and never offered again,
   * reported only as a number called `overflow`. With a bar aimed at two a week that never
   * happened; with one aimed at ten it happens on the first run after a reinstall.
   */
  const root = tree();
  const dir = path.join(root, "proj-a");
  const files = [10, 20, 30, 40, 50].map((n, i) => sessionFile(dir, `s${i}`, n));

  const { scan } = await freshScan(root);
  process.env.CC_PROJECTS_DIR = root;
  const r = await scan({ bar: 0, ignoreSeen: true, lookbackDays: 30 });
  delete process.env.CC_PROJECTS_DIR;

  assert.ok(r.overflow > 0, "the cap did not bite, so this test proves nothing");
  assert.equal(r.digests.length, 3, "MAX_PER_RUN is not 3 any more — re-read this test");

  const sent = new Set(r.digests.map((d) => d.session_id));
  const seen = new Set(Object.keys(r.state.seen).map((f) => path.basename(f, ".jsonl")));

  for (const f of files) {
    const id = path.basename(f, ".jsonl");
    if (sent.has(id)) {
      assert.ok(seen.has(id), `${id} was sent and not marked seen — it will be sent twice`);
    } else {
      assert.ok(
        !seen.has(id),
        `${id} was held back by the cap AND marked seen, so it is lost for good`,
      );
    }
  }
});

test("a session still being written is counted, not read", async () => {
  /*
   * `worker-triage` dedupes on `triage:<source>:<session_id>`, so THE FIRST DIGEST OF A SESSION
   * WINS FOREVER. Reading one Josh is still in the middle of locks out the finding that has not
   * happened yet — permanently, because the dedupe never lets a second digest of it through.
   */
  const root = tree();
  const dir = path.join(root, "proj-a");
  sessionFile(dir, "settled", 30, { ageMinutes: 240 });
  sessionFile(dir, "open-now", 30, { ageMinutes: 5 });

  const { scan } = await freshScan(root);
  process.env.CC_PROJECTS_DIR = root;
  const r = await scan({ bar: 0, ignoreSeen: true, lookbackDays: 30 });
  delete process.env.CC_PROJECTS_DIR;

  assert.equal(r.still_open, 1, "the open session was not held back");
  const ids = r.digests.map((d) => d.session_id);
  assert.ok(ids.includes("settled"));
  assert.ok(!ids.includes("open-now"), "a session being written right now was digested");
});

test("a subagents directory is never read", async () => {
  // Most .jsonl files under ~/.claude/projects are subagent logs, not Josh talking. Reading them
  // would put another model's words in a digest attributed to him.
  const root = tree();
  sessionFile(path.join(root, "proj-a"), "real", 30);
  sessionFile(path.join(root, "proj-a", "subagents"), "notjosh", 30);

  const { scan } = await freshScan(root);
  process.env.CC_PROJECTS_DIR = root;
  const r = await scan({ bar: 0, ignoreSeen: true, lookbackDays: 30 });
  delete process.env.CC_PROJECTS_DIR;

  const ids = r.digests.map((d) => d.session_id);
  assert.ok(ids.includes("real"));
  assert.ok(!ids.includes("notjosh"), "a subagent log was digested as Josh's own words");
});

test("the three silences are counted separately", async () => {
  /*
   * "Nothing had enough of him in it", "there was, and this machine's bar is above it", and "a file
   * would not parse" used to arrive as one number called `skipped`. Only the middle one is a reason
   * to recalibrate, and it was the one that could not be seen.
   */
  const root = tree();
  const dir = path.join(root, "proj-a");
  sessionFile(dir, "plenty", 60);
  sessionFile(dir, "thin", 1);
  fs.writeFileSync(path.join(dir, "broken.jsonl"), "not json at all\n");
  const broken = path.join(dir, "broken.jsonl");
  const when = Date.now() - 240 * 60_000;
  fs.utimesSync(broken, when / 1000, when / 1000);

  const { scan } = await freshScan(root);
  process.env.CC_PROJECTS_DIR = root;
  const high = await scan({ bar: 10_000, ignoreSeen: true, lookbackDays: 30 });
  delete process.env.CC_PROJECTS_DIR;

  assert.equal(high.digests.length, 0);
  assert.ok(high.below_floor >= 1, "the one-message session was not counted as below the floor");
  assert.ok(high.below_bar >= 1, "the full session was not counted as below the bar");
  assert.equal(
    high.skipped,
    high.below_floor + high.below_bar + high.unreadable,
    "skipped is no longer the sum of the three, so an older reader of it is now wrong",
  );
});

test("a missing projects directory is a clean answer, not a throw", async () => {
  const root = path.join(os.tmpdir(), `cc-nope-${Math.random().toString(36).slice(2)}`);
  const { scan } = await freshScan(root);
  process.env.CC_PROJECTS_DIR = root;
  const r = await scan({ bar: 0 });
  delete process.env.CC_PROJECTS_DIR;

  assert.equal(r.available, false);
  assert.equal(r.digests.length, 0);
  assert.equal(r.state, null, "a machine with no sessions must not write a seen-list");
  assert.equal(typeof r.bar, "number", "the bar is reported even when there is nothing to scan");
});

test("maxFiles caps a calibration pass and says that it did", async () => {
  /*
   * The Windows task is killed at 30 minutes with MultipleInstancesPolicy: IgnoreNew, and the
   * seen-list is saved only after a successful POST. So on a large corpus the 30-day calibration
   * can be killed mid-run every time, forever, and the bar never gets set — while the machine just
   * looks stale. Reported rather than silent, because a cap nobody can see is the fault this repo
   * keeps finding.
   */
  const root = tree();
  const dir = path.join(root, "proj-a");
  for (let i = 0; i < 6; i++) sessionFile(dir, `c${i}`, 20, { ageMinutes: 240 + i * 60 });

  const { scan } = await freshScan(root);
  process.env.CC_PROJECTS_DIR = root;
  const r = await scan({ bar: Infinity, ignoreSeen: true, lookbackDays: 30, maxFiles: 2 });
  delete process.env.CC_PROJECTS_DIR;

  assert.equal(r.allScores.length, 2, "maxFiles did not cap the read");
  assert.equal(r.scanned_of_available, "2 of 6");
});
