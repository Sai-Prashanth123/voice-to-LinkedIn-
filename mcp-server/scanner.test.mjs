/**
 * Claude Code session tracking over the connector (4.4).
 *
 * The input these cover was silent for a month while looking finished. Each test is a way it could
 * go silent again without anybody noticing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { pickBar, MIN_SCORE } from "../cc-agent/index.mjs";
import { render, TARGET } from "./scripts/embed-scanner.mjs";
import { handleSessionRoutes } from "./http.mjs";
import { toolsForScope } from "./auth.mjs";
import { tools } from "./tools/index.mjs";

const ENV = {
  MCP_READ_TOKEN: "read-token-aaaaaaaaaaaaaaaa",
  MCP_WRITE_TOKEN: "write-token-bbbbbbbbbbbbbbb",
  SUPABASE_URL: "https://example.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "x",
};

test("the served scanner is the one in the repository", () => {
  // A stale embed is a second copy of the filter that nobody reads, running on every machine.
  assert.equal(
    fs.readFileSync(TARGET, "utf8"),
    render(),
    "generated/scanner-files.mjs is stale: run npm run embed:scanner",
  );
});

test("calibration aims at about two sessions a week", () => {
  const scores = Array.from({ length: 60 }, (_, i) => i + 1); // 60 reflective sessions, 1..60
  const { bar, calibrated } = pickBar([0, 0, 0, ...scores], { spanDays: 28 });
  assert.equal(calibrated, true);
  const passing = scores.filter((s) => s >= bar).length;
  assert.equal(passing, 8, "four weeks at two a week");
});

test("a machine with few reflective sessions lets all of them through", () => {
  // The first real machine: 3 reflective sessions in 30 days, and a bar of 12 none could reach.
  const r = pickBar([4.4, 2.1, 3, 0, 0], { spanDays: 30 });
  assert.equal(r.calibrated, true);
  assert.equal(r.bar, 2.1);
});

test("a machine with no reflective session keeps the default", () => {
  const r = pickBar([0, 0, 0], { spanDays: 30 });
  assert.equal(r.calibrated, false);
  assert.equal(r.bar, MIN_SCORE);
});

test("a machine whose best score is low still gets a bar something can pass", () => {
  // The first real machine scored 4.4 at best against a default of 12.
  const scores = Array.from({ length: 20 }, (_, i) => 0.5 + i * 0.2);
  const { bar } = pickBar(scores, { spanDays: 30 });
  assert.ok(bar <= Math.max(...scores));
});

test("the scanner download is public and serves both files", async () => {
  for (const f of ["scanner.mjs", "index.mjs"]) {
    const res = await handleSessionRoutes(new Request(`https://h/functions/v1/mcp/scanner/${f}`), { env: ENV });
    assert.equal(res.status, 200, f);
    assert.ok((await res.text()).length > 1000);
  }
  const missing = await handleSessionRoutes(new Request("https://h/mcp/scanner/secrets.mjs"), { env: ENV });
  assert.equal(missing.status, 404);
});

test("reporting sessions refuses no token and the read token", async () => {
  const post = (auth) => handleSessionRoutes(new Request("https://h/mcp/sessions", {
    method: "POST",
    headers: auth ? { authorization: `Bearer ${auth}` } : {},
    body: JSON.stringify({ digests: [] }),
  }), { env: ENV });

  assert.equal((await post(null)).status, 401);
  assert.equal((await post("wrong-token-cccccccccccccccc")).status, 401);
  assert.equal((await post(ENV.MCP_READ_TOKEN)).status, 403);
});

test("other paths are left to the MCP handler", async () => {
  assert.equal(await handleSessionRoutes(new Request("https://h/functions/v1/mcp"), { env: ENV }), null);
});

test("both tracking tools reach the hosted connector", () => {
  const hosted = toolsForScope(tools, "write").filter((t) => !t.localOnly).map((t) => t.name);
  assert.ok(hosted.includes("setup_session_tracking"));
  assert.ok(hosted.includes("session_tracking_status"));
  const readOnly = toolsForScope(tools, "read").map((t) => t.name);
  assert.ok(readOnly.includes("session_tracking_status"));
});

test("setup fills in the connector address and the caller's token", async () => {
  const setup = tools.find((t) => t.name === "setup_session_tracking");
  const out = await setup.handler(
    { platform: "windows" },
    { endpoint: "https://p.supabase.co/functions/v1/mcp", token: "tok-123" },
  );
  const joined = out.commands.windows.join("\n");
  assert.match(joined, /https:\/\/p\.supabase\.co\/functions\/v1\/mcp\/scanner\/scanner\.mjs/);
  assert.match(joined, /--token "tok-123"/);
  assert.equal(out.token_filled_in, true);
});

test("write tools submit with the key from the context, not only process.env", async () => {
  // On the hosted connector the key is in the env object the edge function builds, so process.env
  // has nothing. Every write from Claude Desktop and claude.ai failed with "CONTENT_MCP_KEY is not
  // set" while the local server, which does have it in process.env, passed every check.
  const saved = process.env.CONTENT_MCP_KEY;
  delete process.env.CONTENT_MCP_KEY;
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init?.headers?.Authorization });
    return new Response(JSON.stringify({ ok: true, moment_id: 1 }), { status: 200 });
  };
  try {
    const capture = tools.find((t) => t.name === "capture_thought");
    await capture.handler({ text: "x" }, { url: "https://p.test", key: "ctx-key" });
    const answer = tools.find((t) => t.name === "answer_interview");
    await answer.handler({ moment_id: 1, answer: "y" }, { url: "https://p.test", key: "ctx-key" });
    assert.equal(seen.length, 2);
    assert.ok(seen.every((s) => s.auth === "Bearer ctx-key" && s.url.endsWith("/functions/v1/cc-submit")));
  } finally {
    globalThis.fetch = realFetch;
    if (saved !== undefined) process.env.CONTENT_MCP_KEY = saved;
  }
});

/* ── The 4 December rebuild: what has to survive a refactor ─────────────────── */

test("the score survives the wire, which it did not until 4 December", async (t) => {
  /*
   * A FIVE-HOP PIPELINE WHERE EVERY HOP IS A PROJECTION, and this hop dropped the field silently
   * with a 200 back to the laptop. `cc-agent` has always produced `score`; `http.mjs` mapped each
   * digest to `{session_id, digest, started_at}` and `worker-triage` stored `{source, source_ref,
   * digest}`. So nobody could ask whether the local filter was admitting junk or withholding gold
   * — the question two months of three-for-three could not answer.
   *
   * Driven by stubbing `fetch`, because the assertion is about what was FORWARDED, not about what
   * came back. Reading the response would pass whether or not the field made it.
   */
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, queued: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  t.after(() => { globalThis.fetch = realFetch; });

  const res = await handleSessionRoutes(
    new Request("https://h/mcp/sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${ENV.MCP_WRITE_TOKEN}` },
      body: JSON.stringify({
        machine: "test-machine",
        bar: 12.5,
        selector: "substance-1",
        below_floor: 4,
        below_bar: 2,
        digests: [{
          session_id: "sess-abc",
          digest: "SESSION: sess-abc\nWHAT JOSH SAID (his words only):\n  - something",
          started_at: "2026-12-01T09:00:00.000Z",
          score: 17.4,
        }],
      }),
    }),
    { env: ENV },
  );

  assert.equal(res.status, 200, await res.text());

  const toTriage = sent.find((r) => r.url.includes("worker-triage"));
  assert.ok(toTriage, "nothing was forwarded to worker-triage");
  const d = toTriage.body.digests[0];
  assert.equal(d.score, 17.4, "the local score was dropped on the way through");
  assert.equal(d.started_at, "2026-12-01T09:00:00.000Z", "started_at was dropped");
  assert.equal(d.session_id, "sess-abc");
});

test("a non-numeric score is dropped rather than forwarded as junk", async (t) => {
  // `worker-triage` guards with `Number.isFinite`, but a string arriving as a score would be
  // stored as one by any future reader that trusts the field. Coerced to absent at the edge.
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, queued: 1 }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = realFetch; });

  await handleSessionRoutes(
    new Request("https://h/mcp/sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${ENV.MCP_WRITE_TOKEN}` },
      body: JSON.stringify({
        digests: [{ session_id: "s", digest: "d", score: "17.4" }],
      }),
    }),
    { env: ENV },
  );

  const d = sent.find((r) => r.url.includes("worker-triage")).body.digests[0];
  assert.equal(d.score, undefined, "a string score was forwarded as if it were a number");
});

test("calibration asks for the read budget, not pickBar's default", () => {
  /*
   * Read from the source rather than imported, because `scanner.mjs` runs `main()` at the top level
   * and cannot be imported — and that is deliberate: an `import.meta.url` guard would silently do
   * nothing on every scheduled run if `process.argv[1]` ever resolved differently under
   * `wscript -> node`, on the one machine that matters.
   *
   * `pickBar`'s default stays 2 so the four pinned-number tests above keep meaning what they say.
   * The budget belongs at the call site anyway: it is a MODEL-READ budget, and the old 2 a week was
   * a candidate budget pretending to be one, which is exactly why the laptop ended up being the
   * real judge of what was interesting.
   */
  const src = fs.readFileSync(new URL("../cc-agent/scanner.mjs", import.meta.url), "utf8");
  assert.match(
    src,
    /pickBar\(\s*result\.allScores,\s*\{[^}]*perWeek:\s*READ_PER_WEEK/s,
    "calibrate() no longer passes the read budget, so it is back to 2 a week",
  );
  assert.match(
    src,
    /config\.calibration\?\.selector !== SELECTOR_VERSION/,
    "a machine will keep a bar from the old scale for up to seven days after a deploy",
  );
  assert.match(
    src,
    /maxFiles:\s*CALIBRATION_MAX_FILES/,
    "calibration is uncapped again, so a large corpus can be killed at 30 minutes forever",
  );
  assert.ok(
    !/^const (HOME|CONFIG|CALIBRATION_DAYS|EVERY_HOURS) =/m.test(src),
    "a constant is defined here AND in index.mjs, which is two answers the day one changes",
  );
});

test("the selector version is reported, so two scales cannot be confused", () => {
  // A bar of 2.1 meant something on the pre-December scale and passes everything on this one.
  // `session_tracking_status` shows `selector` beside `bar` for exactly that reason.
  const src = fs.readFileSync(new URL("../cc-agent/scanner.mjs", import.meta.url), "utf8");
  assert.match(src, /selector:\s*SELECTOR_VERSION/, "the run summary does not say which selector ran");
});
