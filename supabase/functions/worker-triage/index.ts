/**
 * The automatic inputs (4.3 call transcripts, 4.4 Claude Code, 4.5 Slack).
 *
 * ONE RULE GOVERNS THIS ENTIRE FILE, and the spec states it three times:
 *
 *   "The system must not draft a post from a transcript alone, under any circumstance." (4.3.3)
 *
 * Everything here produces `half_mined` moments — candidates. A candidate cannot be drafted: the
 * selector only ever picks up `mined` moments, and a moment only reaches `mined` by going through
 * the interview with Josh. Josh explains why himself: a transcript records what was said, never what
 * he thought about it, "and that is the entire raw material of a post worth reading. A system that
 * drafts off these sources will produce fluent, confident, generic posts. That is the single most
 * likely way this build fails."
 *
 * The second rule is volume (4.4.3): "a version of this that surfaces ten candidates a day is worse
 * than no version at all, because Josh will stop reading them." Hence the hard daily cap.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  MODELS,
  callStructured,
  modelName,
  provider,
  type ModelId,
} from "../_shared/llm.ts";
import { admin, getSetting, logEvent } from "../_shared/db.ts";
import { loadSecrets } from "../_shared/secrets.ts";
import { json } from "../_shared/jobs.ts";
import { PROMPT_VERSION, type TriageSource, triageSystem } from "../_shared/prompts.ts";
import { TriageSchema } from "../_shared/schemas.ts";
import { loadLibrary } from "../_shared/library.ts";
import { notice } from "../_shared/notices.ts";
import { applyCandidates, candidateRoom, MIN_STRENGTH } from "../_shared/triage.ts";
import type { MomentSource } from "../_shared/types.ts";

interface Pending {
  id: number;
  source: MomentSource;
  source_ref: string;
  digest: string;
}

Deno.serve(async (req) => {
  const db = admin();
  await loadSecrets(db);

  if (req.method === "POST") {
    try {
      const body = await req.json();

      /*
       * JUDGE ONE DIGEST AND WRITE NOTHING. The capability whose absence caused the problem.
       *
       * Until 4 December the only way to see what the triage prompt did with a real session was to
       * have a laptop send a digest on a two-hourly schedule and wait for a sweep — and if the
       * judge surfaced anything, the result was a permanent row in Josh's idea bank (6.3). So
       * iterating on the prompt cost either a deploy and a scheduler cycle, or a row that can only
       * ever be killed and labelled. Nobody did it. The prompt ran for two months, produced three
       * candidates, all three were discarded, and the question "is it the local filter or the
       * prompt" had no cheap way of being asked.
       *
       * This is that way. It takes a digest in the request, builds the REAL system prompt from the
       * LIVE library, calls the REAL model, and returns what came back. It touches no `jobs` row,
       * writes no `moments`, sends no notice. The only trace is a `triage_judged` event marked
       * `dry_run: true`, which is a log rather than content.
       *
       * It lives on the server rather than in `eval/` because this is where the model keys are: the
       * workers read them from the vault at runtime, and nothing on a laptop should hold one.
       */
      if (body?.dry_run === true && typeof body?.digest === "string") {
        return await judgeOnly(db, body);
      }

      // Ingest endpoint: cc-agent on Josh's machine POSTs digests here (4.4.1).
      if (body?.digests) return await ingestDigests(db, body);
    } catch { /* fall through to the sweep */ }
  }

  return await sweep(db);
});

/**
 * Judge a digest with the real prompt and the live library, and write nothing but a log line.
 *
 * Deliberately NOT a flag threaded through `sweep`. Doing it that way means every write in
 * `applyCandidates` grows an `if (!dryRun)`, and the one that gets forgotten writes a permanent row
 * during what somebody believed was a dry run. This path cannot write a moment because it never
 * calls the function that writes moments.
 */
/**
 * Which model a dry run may ask for, by capability tier rather than by vendor.
 *
 * WHY AN OVERRIDE EXISTS AT ALL. The judge's model was chosen on a volume premise, and a premise
 * changes quietly. Without a way to put the same digest in front of two models, "is the cheap one
 * good enough at this" is an argument rather than a measurement — and the thing it is now being
 * asked to do is a reader judgement, not the four-way category match it was picked for.
 *
 * Only the dry run takes it. The real path must not be steerable per request: a caller that could
 * pick the model could pick the cheapest one and quietly lower the bar on what reaches Josh.
 */
const DRY_RUN_TIERS = {
  cheap: MODELS.HAIKU,
  mid: MODELS.SONNET,
  strong: MODELS.OPUS,
} as const;

/**
 * Which model judges a source. ONE definition, read by the real path and by the dry run's default.
 *
 * It was an inline ternary in `triageOne`. The dry run then wrote its own copy of the same ternary,
 * which is two answers to "which judge is production" the moment either changes — and the dry run
 * exists specifically to compare against production. A default that had silently drifted would make
 * every comparison it reported wrong in a way the output could not show.
 */
function modelFor(source: TriageSource): ModelId {
  /*
   * `claude_code` stays on the cheap tier — and the reason has been replaced, because the old one
   * was void.
   *
   * THE REASON THAT DIED. The comment here read: "Claude Code volume is the cost driver (~700
   * sessions/month even after local filtering), so it gets the cheap model. Transcripts and Slack
   * are lower volume and carry more nuance." Both halves moved on 4 December. `READ_PER_WEEK = 10`
   * in cc-agent puts this path at about 43 calls a month, not 700 — an order of magnitude less, and
   * now LOWER than the transcript path it was being contrasted with. And the question changed from
   * "did one of four things happen" to "read this against a buyer profile and find the one finding
   * underneath the mechanics, or correctly say there is none", which is the kind of judgement a
   * cheap model should be worst at.
   *
   * So the expectation going in was that this had to be upgraded.
   *
   * THE MEASUREMENT THAT REPLACED IT, AND THE RETRACTION OF THAT MEASUREMENT.
   *
   * This comment claimed, from 4 December to 9 December 2026: "measured 4 December rather than
   * argued. Six dry runs, three per tier ... Identical decisions, every run ... There is no
   * measured difference to buy."
   *
   * THAT MEASUREMENT WAS VOID, and the way it was void is worth more than the claim was.
   * `LLM_PROVIDER` is `gemini`, and `GEMINI_MODELS` maps STRONG, MID and CHEAP all to
   * `gemini-3.1-flash-lite` — llm.ts says so in capitals, because on that free tier every other
   * model allows twenty requests A DAY. So all fifty-seven of those dry runs went to ONE model.
   * The comparison compared flash-lite with flash-lite and found no difference, which is the only
   * result it could ever have returned.
   *
   * WHY IT READ AS A REAL RESULT. The dry-run route is careful about tiers: `DRY_RUN_TIERS` names
   * three, an unknown one is refused rather than defaulted, and the tier is echoed in the response
   * and the event — all so that "a typo cannot report a comparison that never happened". Every one
   * of those guards passed. They check that the CALLER asked for the right tier; nothing checked
   * what the tier RESOLVED TO, and the resolution is where the three became one. `llm_calls.model`
   * had the answer — `gemini-3.1-flash-lite`, fifty-seven times — and no part of the comparison
   * read it.
   *
   * SO THE QUESTION IS OPEN. Nothing is known about whether a stronger judge would decide these
   * differently, and nothing CAN be known while one provider answers for every tier. The honest
   * state is: this line is a cost choice inherited from a premise that died, now held because
   * changing it would also be unmeasured, and the scanner's whole validation — fifteen real
   * sessions rejected, a synthetic positive accepted — was flash-lite's work and not Haiku's.
   *
   * RE-ASK IT RATHER THAN REASONING ABOUT IT, AND CHECK THE MODEL IT ANSWERED ON. POST
   * `{ dry_run: true, model: "mid" }` with a digest puts the same material in front of another
   * tier and writes nothing. The response now reports the RESOLVED model as well as the tier, so a
   * comparison can see for itself whether two tiers were two models. On a provider whose tiers
   * collapse, the answer is no and the run is worth nothing.
   */
  return source === "claude_code" ? MODELS.HAIKU : MODELS.SONNET;
}

async function judgeOnly(
  db: SupabaseClient,
  body: {
    digest: string;
    source?: MomentSource;
    session_id?: string;
    local_score?: number;
    model?: string;
  },
): Promise<Response> {
  const source = body.source ?? "claude_code";
  if (!isTriageSource(source)) {
    return json({ ok: false, error: `${source} has no triage prompt` }, 400);
  }

  /*
   * REFUSED rather than defaulted. A typo falling back to the production model would report a
   * comparison that never happened, which is worse than no comparison — the whole point of this
   * route is to tell two judges apart.
   */
  const asked = body.model;
  if (asked !== undefined && !(asked in DRY_RUN_TIERS)) {
    return json({
      ok: false,
      error: `model must be one of ${Object.keys(DRY_RUN_TIERS).join(", ")}, not "${asked}". ` +
        `Refused rather than defaulted, so a typo cannot report a comparison that did not happen.`,
    }, 400);
  }

  const tier = asked as keyof typeof DRY_RUN_TIERS | undefined;
  const model = tier ? DRY_RUN_TIERS[tier] : modelFor(source);

  const library = await loadLibrary(db, "triage");
  const forThisSource = source === "claude_code" ? library.prompt : "";
  const system = triageSystem(source, forThisSource, MIN_STRENGTH);

  const result = await callStructured(TriageSchema, {
    model,
    system,
    messages: [{ role: "user", content: body.digest.slice(0, 60_000) }],
    effort: "medium",
    maxTokens: 2000,
    purpose: `triage_dry_run:${source}`,
    promptVersion: PROMPT_VERSION,
  }, { db });

  const offered = result.candidates ?? [];
  const wouldSurface = offered.filter((c) => Number(c.strength) >= MIN_STRENGTH);

  await logEvent(db, "triage_judged", "info", {
    dry_run: true,
    source,
    // Which judge produced this. Without it a comparison cannot say which model said what, and the
    // event log would hold two verdicts on the same digest with nothing to tell them apart.
    model,
    model_tier: tier ?? "default",
    /*
     * WHAT THE TIER ACTUALLY RESOLVED TO.
     *
     * `model` above is a capability ROLE — "CHEAP", "MID" — and a role is not a judge. Between
     * 4 and 9 December a tier comparison was recorded here and believed, and it was worthless
     * because the configured provider maps all three roles to one model. The guards all checked
     * that the right tier was ASKED FOR; nothing recorded what answered. These two fields are that
     * record, so the next comparison can see on its own evidence whether it compared anything.
     */
    model_resolved: modelName(model),
    provider: provider(),
    source_ref: body.session_id ?? null,
    local_score: body.local_score ?? null,
    offered: offered.length,
    surfaced: 0,
    would_surface: wouldSurface.length,
    strengths: offered.map((c) => Number(c.strength)).filter((n) => Number.isFinite(n)),
    library_version: source === "claude_code" ? library.version : null,
    prompt_version: PROMPT_VERSION,
    means:
      "A dry run. The judge read this digest with the live library and nothing was written — no " +
      "moment, no job, no notice. `surfaced` is 0 because this path cannot surface anything; read " +
      "`would_surface` for what a real run would have filed.",
  }).catch(() => {});

  return json({
    ok: true,
    dry_run: true,
    wrote_nothing: true,
    source,
    model,
    model_tier: tier ?? "default",
    // Read these two before trusting any comparison made with this route: two tiers that resolve
    // to one model are one judge asked twice.
    model_resolved: modelName(model),
    provider: provider(),
    tiers_are_distinct: modelName("STRONG") !== modelName("CHEAP"),
    library_version: library.version,
    prompt_version: PROMPT_VERSION,
    prompt_chars: system.length,
    min_strength: MIN_STRENGTH,
    offered: offered.length,
    would_surface: wouldSurface.length,
    candidates: offered.map((c) => ({
      summary: c.summary,
      why_interesting: c.why_interesting,
      strength: c.strength,
      opening_question: c.opening_question,
      names: c.names ?? [],
      would_be_filed: Number(c.strength) >= MIN_STRENGTH,
    })),
    means: offered.length === 0
      ? "The judge read it and found nothing. On a working session that is the expected answer."
      : `${wouldSurface.length} of ${offered.length} would have cleared the strength bar.`,
  });
}

/**
 * Accepts pre-filtered digests from Josh's machine. The local agent has already discarded the
 * routine sessions and stripped the code — measured on a comparable machine, raw logs run to
 * ~1.1 MB per session and 625 MB in total, so shipping them would be both unaffordable and a
 * confidentiality problem (15.4).
 */
async function ingestDigests(db: SupabaseClient, body: {
  digests: {
    session_id: string;
    digest: string;
    started_at?: string;
    /*
     * The local substance score. Carried, stored, and NEVER put in a prompt.
     *
     * THIS IS THE NARROW POINT FOR BOTH INGEST PATHS, which is why it is widened here rather than
     * only in `http.mjs`. The scheduled scanner POSTs to `/mcp/sessions` and is re-projected on the
     * way through; `scan_sessions` calls `cc-agent`'s own `send()`, which POSTs straight to this
     * function. Fixing the projection in `http.mjs` alone would have fixed one of the two and
     * looked complete.
     *
     * Why it is worth carrying at all: without it there is no way to ask whether the laptop is
     * admitting junk or withholding gold. The old selector ran for two months at three-for-three
     * and nobody could say whether the fault was the local filter or the prompt, because the two
     * stages shared no recorded number. `triage_judged` now holds `local_score` beside `surfaced`.
     *
     * Why it must not reach the model: a judge handed a number labelled "score" will use it to pick
     * `strength`. Stage one measures how much of Josh is in the file; stage two measures whether his
     * reader would care. Letting the first anchor the second collapses the design back into one
     * judgement.
     */
    score?: number;
  }[];
  source?: MomentSource;
}): Promise<Response> {
  const source = body.source ?? "claude_code";
  let queued = 0;

  for (const d of body.digests) {
    const { data: existing } = await db
      .from("moments")
      .select("id")
      .eq("source", source)
      .eq("source_ref", d.session_id)
      .maybeSingle();
    if (existing) continue; // already seen this session

    // A session the scanner sees again (it keeps changing while it is open) hits the dedupe key.
    // That is the intended refusal, and counting it as queued told the machine it had sent a new
    // idea every two hours.
    const { error } = await db.from("jobs").insert({
      type: "triage_digest",
      payload: {
        source,
        source_ref: d.session_id,
        digest: d.digest,
        // Both were accepted and dropped before today: `started_at` arrived on every digest and
        // was read by nothing, so a judge could not know a session was three days old.
        started_at: typeof d.started_at === "string" ? d.started_at : null,
        local_score: Number.isFinite(d.score) ? d.score : null,
      },
      dedupe_key: `triage:${source}:${d.session_id}`,
    });
    if (error) continue;
    queued++;
  }

  await logEvent(db, "digests_received", "info", {
    source,
    received: body.digests.length,
    queued,
  });
  return json({ ok: true, received: body.digests.length, queued });
}

async function sweep(db: SupabaseClient): Promise<Response> {
  const dailyCap = await getSetting(db, "cc_candidates_per_day", 3);
  const slackEnabled = await getSetting(db, "slack_enabled", false);

  // 4.4.3 — the cap is on candidates SURFACED, counted against what Josh has actually been shown
  // today. It is enforced here in code, because a prompt asked to be selective will drift.
  const room = await candidateRoom(db, dailyCap);
  if (room <= 0) {
    /*
     * REPORTED, because `ok: true, surfaced: 0` is also what "found nothing" looks like.
     *
     * Three different silences used to arrive identically: nothing was waiting, the judge said no,
     * and the cap was full. Only the last is something anyone can act on, and it was the one with
     * no trace at all. `session_tracking_status` now reads this.
     */
    await logEvent(db, "triage_capped", "warn", {
      cap: dailyCap,
      means:
        `The daily candidate cap of ${dailyCap} is already used, so digests waiting in the queue ` +
        `were not judged. They are still pending and the next run takes them. This is not "nothing ` +
        `was interesting".`,
    }).catch(() => {});
    return json({ ok: true, surfaced: 0, reason: "daily candidate cap reached", capped: true });
  }

  // Claimed with SKIP LOCKED rather than plain-selected. Two overlapping sweeps reading the same
  // pending rows would triage the same call twice and surface duplicate candidates — which is
  // exactly the burying-Josh failure 4.4.3 warns about, arriving by a different route.
  const { data: jobs, error: claimError } = await db.rpc("claim_jobs", {
    p_worker: "triage",
    p_types: ["triage_digest"],
    p_limit: 10,
  });

  if (claimError) {
    return json({ ok: false, error: claimError.message }, 500);
  }
  if (!jobs || jobs.length === 0) {
    return json({ ok: true, surfaced: 0, reason: "nothing waiting" });
  }

  /*
   * The library, read ONCE for the whole sweep rather than once per job.
   *
   * Ten jobs would otherwise be ten reads of the same two sections. It is read per invocation and
   * never cached across them, so an edit Josh makes to `audience` steers the very next sweep — which
   * is the entire reason this goes through `views.ts` instead of being pasted into the prompt.
   */
  const library = await loadLibrary(db, "triage");

  let surfaced = 0;
  const results: { ref: string; candidates: number }[] = [];
  const deferred: number[] = [];

  for (const job of jobs) {
    // The daily cap stops work but must not consume it. Anything claimed and not processed goes
    // back to pending below — otherwise it sits at `running` forever and that call is never read.
    if (surfaced >= room) {
      deferred.push(job.id);
      continue;
    }

    const p = job.payload as {
      source: MomentSource;
      source_ref: string;
      digest: string;
      started_at?: string | null;
      local_score?: number | null;
    };

    /*
     * Narrowed rather than cast, because `MomentSource` is wider than what can be triaged.
     *
     * `raw_capture` and `prompted_session` are things Josh brought in himself; there is no triage
     * prompt for them and there should not be. A job carrying one is a bug somewhere upstream, and
     * the honest response is to close it and say so — not to hand a model an undefined system
     * prompt, which is what an unchecked index into a record would have done.
     */
    const source = p.source;
    if (!isTriageSource(source)) {
      await logEvent(db, "triage_source_unknown", "warn", {
        source: String(source),
        source_ref: p.source_ref,
        means:
          "A triage job named a source with no triage prompt. It is closed rather than retried, " +
          "because retrying cannot make the source valid. Something queued it wrongly.",
      }).catch(() => {});
      await db.from("jobs").update({ status: "done" }).eq("id", job.id);
      continue;
    }
    if (p.source === "slack" && !slackEnabled) {
      /*
       * 4.5.2 — off by default until Josh says otherwise, and now off permanently: `worker-slack`
       * was deleted on 9 October, so nothing creates these any more.
       *
       * The branch stays rather than being tidied away. Its job now is to close out a job queued
       * before that deletion: without it, a stranded one would be handed a triage prompt for a
       * source with nothing behind it, fail, and retry its way to `dead`. Closing it is both
       * cheaper and more honest than making the queue carry an error about a surface that is gone.
       */
      await db.from("jobs").update({ status: "done" }).eq("id", job.id);
      continue;
    }

    try {
      // `source` rather than `p.source`: the guard above narrowed the value, not the object.
      const found = await triageOne(db, { ...p, source }, room - surfaced, library);
      surfaced += found;
      results.push({ ref: p.source_ref, candidates: found });
      await db.from("jobs").update({ status: "done" }).eq("id", job.id);
    } catch (err) {
      await db.rpc("fail_job", {
        p_id: job.id,
        p_error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deferred.length > 0) {
    // Released without counting an attempt against them: they were never tried, only deferred.
    await db.from("jobs").update({
      status: "pending",
      locked_at: null,
      locked_by: null,
      updated_at: new Date().toISOString(),
    }).in("id", deferred);
  }

  /*
   * ONE notice per sweep, not one per candidate.
   *
   * Clause 4.3.4 says the opening QUESTION is stored rather than asked, and it still is — nothing
   * here pushes a question at him. But "raised when Josh next opens a session" needs something for
   * a session to raise, and until today there was nothing: `next_work` reported a bare count,
   * candidates carried no name, and the only way to find one was to know to ask. He said he would
   * "pick one and write the post", which he cannot do if he cannot see them.
   *
   * Per sweep rather than per candidate because this file's neighbours record what happens when a
   * channel produces a row per event: 1,581 stale notices at ten a day, "which is precisely how a
   * person learns to ignore the channel that is meant to tell them something broke".
   */
  if (surfaced > 0) {
    await notice(
      db,
      "ideas_from_sessions",
      `${surfaced} new idea${surfaced === 1 ? "" : "s"} came out of your Claude Code sessions and ` +
        `${surfaced === 1 ? "is" : "are"} waiting on your answers. Nothing has been written from ` +
        `${surfaced === 1 ? "it" : "them"} — pick one and the interview starts there.`,
      { actedOn: ["list_moments", "next_interview_question"] },
    ).catch(() => {});
  }

  return json({ ok: true, surfaced, deferred: deferred.length, results });
}

/** The three sources that have a triage prompt. Narrows `MomentSource`, which is wider. */
function isTriageSource(s: MomentSource): s is TriageSource {
  return s === "claude_code" || s === "call_transcript" || s === "slack";
}

async function triageOne(
  db: SupabaseClient,
  p: {
    source: TriageSource;
    source_ref: string;
    digest: string;
    started_at?: string | null;
    local_score?: number | null;
  },
  room: number,
  library: { prompt: string; version: number },
): Promise<number> {
  const model = modelFor(p.source);

  /*
   * ONLY `claude_code` IS GIVEN THE LIBRARY, and the asymmetry lives here where a test can see it.
   *
   * The reader judgement is the change being made, and call transcripts are the one triage path
   * that has ever produced anything usable. Rebuilding the broken path is not the moment to alter
   * the working one. `triageSystem` renders whatever library it is handed, so passing "" is a
   * decision rather than an argument quietly ignored inside the function — which is the
   * granted-passed-rendered-nowhere fault `gate-inputs-agree.test.ts` exists to catch.
   *
   * Worth revisiting: the reader is the same reader whatever the material, so transcripts would
   * probably benefit. That is Josh's call, not a tidy-up.
   */
  const forThisSource = p.source === "claude_code" ? library.prompt : "";

  const result = await callStructured(TriageSchema, {
    model,
    system: triageSystem(p.source, forThisSource, MIN_STRENGTH),
    messages: [{ role: "user", content: p.digest.slice(0, 60_000) }],
    effort: "medium",
    maxTokens: 2000,
    purpose: `triage:${p.source}`,
    promptVersion: PROMPT_VERSION,
  }, { db });

  const offered = result.candidates ?? [];

  // The filter, the cap and the writes live in _shared/triage.ts, so the Claude Code path
  // through cc-submit applies identical rules rather than a second copy of them.
  const surfaced = await applyCandidates(db, p, offered, room);

  /*
   * LOGGED EVEN WHEN NOTHING SURFACED, which is the case that could not be seen before.
   *
   * A column on `moments` cannot record this: the row only exists when a candidate surfaces, so
   * "the laptop passed it and the reader judge said no" left no trace anywhere. That is exactly the
   * question two months of three-for-three could not answer — was the local filter admitting junk,
   * or was the prompt rejecting good material? `local_score` beside `offered` and `surfaced`
   * answers it, and `library_version` says which version of his own words did the rejecting.
   */
  await logEvent(db, "triage_judged", "info", {
    source: p.source,
    source_ref: p.source_ref,
    /*
     * WHICH JUDGE. The live path recorded no model at all until 9 December, so
     * `session_tracking_status`'s "what the judge did" panel could show a verdict and not say what
     * produced it — and a dry run's verdict beside it could not be compared to anything.
     *
     * `model_resolved` is the one that matters. The tier is what we asked for; this is what
     * answered. A tier comparison was recorded as a measurement on 4 December and retracted on the
     * 9th precisely because nothing on either path wrote this field down. See `modelFor`.
     */
    model,
    model_resolved: modelName(model),
    provider: provider(),
    local_score: p.local_score ?? null,
    session_started_at: p.started_at ?? null,
    offered: offered.length,
    surfaced,
    strengths: offered.map((c) => Number(c.strength)).filter((n) => Number.isFinite(n)),
    library_version: p.source === "claude_code" ? library.version : null,
    prompt_version: PROMPT_VERSION,
    means: surfaced === 0
      ? "The judge read this and surfaced nothing. With a local_score well above the bar this is " +
        "the prompt's verdict, not a quiet machine."
      : `${surfaced} of ${offered.length} offered candidate(s) cleared the strength bar and the cap.`,
  }).catch(() => {});

  return surfaced;
}
