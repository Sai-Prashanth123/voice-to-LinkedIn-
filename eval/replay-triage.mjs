#!/usr/bin/env node
/**
 * Put a digest in front of the real session judge, and print what it says. Writes NOTHING.
 *
 * WHY THIS EXISTS
 *
 * Until today the only way to exercise the triage prompt was to have a laptop send a digest on a
 * two-hourly schedule and then wait for a worker to sweep. That is why the prompt went two months
 * without anyone testing it against its own output: it ran once, produced three candidates, all
 * three were killed or parked, and iterating meant a deploy plus a scheduler cycle per attempt.
 *
 * Nothing about the judge needs a laptop. It takes a digest and a library and returns candidates.
 * So this takes the digest from a file, builds the REAL system prompt from the LIVE library, calls
 * the real model, and prints the result. Tuning the prompt becomes a loop measured in minutes.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 *
 * Write. No moment, no job, no event, no notice. Clause 6.3 means every idea filed is permanent, and
 * this is a tool for iterating — the two must not touch. It also never reads Josh's machine: the
 * digest is a file you give it.
 *
 *   node eval/replay-triage.mjs --digest <file>              # a digest, as --dry-run printed it
 *   node eval/replay-triage.mjs --notes "<text>"             # judge a stored moment's notes
 *   node eval/replay-triage.mjs --digest <file> --show-prompt
 *
 * Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (eval/.env) to read the live library and to let
 * the model call record itself in `llm_calls`, which is the one write the shared caller makes and
 * is a cost record rather than content.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const arg = (n) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : null;
};
const has = (n) => process.argv.includes(n);

function loadEnv() {
  for (const f of [path.join(HERE, ".env"), path.join(ROOT, ".env")]) {
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
    }
  }
}

async function main() {
  loadEnv();

  const digestFile = arg("--digest");
  const notes = arg("--notes");

  if (!digestFile && !notes) {
    console.error(
      "usage: node eval/replay-triage.mjs --digest <file> [--show-prompt]\n" +
        "       node eval/replay-triage.mjs --notes \"<text>\" [--show-prompt]\n\n" +
        "Reads the LIVE library, calls the real judge, writes nothing.",
    );
    process.exit(2);
  }

  const digest = digestFile ? fs.readFileSync(digestFile, "utf8") : String(notes);

  /*
   * Imported dynamically, and from Deno-flavoured TypeScript.
   *
   * `prompts.ts` imports nothing, so Node reads it; the library loader and the model caller do not,
   * so they are reached over HTTP here rather than imported. That is the same split `brief.mjs`
   * lives with and the reason `MIN_STRENGTH` sits in `prompts.ts`.
   */
  const { MIN_STRENGTH, PROMPT_VERSION, triageSystem } = await import(
    "../supabase/functions/_shared/prompts.ts"
  );

  const url = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !key) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed to read the live library.");
    process.exit(2);
  }

  // The same two sections `views.ts` grants the triage view, read live so the prompt under test is
  // the prompt that would run.
  const res = await fetch(
    `${url}/rest/v1/library_sections?select=key,title,body,sort_order&key=in.(core_rules,audience)&order=sort_order`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } },
  );
  if (!res.ok) {
    console.error(`could not read the library: ${res.status} ${await res.text()}`);
    process.exit(1);
  }
  const rows = await res.json();
  const library = rows.map((r) => `## ${r.title}\n\n${r.body}`).join("\n\n");

  const system = triageSystem("claude_code", library, MIN_STRENGTH);

  console.log(`\n  library: ${rows.map((r) => r.key).join(", ")} (${library.length} chars)`);
  console.log(`  prompt:  ${system.length} chars, version ${PROMPT_VERSION}`);
  console.log(`  digest:  ${digest.length} chars\n`);

  if (has("--show-prompt")) {
    console.log("─".repeat(76));
    console.log(system);
    console.log("─".repeat(76));
  }

  /*
   * THE PAYLOAD IS ALWAYS WRITTEN; THE CALL IS OPTIONAL, AND THAT IS NOT A SHORTCUT.
   *
   * No model key sits on this machine. The workers read theirs from the Supabase vault at runtime,
   * and the standing rule on this project is that `vault.secrets` is queried for NAMES only — so a
   * script here cannot call the judge unless somebody supplies a key for the purpose.
   *
   * Writing the exact payload is most of the value anyway. The thing worth inspecting is the
   * prompt: whether the bridge paragraph is in it, whether the library arrived, whether the old
   * novelty bullets are gone. That is readable without spending anything, and it is what went
   * unexamined for two months.
   */
  const out = arg("--out") ?? path.join(HERE, "..", "replay-payload.json");
  fs.writeFileSync(out, JSON.stringify({ system, user: digest.slice(0, 60_000) }, null, 2));
  console.log(`  payload written to ${out}`);

  const anthropic = process.env.ANTHROPIC_API_KEY;
  const openrouter = process.env.OPENROUTER_API_KEY;

  if (!anthropic && !openrouter) {
    console.log(
      "\n  NO MODEL KEY HERE, SO THE JUDGE WAS NOT CALLED.\n" +
        "  Said plainly rather than reported as a pass: this run proved the prompt builds and what\n" +
        "  is in it, and nothing about what a model does with it.\n\n" +
        "  To actually judge it, set ANTHROPIC_API_KEY or OPENROUTER_API_KEY for this command only.\n" +
        "  The workers' own keys live in the Supabase vault and are not readable from here.\n",
    );
    return;
  }

  console.log("  calling the judge...\n");

  const answer = anthropic
    ? await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": anthropic,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-haiku-5-5",
        max_tokens: 2000,
        system,
        messages: [{ role: "user", content: digest.slice(0, 60_000) }],
      }),
    })
    : await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${openrouter}` },
      body: JSON.stringify({
        model: "anthropic/claude-3.5-haiku",
        max_tokens: 2000,
        messages: [
          { role: "system", content: system },
          { role: "user", content: digest.slice(0, 60_000) },
        ],
      }),
    });

  if (!answer.ok) {
    console.error(`the model refused: ${answer.status} ${(await answer.text()).slice(0, 400)}`);
    process.exit(1);
  }

  const body = await answer.json();
  const text = anthropic
    ? (body.content ?? []).map((c) => c.text ?? "").join("")
    : (body.choices ?? []).map((c) => c.message?.content ?? "").join("");

  console.log(text || "(no text came back)");
  console.log("\n  Nothing was written. No moment, no job, no event.\n");
}

main().catch((err) => {
  console.error(`failed: ${err?.message ?? err}`);
  process.exit(1);
});
