/**
 * `get_triage_brief` serves the same standard the worker judges by, and says so in one place.
 *
 * Two things were wrong with it and both were invisible from inside:
 *
 *   1. It loaded NO library section. Every other brief in this system reaches its view through
 *      `views.ts`; this one returned a prompt that never mentioned who Josh writes for, which is
 *      why the session scanner spent two months asking whether a working session was unusual.
 *   2. `the_bar` was five hand-written bullets restating the standard, served identically for all
 *      three sources and derived from nothing. They would have gone on stating the old bar after
 *      the prompt changed, and nothing would have disagreed with them.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { tools } from "./tools/index.mjs";
import {
  MIN_STRENGTH,
  TRIAGE_BAR,
} from "../supabase/functions/_shared/prompts.ts";
import { TRIAGE_SECTIONS } from "../supabase/functions/_shared/views.ts";

/** Bodies that are findable, so "did this section reach the response" is answerable. */
const marker = (key) => `MARKER_${key.toUpperCase()}_BODY`;

/** Every section, not only the granted ones, so a leak is visible rather than assumed absent. */
const ALL = [
  "core_rules",
  "audience",
  "pillars",
  "voice_guide",
  "hooks",
  "banned_phrases",
  "gate_rules",
  "formatting",
  "reference_posts",
  "voice_transcript",
];

const state = () => ({
  library_sections: ALL.map((key, i) => ({
    key,
    title: `Section ${key}`,
    body: marker(key),
    sort_order: i,
  })),
  library_versions: [{ version: 70 }],
  moments: [],
  settings: [{ key: "cc_candidates_per_day", value: 3 }],
});

/**
 * Enough of `mcp-server/db.mjs` to run this brief.
 *
 * NOT `_shared/fake-db.ts`, which models the Supabase client's `.from(...).select()` chain — the
 * edge functions' shape. The MCP server speaks PostgREST directly: `db.select(table, query)`. Two
 * different interfaces for two different callers, and the brief under test is on this side.
 *
 * An operator the fake does not know THROWS rather than matching everything, for the reason
 * `brief-size.test.mjs` gives: a fake that over-matches turns a filter bug into a green test.
 */
function fakeDb(st) {
  const matches = (row, query) => {
    for (const [column, raw] of Object.entries(query)) {
      if (["select", "order", "limit", "offset"].includes(column)) continue;
      const value = String(raw);
      if (value.startsWith("eq.")) {
        if (String(row[column] ?? "") !== value.slice(3)) return false;
      } else if (value.startsWith("in.")) {
        const set = value.slice(3).replace(/^\(|\)$/g, "").split(",");
        if (!set.includes(String(row[column] ?? ""))) return false;
      } else if (value.startsWith("gte.")) {
        if (!(String(row[column] ?? "") >= value.slice(4))) return false;
      } else {
        throw new Error(`fakeDb does not implement "${column}=${value}"`);
      }
    }
    return true;
  };

  return {
    state: st,
    async select(table, query = {}) {
      const rows = (st[table] ?? []).filter((r) => matches(r, query));
      const limit = query.limit === undefined ? undefined : Number(query.limit);
      return limit === undefined ? rows : rows.slice(0, limit);
    },
    async insert(table, rows) {
      st[table] = [...(st[table] ?? []), ...rows];
      return rows;
    },
    async rpc(name) {
      return st.rpc?.[name] ?? [];
    },
  };
}

const call = (args, db = fakeDb(state())) => {
  const tool = tools.find((t) => t.name === "get_triage_brief");
  assert.ok(tool, "get_triage_brief is registered");
  return tool.handler(args, { db });
};

test("the bar in the response IS the bar in the prompt, not a restatement of it", async () => {
  const brief = await call({ source: "claude_code" });
  assert.deepEqual(
    brief.the_bar,
    [...TRIAGE_BAR(MIN_STRENGTH, "claude_code")],
    "the_bar is no longer the same array the prompt renders",
  );
  for (const line of brief.the_bar) {
    assert.ok(brief.system.includes(line), `a bar line is not in the system prompt: ${line}`);
  }
});

test("the pointer index names exactly the triage view, both ways", async () => {
  /*
   * The `brief-size` pattern: an index that names a section the view does not grant promises the
   * reader a standard it is not entitled to, and an index missing one the view does grant hides
   * the standard behind nothing.
   */
  const brief = await call({ source: "claude_code" });
  const named = brief.library_pointers.sections.map((s) => s.key).sort();
  assert.deepEqual(named, [...TRIAGE_SECTIONS].sort());
});

test("by default the bodies are NOT inlined, and the reader is told where they are", async () => {
  /*
   * Deliberate asymmetry with `worker-triage`, which does inline them: that talks to a model over
   * an API, this goes to a client that truncates at about 2 KB. Inlining ~3,700 characters of
   * library would push `the_bar` and `room_left_today` below the cut with nothing saying so.
   */
  const brief = await call({ source: "claude_code" });
  assert.equal(brief.library_pointers.inlined, false);
  assert.ok(!brief.system.includes(marker("audience")), "the body was inlined by default");
  assert.ok(brief.system.includes("library://audience"), "the prompt does not say where to read it");
  assert.ok(brief.read_this_first.includes("audience"), "the cut-proof first key omits the address");
});

test("bodies: all inlines exactly the granted sections and nothing else", async () => {
  const brief = await call({ source: "claude_code", bodies: "all" });
  assert.equal(brief.library_pointers.inlined, true);
  for (const key of TRIAGE_SECTIONS) {
    assert.ok(brief.system.includes(marker(key)), `${key} was not inlined`);
  }
  for (const key of ALL.filter((k) => !TRIAGE_SECTIONS.includes(k))) {
    assert.ok(!brief.system.includes(marker(key)), `${key} leaked into the prompt`);
  }
});

test("a call-transcript brief gets no library, which is the decision not an omission", async () => {
  /*
   * Matching `worker-triage`. The reader is the same reader whatever the material, so transcripts
   * would probably benefit — but they are the one triage path that has ever produced anything
   * usable, and rebuilding the broken path is not the moment to alter the working one.
   */
  const brief = await call({ source: "call_transcript" });
  assert.equal(brief.library_pointers, null);
  for (const key of ALL) {
    assert.ok(!brief.system.includes(marker(key)), `${key} reached the transcript judge`);
  }
});

test("the response is sealed, so a truncated copy is detectable", async () => {
  const brief = await call({ source: "claude_code" });
  assert.equal(brief.brief_is_complete, true);
  assert.equal(
    brief.response_chars,
    JSON.stringify(brief, null, 2).length,
    "response_chars disagrees with the response, which is worse than no figure",
  );
});

test("the library version is reported, because that is what changes when Josh edits it", async () => {
  // `PROMPT_VERSION` is one coarse global for every prompt in the system. The thing that actually
  // moves when he adds a rule to `audience` is this.
  const brief = await call({ source: "claude_code" });
  assert.equal(brief.library_version, 70);
});

test("the room left under the cap is read from the setting, not stated from memory", async () => {
  const db = fakeDb({ ...state(), settings: [{ key: "cc_candidates_per_day", value: 7 }] });
  const brief = await call({ source: "claude_code" }, db);
  assert.equal(brief.daily_cap, 7);
  assert.equal(brief.room_left_today, 7);
});

test("the novelty question is not served to a session either", async () => {
  // The brief and the worker read the same `triageSystem`, so this cannot drift from
  // `triage-inputs-agree.test.ts` — but it is the response a human-driven session actually sees.
  const brief = await call({ source: "claude_code" });
  assert.ok(!/odd or surprising/i.test(brief.system), "the old first bullet is being served");
  assert.ok(
    brief.system.includes("RULES ABOUT A POST, NOT AS TESTS THIS SESSION MUST PASS"),
    "the bridge paragraph is missing from the brief, so a session will reject everything",
  );
});
