/**
 * Where Claude Code posts finished thinking.
 *
 * WHY AN ENDPOINT RATHER THAN A WIDER GRANT
 *
 * Moving a job off the free tier means moving the MODEL CALL, not the write authority. The obvious
 * shortcut was to grant `content_mcp` insert on `material`, `moment_names`, `moments` and
 * `raw_inputs` and let the MCP tools write directly. That would have dissolved the one property
 * that makes handing these tools to a model safe: the role can write four tables, none of them the
 * idea bank, and it holds no UPDATE anywhere. A confused model gets a permission error rather than
 * a corrupted bank.
 *
 * So the model produces a result and posts it here. This function validates it and writes with its
 * own admin client. Same pattern `scan_sessions` already uses with worker-triage, and the same
 * reason: the boundary is worth more than the convenience.
 *
 * WHAT VALIDATION ACTUALLY BUYS
 *
 * Not politeness. Every claim in a draft is verified against the idea bank entry, span by span,
 * with zero tolerance — and until now the entry itself was written by a model that was asked nicely
 * not to invent things and never checked. The most rigorous part of this system rested on the least
 * checked part of it.
 *
 * verifyExtraction closes that, on the three rules EXTRACT_SYSTEM states as absolutes and which are
 * genuinely checkable: the quote is verbatim, no number was added, nobody was named who was not
 * named. The prose fields legitimately summarise and are NOT checked — see extraction.ts, which
 * says so out loud rather than letting a pass imply more than it proved.
 *
 * verify_jwt stays ON. This writes to the idea bank, so a caller must at minimum hold a project
 * key; there is no reason for this door to be more open than worker-triage's.
 */

import { admin, getSetting, logEvent } from "../_shared/db.ts";
import { loadSecrets } from "../_shared/secrets.ts";
import { json } from "../_shared/jobs.ts";
import {
  applyExtraction,
  chooseNextQuestion,
  seedText,
} from "../_shared/handlers/interview.ts";
import { appendTurn, loadSession, renderTranscript } from "../_shared/session.ts";
import { autoName, setIdeaName } from "../_shared/idea-names.ts";
import { type ResemblesResult, resembles } from "../_shared/resembles.ts";
/*
 * WHICH cc-submit IS ANSWERING. Reached across to mcp-server/ the same way the connector does,
 * because a second reader of the stamp is the defect this repository keeps finding.
 *
 * It must be a STATIC import or it does not travel: an edge bundle carries the import graph and
 * nothing else, which is how `build.json` reported "unknown" on the first deploy after it shipped.
 */
import { buildStamp } from "../../../mcp-server/build-stamp.mjs";
import {
  joshSaid,
  missingNames,
  missingNumbers,
  verifyExtraction,
  WRITTEN_UP,
} from "../_shared/extraction.ts";
import { appendMaterial } from "../_shared/handlers/material.ts";
import { closeSweep, startSweep } from "../_shared/handlers/sweep.ts";
import { applyDraft } from "../_shared/handlers/draft.ts";
import { checkRetelling, dedupText, loadThresholds } from "../_shared/dedup.ts";
import * as decisions from "./decisions.ts";
import * as maintenance from "./maintenance.ts";
import * as creators from "./creators.ts";
import type { Body } from "./decisions.ts";
import { finishGate } from "../_shared/handlers/gate.ts";
import { GATE_CHECKS } from "../_shared/prompts.ts";
import type { Claim } from "../_shared/claims.ts";
import type { Extraction } from "../_shared/schemas.ts";
import { applyCandidates, type Candidate, candidateRoom } from "../_shared/triage.ts";
import type { MomentSource } from "../_shared/types.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { oneStepMode } from "../_shared/mode.ts";

/** The three sources 4.3 and 4.4 define. A caller may not invent a fourth. */
const ALLOWED_SOURCES = new Set(["claude_code", "call_transcript", "slack"]);

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const db = admin();
  await loadSecrets(db);

  // One envelope, two kinds. Typed loosely here and narrowed per route, because the alternative
  // is a discriminated union whose only job is to satisfy a check the routes already do.
  let body: {
    kind?: string;
    text?: string;
    name?: string;
    derive?: boolean;
    answer?: string;
    moment_id?: number;
    extracted?: Extraction;
    redo?: boolean;
    source?: string;
    source_ref?: string;
    candidates?: Candidate[];
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: "body is not JSON" }, 400);
  }

  /*
   * ONE TABLE, SO THE ERROR CANNOT GO STALE.
   *
   * This was a chain of `if`s with the list of valid kinds written out again in the error message
   * underneath. The two drifted apart on the first addition, and the message is what a caller gets
   * when it has guessed wrong — so the list is derived from the routes themselves now.
   *
   * `extraction` is deliberately not in here: its route is the body of this function, below.
   */
  const ROUTES: Record<string, (db: SupabaseClient, body: Body) => Promise<Response>> = {
    /*
     * WHICH BUILD IS ANSWERING. The only route here that writes nothing, and it exists because
     * until 2 November nothing could say which cc-submit was live.
     *
     * `scripts/deploy.mjs` closed that question for the connector on 27 October, after two
     * features were pushed, deployed, live and completely inert with nothing anybody could read to
     * say so. It closed it for `mcp` only: the stamp is served by `system_status`, which this
     * function does not serve, and `cc-submit` imported none of it. So the function holding EVERY
     * write in the system was the one whose version was unknowable — and a deploy of it could not
     * be told from a deploy that silently did nothing.
     *
     * It is a POST like everything else because this function is POST-only, and it needs the key
     * like everything else. A commit hash is not a secret, but an open route on the write door is
     * a worse idea than a consistent one.
     */
    build: () => Promise.resolve(json({ ok: true, function: "cc-submit", build: buildStamp() })),

    // Capture and the interview — the way in.
    capture: (d, b) => capture(d, b),
    candidates: (d, b) => submitCandidates(d, b),
    interview_next: (d, b) => interviewNext(d, b),
    interview_answer: (d, b) => interviewAnswer(d, b),
    name: (d, b) => nameIdea(d, b),
    skip_question: decisions.skipQuestion,
    end_interview: decisions.endInterview,

    /*
     * The weekly sweep — set 2 of his prompt set, which nothing has asked since `worker-sweep` went
     * with Telegram on 9 October. Five questions, five ideas, no interview; see handlers/sweep.ts
     * for why those are three separate decisions.
     */
    sweep_start: async (d) => {
      const r = await startSweep(d);
      return json(r.body, r.status);
    },
    sweep_close: async (d, b) => {
      const r = await closeSweep(d, b as unknown as Record<string, unknown>);
      return json(r.body, r.status);
    },

    // Writing and judging.
    brief_read: (d, b) => recordBriefRead(d, b),
    draft: (d, b) => fileDraft(d, b as unknown as DraftBody),
    gate_done: (d, b) => closeGate(d, b),
    pushback: decisions.pushBackRoute,

    // The calendar. `mark_ready` is the only authorisation to publish in this system (11.2).
    mark_ready: decisions.approvePost,
    hold: decisions.holdPostRoute,
    // He posted it himself. Records what went out; it is not a route to publishing (R3).
    published_by_hand: decisions.publishedByHandRoute,
    // Which opening he picked, and which he turned down. The only hook signal that is his.
    hook_chosen: decisions.hookChoiceRoute,
    edit_post: decisions.editPost,

    // The idea bank.
    clear_names: decisions.clearNames,
    park: decisions.parkIdea,
    kill: decisions.killIdea,
    reopen: decisions.reopenIdea,
    pillar: decisions.setPillar,

    // The library (12.10, 8.8, 8.1).
    proposal: decisions.decideProposal,
    library_rule: decisions.addLibraryRule,
    writing_mode: decisions.setWritingMode,
    voice_transcript: decisions.appendVoiceTranscript,

    // What came back.
    verdict: decisions.recordPostVerdict,
    conversation: decisions.recordConversationRoute,

    notices_read: decisions.noticesRead,

    /*
     * An SVG a session wrote, stored and rasterised server-side. create_visual used to insert
     * straight into `visuals` with no rendered_path, which worker-publish requires — so every
     * in-system visual was unpublishable from the moment it was made. The MCP role cannot set
     * rendered_path (0031 grants insert only), so the raster has to happen here.
     */
    visual: maintenance.fileVisual,

    /*
     * A client reporting which surface it is and what it is running on. Logs only, writes no row.
     * Without it there is no way to tell a local stdio session from a hosted one, which is why a
     * clone that could not start went unnoticed for weeks.
     */
    client_start: maintenance.clientStart,

    /*
     * The creator list and what he did with a comment option. His list only: nothing in this
     * system adds a creator, and worker-engage reads this table without ever writing to it.
     */
    watch_creator: creators.watchCreator,
    stop_watching_creator: creators.stopWatchingCreator,
    comment_used: creators.recordCommentUsed,

    // The three the pipeline could not do from a session at all. See maintenance.ts.
    run_worker: maintenance.runWorker,
    refresh_sentinels: maintenance.refreshSentinels,
    export_bank: maintenance.exportBank,
  };

  const route = ROUTES[String(body.kind ?? "")];
  if (route) return await route(db, body as Body);

  if (body.kind !== "extraction") {
    return json({
      error: `unknown kind "${body.kind ?? ""}". Expected one of: ` +
        `${[...Object.keys(ROUTES), "extraction"].sort().join(", ")}.`,
    }, 400);
  }

  const momentId = Number(body.moment_id);
  if (!Number.isInteger(momentId)) return json({ error: "moment_id must be an integer" }, 400);
  if (!body.extracted || typeof body.extracted !== "object") {
    return json({ error: "extracted is required" }, 400);
  }

  const { data: moment } = await db
    .from("moments").select("id, ref, title, status, killed").eq("id", momentId).maybeSingle();

  if (!moment) return json({ error: `no moment with id ${momentId}` }, 404);

  // 6.3 — a killed moment is one Josh has already declined.
  if (moment.killed) return json({ error: `moment ${momentId} has been killed`, ref: moment.ref }, 409);

  // A moment already written up must not be silently overwritten by a second submission.
  // Re-extraction is a real operation, but it is one somebody should ask for rather than one that
  // happens because two runs overlapped. `redo` is the asking.
  //
  // EVERY STATUS PAST THE WRITE-UP, NOT JUST `mined`. The guard tested `mined` alone, and the five
  // real moments in the project on 13 Oct 2026 were all `drafted` — so a resubmission on any of
  // them went straight through, overwrote material a draft's claim ledger had already been verified
  // against, moved the moment back to `mined`, and recorded nothing. The spans in that ledger would
  // then point at text that no longer existed, which is the one thing it exists to make impossible.
  const alreadyWrittenUp = WRITTEN_UP.includes(moment.status);
  const redo = body.redo === true;
  if (alreadyWrittenUp && !redo) {
    return json({
      error: `moment ${momentId} has already been written up (${moment.status}). Pass redo: true ` +
        `only if Josh asked for it to be written up again.`,
      ref: moment.ref,
    }, 409);
  }

  // THE SOURCE IS REBUILT HERE, NOT ACCEPTED FROM THE CALLER.
  //
  // Taking the transcript from the request would make the check circular: a caller that invented a
  // quote could invent a transcript containing it. What the model was shown is read from the
  // database, which is the only copy that cannot be argued with.
  const session = await loadSession(db, momentId);
  const seed = await seedText(db, momentId);
  const source = `${seed}\n\n${renderTranscript(session)}`;

  const verdict = verifyExtraction(body.extracted, source);

  // Numbers he gave that no field carries. Reported, not refused: start_post makes the seed a whole
  // pasted transcript, where most numbers are timestamps or somebody else's, and a refusal would
  // block every honest write-up of one. The worker, where nobody is watching, retries on it instead.
  const said = joshSaid(seed, session.turns);
  const dropped = missingNumbers(body.extracted, said);

  /*
   * NAMES HE GAVE THAT NO ROW CARRIES. Reported here, never refused — see missingNames.
   *
   * Against `said` rather than `source`, the same asymmetry `dropped` above draws: a name that
   * only the interviewer's question used is not one he gave, and asking him to clear it would be
   * asking him about a name the system introduced.
   *
   * This is the direction nobody was checking. verifyExtraction's rule 3 refuses a name that was
   * never said, which stops a model inventing somebody there is nobody to ask about. A name he
   * said and the extraction dropped had no check at all, and it is the one with the contractual
   * consequence: `unclearedNames`, create_draft's refusal, the gate and the claim ledger all
   * filter `moment_names`, and an empty array passes every one of them. 31 of the 48 moments with
   * material hold none.
   */
  const unrecorded = missingNames(body.extracted, said);

  if (!verdict.ok) {
    await logEvent(db, "extraction_refused", "warn", {
      moment_id: momentId,
      ref: moment.ref,
      failures: verdict.failures,
    });
    return json({
      ok: false,
      name: moment.title,
      failures: verdict.failures,
      checked: verdict.checked,
      next: "Fix the extraction against what Josh actually said, or leave the field empty. " +
        "Leaving a field empty is always allowed and is the correct answer when he did not say it.",
    }, 422);
  }

  // The entry being replaced goes on the record first. Nothing in the idea bank is deleted, and a
  // draft may already have been checked against it.
  if (alreadyWrittenUp) {
    const { data: previous } = await db.from("material").select("*").eq("moment_id", momentId)
      .maybeSingle();
    await logEvent(db, "extraction_replaced", "info", {
      moment_id: momentId,
      ref: moment.ref,
      was: moment.status,
      previous,
    });
  }

  // quiet: a person is waiting in the session, so the facts are reported in the reply below rather
  // than left as a notice for someone to find later.
  const filed = await applyExtraction(db, momentId, body.extracted, { quiet: true });

  await logEvent(db, "extraction_applied", "info", {
    moment_id: momentId,
    ref: moment.ref,
    source: "claude_code",
  });

  const { data: after } = await db
    .from("moments").select("status, strength, pillar").eq("id", momentId).maybeSingle();

  return json({
    ok: true,
    name: moment.title,
    status: after?.status ?? null,
    strength: after?.strength ?? null,
    pillar: after?.pillar ?? null,
    verified: verdict.checked,
    not_verified: verdict.not_checked,
    /*
     * 9.12 — the names it picked up, and whether any of them block a draft.
     *
     * This used to be a Telegram message with a button per name, sent from inside applyExtraction.
     * It comes back here instead, because the caller is in a session with him and can simply ask.
     * It matters that it is said at all: the drafter REFUSES a body containing an uncleared name, so
     * an extraction that quietly recorded two uncleared names and said nothing is an idea that
     * cannot be written and does not explain why.
     */
    uncleared_names: filed.uncleared.map((n) => n.name),
    /*
     * ALWAYS PRESENT, EVEN WHEN EMPTY, because the empty answer is the one that was ambiguous.
     *
     * `extraction_applied` has been logged on every one of these calls since the path existed, and
     * nothing reads it — so "the names were scanned and there were none" and "no names were ever
     * recorded" looked identical everywhere downstream. The same discipline as the gate's
     * notJudged: a check reports that it ran, or its silence means nothing.
     */
    names_scanned: true,
    names_not_recorded: unrecorded,
    ...(unrecorded.length > 0 && {
      names_note: `He named ${unrecorded.map((n) => `"${n}"`).join(", ")}, which the extraction ` +
        `recorded no name row for. Nothing is blocked by this — it is a capital-letter scan of his ` +
        `own words and it is wrong sometimes. But a name that is not recorded cannot be cleared, ` +
        `and cannot be REFUSED either: the drafter, the gate and the claim ledger all filter ` +
        `moment_names, so an empty list passes every one of them. If any of these is a real person ` +
        `or company, submit again with redo: true and the names array filled in, then ask him ` +
        `about them in one line.`,
    }),
    numbers_not_carried: dropped,
    ...(dropped.length > 0 && {
      numbers_note: `He gave ${dropped.map((n) => `"${n}"`).join(", ")}, which no field carries, and ` +
        `a draft may only state what the entry holds. If any of them belongs in the post, put it ` +
        `in the field it belongs to and submit again with redo: true.`,
    }),
    // Parking is a correct outcome and the caller should not read it as a failure.
    note: filed.parked
      ? `Applied, and the moment parked itself: ${filed.parked} It reopens the moment he adds to it.`
      : filed.uncleared.length > 0
      ? `Applied and mined. Before it can be drafted, ask him whether ` +
        `${filed.uncleared.map((n) => n.name).join(" and ")} may be named, and record the answer ` +
        `with clear_names — the drafter refuses a post containing a name he has not cleared.`
      : "Applied. The moment is mined and can now be selected for drafting.",
  });
});

/**
 * Candidates triaged by Claude Code (4.3, 4.4).
 *
 * The model call moved; the two things that protect Josh did not. The daily cap and the strength
 * bar are applied HERE, from _shared/triage.ts, the same code worker-triage runs — because 4.4.3 is
 * explicit that a version surfacing ten candidates a day is worse than no version at all, and a
 * caller that could set its own cap would be no cap.
 *
 * A caller cannot raise the cap by asking, cannot lower the strength bar, and cannot write a moment
 * as anything other than half_mined. It supplies judgement about what is interesting. It supplies
 * nothing about how much of Josh's attention that is worth.
 */
async function submitCandidates(db: SupabaseClient, body: {
  source?: string;
  source_ref?: string;
  candidates?: Candidate[];
}): Promise<Response> {
  const source = String(body.source ?? "claude_code") as MomentSource;
  const sourceRef = String(body.source_ref ?? "").trim();

  if (!ALLOWED_SOURCES.has(source)) {
    return json({ error: `source must be one of ${[...ALLOWED_SOURCES].join(", ")}` }, 400);
  }
  if (!sourceRef) return json({ error: "source_ref is required" }, 400);
  if (!Array.isArray(body.candidates)) return json({ error: "candidates must be an array" }, 400);

  // Already triaged. worker-triage's ingest checks the same pair before queueing, and without it
  // here a re-run would surface every candidate a second time — which is the burying-Josh failure
  // arriving by the one route that skips the queue.
  const { data: existing } = await db
    .from("moments").select("id").eq("source", source).eq("source_ref", sourceRef).maybeSingle();

  if (existing) {
    return json({
      ok: true,
      surfaced: 0,
      reason: `${sourceRef} has already been triaged, so nothing was added.`,
    });
  }

  const dailyCap = await getSetting(db, "cc_candidates_per_day", 3);
  const room = await candidateRoom(db, dailyCap);

  if (room <= 0) {
    // Not an error. The cap doing its job is the system working.
    return json({
      ok: true,
      surfaced: 0,
      reason: `The daily cap of ${dailyCap} is already reached. Nothing was surfaced, and that ` +
        `is the cap working rather than a failure. Try again tomorrow.`,
    });
  }

  const surfaced = await applyCandidates(db, { source, source_ref: sourceRef }, body.candidates, room);

  await logEvent(db, "candidates_submitted", "info", {
    source,
    source_ref: sourceRef,
    offered: body.candidates.length,
    surfaced,
    room,
  });

  return json({
    ok: true,
    surfaced,
    offered: body.candidates.length,
    room_remaining: Math.max(0, room - surfaced),
    note: surfaced === 0
      ? "Nothing cleared the bar. Most sessions produce nothing and that is the intended result."
      : `${surfaced} candidate(s) stored as half_mined. Each needs Josh interviewed before it ` +
        `can be drafted (4.3.3), and the opening question is stored rather than sent.`,
  });
}

/* ── The interview, off Telegram ───────────────────────────────────────────────────────────────
 *
 * WHY THESE EXIST
 *
 * Josh's Claude session told him "Waiting on an interview with you (6)" and gave him no way to
 * answer one. Telegram could ask but was not reaching him; Claude was reaching him but could not
 * ask. All six questions expired at seven days and parked, which is every call transcript he has
 * ever sent.
 *
 * The write authority argument is unchanged from the top of this file: content_mcp holds no INSERT
 * on moments, raw_inputs or interview_turns, and it should not. The model decides; this writes.
 */

/**
 * Has he said this before? Read his earlier captures and compare, in exact wording.
 *
 * ADVISORY, AND IT MUST STAY THAT WAY. This runs on the write path, inside a capture that has
 * already succeeded. Nothing it returns may stop a capture or change what is stored — he is
 * mid-thought, and a capture refused because the system thinks it recognises the words is worse
 * than a duplicate idea. The precedent is two lines further down, where a name that clashes falls
 * through to a derived handle rather than refusing.
 *
 * So every failure here is caught, and a failure reports that nothing was compared rather than
 * reporting nothing found. "We could not check" and "nothing resembles it" are different answers
 * and only one of them is good news — which is the defect this repository keeps finding.
 */
async function resemblesEarlier(
  db: SupabaseClient,
  text: string,
  exceptMomentId: number,
): Promise<ResemblesResult & { error?: string; truncated?: boolean }> {
  try {
    /*
     * NEWEST FIRST, AND THE ORDER IS NOT COSMETIC. An unordered limited read returns an arbitrary
     * slice, so once this table passes the cap the comparison would quietly run against a random
     * subset while still reporting a confident count — caught here by `row-ceiling.test.ts`, which
     * exists for exactly this. Descending id means the rows dropped are the oldest, which are the
     * least likely to be what he is typing now.
     */
    const CAP = 500;
    const { data, error } = await db
      .from("raw_inputs")
      .select("moment_id, text_body, transcript, moments!inner(title)")
      .neq("moment_id", exceptMomentId)
      .order("id", { ascending: false })
      .limit(CAP);
    if (error) throw new Error(error.message);

    // Several raw inputs can belong to one moment, so they are joined per moment before comparing.
    // Comparing each row separately would report the same idea two or three times over.
    const byMoment = new Map<number, { title: string | null; parts: string[] }>();
    for (const row of data ?? []) {
      const body = String(row.text_body ?? row.transcript ?? "").trim();
      if (!body) continue;
      const title = (row.moments as { title?: string | null } | null)?.title ?? null;
      const entry = byMoment.get(row.moment_id) ?? { title, parts: [] };
      entry.parts.push(body);
      byMoment.set(row.moment_id, entry);
    }

    const priors = [...byMoment.entries()].map(([moment_id, v]) => ({
      moment_id,
      title: v.title,
      text: v.parts.join("\n\n"),
    }));

    const result = resembles(text, priors);

    /*
     * A full read and a truncated one are different answers. If the cap was reached, the oldest
     * captures were never compared and "nothing resembles it" is no longer the whole truth — so it
     * says so rather than letting the count imply a complete sweep.
     */
    if ((data ?? []).length >= CAP) {
      return {
        ...result,
        truncated: true,
        means: result.means + " NOTE: only his most recent " + CAP + " raw inputs were read, so " +
          "older ideas were not compared.",
      };
    }
    return result;
  } catch (err) {
    return {
      checked: 0,
      found: [],
      error: String((err as Error)?.message ?? err),
      means: "THE CHECK DID NOT RUN, so nothing was compared. Do not tell him this looks new. " +
        "The capture itself is fine and is already filed.",
    };
  }
}

/** 4.1 — a thought, from a surface that is not Telegram. Named from their words, not by asking. */
/**
 * Which doors a capture may say it came through.
 *
 * `raw_capture` is the default and was, until 2 December, the only value this function could write.
 * `prompted_session` was declared in `0001_extensions_and_types.sql`, offered as a `list_moments`
 * filter, and used by `chooseNextQuestion` to decide whether sets 3 and 4 may be asked:
 *
 *     moment.source === "prompted_session" ? ["sitting", "thirty", "mine"] : ["mine"],
 *
 * Nothing wrote it. The three writers in this system set `claude_code`, `raw_capture` and
 * `call_transcript`, so that condition has been false every time it has ever been evaluated and
 * **52 of Josh's questions** — 22 in the longer sitting, 30 in the thirty prompts — were parsed,
 * tagged, counted, eligible for rephrasing, and unaskable. A value nothing writes gating a branch
 * nothing reaches, which is this repository's signature defect wearing its other face.
 *
 * The sweep writes it, because a sweep IS a prompted session: he was taken looking rather than
 * arriving with something. So an idea that came out of a sweep can be interviewed with the doors
 * clause 6 meant for it.
 *
 * An allow-list rather than a passthrough: the enum holds values with constraints attached to them.
 * `moments_half_mined_is_automatic` permits `half_mined` only for `call_transcript | claude_code |
 * slack`, so a caller that could name any source could file a row the triage path is supposed to
 * own.
 */
const CAPTURE_SOURCES = ["raw_capture", "prompted_session"] as const;

async function capture(
  db: SupabaseClient,
  body: {
    text?: string;
    name?: string;
    interview?: boolean;
    moment_id?: number;
    source?: string;
  },
) {
  const text = String(body.text ?? "").trim();
  if (!text) return json({ error: "text is required" }, 400);
  const name = String(body.name ?? "").trim();

  /*
   * MORE WORDS ON AN IDEA THAT ALREADY EXISTS — added 18 November. One door rather than two: the
   * caller says which idea, or says nothing and gets a new one. Checked before the INSERT below,
   * so a caller that means to continue can never create one by accident.
   *
   * The work is in `_shared/handlers/material.ts` because this file calls `Deno.serve` at the top
   * level, exports nothing, and can be imported by no test. A new write route nothing executes is
   * the defect this change exists to fix. See `material.test.ts`.
   */
  if (body.moment_id !== undefined && body.moment_id !== null) {
    const appended = await appendMaterial(db, Number(body.moment_id), text);
    return json(appended.body, appended.status);
  }

  const asked = String(body.source ?? "raw_capture");
  if (!(CAPTURE_SOURCES as readonly string[]).includes(asked)) {
    return json({
      error: `source must be one of ${CAPTURE_SOURCES.join(", ")}, not "${asked}". The other ` +
        `moment_source values belong to paths with their own constraints.`,
    }, 400);
  }

  const { data: moment, error } = await db.from("moments").insert({
    source: asked,
    status: "captured",
  }).select("id, ref").single();
  if (error || !moment) return json({ error: `could not create moment: ${error?.message}` }, 500);

  await db.from("raw_inputs").insert({
    moment_id: moment.id,
    kind: "text",
    text_body: text,
  });

  // Named from the words that just arrived, and never asked for. When the caller passes a name the
  // person actually chose it is used as given; a clash or an overlong one falls through to a derived
  // handle rather than refusing, because nothing about a label is worth stopping a capture over.
  const named = name ? await setIdeaName(db, moment.id, name) : { ok: false as const, reason: "" };
  const title = named.ok ? named.name : await autoName(db, moment.id, text);

  /*
   * Does this duplicate something he already told us? Asked here because this is the first moment
   * at which saying so is free. By draft time the duplicate has been named, interviewed and
   * selected, and everything spent on it is spent.
   *
   * On 2 November a hundred posts written across twenty moments shared wording across moment
   * boundaries sixty times, and reading those showed nine of the twenty moments duplicated another
   * — four holding the same survey, three the same customer count. Two of them carry the SAME
   * TITLE as another. Nothing had ever said so.
   */
  const alreadySaid = await resemblesEarlier(db, text, moment.id);
  if (alreadySaid.found.length > 0 || alreadySaid.error) {
    await logEvent(db, "capture_resembles_earlier", alreadySaid.error ? "warn" : "info", {
      moment_id: moment.id,
      checked: alreadySaid.checked,
      ...(alreadySaid.error && { error: alreadySaid.error }),
      matches: alreadySaid.found.map((f) => ({
        moment_id: f.moment_id,
        passages: f.passages,
        longest_words: f.longest_words,
      })),
    });
  }

  /*
   * ONE-STEP MODE STOPS HERE, AND THIS IS THE LINE HE WAS COMPLAINING ABOUT.
   *
   * On 13 October he captured a thought at 04:27 and answered 21 questions, because there was no
   * path through capture that did not return one. "It's still asking me interview questions."
   *
   * The question is skipped, not made optional somewhere downstream: `chooseNextQuestion` is never
   * called, so nothing is asked, nothing is logged as asked, and the moment sits at `captured`
   * holding his words until the extraction fills it from those same words.
   *
   * `interview: false` lets a caller ask for this explicitly even when the mode is off, which is
   * what `start_post` passes. The mode is the default, not the only way in.
   */
  const oneStep = body.interview === false || await oneStepMode(db);

  /*
   * THE DOOR THE ADVISORY NEVER HAD — added 18 November.
   *
   * `resemblesEarlier` was right 24 times out of 24 over the fortnight to 18 November and nothing
   * came of it, because a session told "this is 190 words of moment 148" had nowhere to go: there
   * was no way to add to moment 148. So it created moment 149.
   *
   * This is still ADVISORY and the comment above `resemblesEarlier` must keep being true. Nothing
   * here refuses the capture, nothing parks it, and the idea just created stays exactly as it is.
   * It names the alternative and lets him decide, which is the whole of clause 12.10's stance
   * applied one level down.
   *
   * 25 WORDS, CALIBRATED AGAINST WHAT IT CHANGES RATHER THAN CHOSEN.
   *
   * Every resemblance recorded in November, read back: 49 matches across 25 captures. They fall
   * into two populations with nothing in between — 4 matches at 9 to 15 words, and 45 matches at
   * 31 to 710. There is not one observation between 16 and 30.
   *
   * So the threshold sits in an empty band and any value in it behaves identically; 25 is the
   * middle of the gap rather than a number that happens to work. It fires on 23 of the 25
   * captures and stays quiet on the two whose longest shared run is fifteen words, which is the
   * length of an incidental turn of phrase rather than a repeated thought.
   *
   * If a later refresh closes that gap, this number stops being safe and has to be re-measured
   * against the table rather than nudged.
   */
  const STRONG_MATCH_WORDS = 25;
  const strongest = alreadySaid.found
    .filter((f) => f.longest_words >= STRONG_MATCH_WORDS)
    .sort((a, b) => b.longest_words - a.longest_words)[0];

  const continueInstead = strongest
    ? {
      moment_id: strongest.moment_id,
      name: strongest.title,
      shared_words: strongest.longest_words,
      why: `${strongest.longest_words} words of this are already in "${
        strongest.title ?? strongest.moment_id
      }". If he is adding to that rather than starting something new, continue_post with ` +
        `moment_id ${strongest.moment_id} puts his words on it instead, and this new idea can be ` +
        `parked.`,
      tell_him: "Say which earlier idea it looks like, in passing, and let him decide. A second " +
        "angle on the same material is normal and a retelling is not — that judgement is his.",
      and_if_he_says_it_is_new: "Nothing to do. This idea is already filed; carry on with it.",
    }
    : null;

  if (oneStep) {
    await logEvent(db, "captured_via_mcp", "info", {
      moment_id: moment.id,
      ref: moment.ref,
      action: "no_question",
      mode: "one_step",
      ...(strongest && { resembles_strongly: strongest.moment_id }),
    });
    return json({
      ok: true,
      moment_id: moment.id,
      name: title,
      mode: "one_step",
      action: "no_question",
      resembles: alreadySaid,
      ...(continueInstead && { continue_instead: continueInstead }),
      /*
       * "Fill the ten fields" is what this said until 28 Oct 2026, and the shape has eighteen.
       *
       * The six that are not text are the ones that were being skipped, and they are not
       * cosmetic: `names` is what the never-name-a-client rule filters, `audience_known` decides
       * whether the audience is stored at all, and `strength` decides whether a thin idea parks
       * itself. A model counting to ten and stopping is a model obeying its instruction, and this
       * string is one of the four places that instruction was wrong.
       */
      next: "No questions. Fill all eighteen fields from his own words — the ten material ones " +
        "with every span copied exactly out of what he just said, plus the pillar, the audience " +
        "and its two flags, the strength, the two time fields, and `names`: every person and " +
        "company he mentioned. A name left out of that array is a name no later check can stop. " +
        "Then call write_post. Say what it was filed as, in passing.",
    });
  }

  // The interview starts here, synchronously, and the first question goes back to Claude — not to
  // the Telegram queue. Without a first question the moment sits at `captured` with no turns, which
  // is how seven of them ended up. But enqueueing the Telegram step for it (as this did) also sent
  // that question to Telegram, so a thought typed into Claude was interviewed in two places at once.
  const step = await chooseNextQuestion(db, moment.id);
  await logEvent(db, "captured_via_mcp", "info", { moment_id: moment.id, ref: moment.ref, action: step.action });

  return json({
    ok: true,
    moment_id: moment.id,
    name: title,
    mode: "interviewed",
    resembles: alreadySaid,
    // The same door on this path. An interviewed capture can duplicate an earlier one too, and the
    // answer is the same: name it, and let him decide.
    ...(continueInstead && { continue_instead: continueInstead }),
    ...step,
    next: step.action === "asked"
      ? "Ask him this question, then pass his answer to answer_interview."
      : nextFor(step.action),
  });
}

/** Name an idea (or rename it), then start its interview if it is waiting for one. */
async function nameIdea(
  db: SupabaseClient,
  body: { moment_id?: number; name?: string; derive?: boolean },
) {
  const momentId = Number(body.moment_id);
  if (!Number.isInteger(momentId)) return json({ error: "moment_id must be an integer" }, 400);

  const { data: moment } = await db
    .from("moments").select("id, title, killed").eq("id", momentId).maybeSingle();
  if (!moment) return json({ error: `no idea with id ${momentId}` }, 404);
  if (moment.killed) return json({ error: "that idea has been killed" }, 409);

  // `derive` is for ideas captured before ideas had names: the handle comes from their own words,
  // the same way a capture's does. A caller that supplies a name is always taken at its word.
  if (body.derive && !String(body.name ?? "").trim()) {
    const derived = await autoName(db, momentId, "");
    if (!derived) return json({ error: "there are no words to build a name from" }, 422);
    await logEvent(db, "idea_named", "info", { moment_id: momentId, derived: true });
    return json({ ok: true, moment_id: momentId, name: derived, derived: true });
  }

  const named = await setIdeaName(db, momentId, String(body.name ?? ""));
  if (!named.ok) return json({ error: named.reason, next: "Ask them for a different name." }, 409);

  await logEvent(db, "idea_named", "info", { moment_id: momentId, renamed_from: moment.title ?? null });

  // A rename leaves the interview where it was; a first name starts it.
  if (moment.title) {
    return json({ ok: true, moment_id: momentId, name: named.name, renamed_from: moment.title });
  }
  const step = await chooseNextQuestion(db, momentId);
  return json({ ok: true, moment_id: momentId, name: named.name, ...step, next: nextFor(step.action) });
}

/** The open question for a moment, asking a new one if there is room. */
async function interviewNext(db: SupabaseClient, body: { moment_id?: number }) {
  const momentId = Number(body.moment_id);
  if (!Number.isInteger(momentId)) return json({ error: "moment_id must be an integer" }, 400);

  // A question already waiting is NOT re-asked. Calling this twice must not burn two of the eight
  // (5.8), and must not leave two unanswered questions pointing at one moment.
  const session = await loadSession(db, momentId);
  const last = session.turns[session.turns.length - 1];
  if (last?.role === "question") {
    return json({
      ok: true,
      action: "asked",
      moment_id: momentId,
      question: last.body,
      already_open: true,
      progress: `${session.questionsAsked} of at most 8 asked so far.`,
      next: "Answer it with answer_interview. It was already waiting, so no new question was spent.",
    });
  }

  const step = await chooseNextQuestion(db, momentId);
  return json({ ok: true, ...step, moment_id: momentId, next: nextFor(step.action) });
}

/** Record an answer, then take the next step — all of it, without Telegram. */
async function interviewAnswer(db: SupabaseClient, body: { moment_id?: number; answer?: string }) {
  const momentId = Number(body.moment_id);
  if (!Number.isInteger(momentId)) return json({ error: "moment_id must be an integer" }, 400);

  const answer = String(body.answer ?? "").trim();
  if (!answer) return json({ error: "answer is required" }, 400);


  const { data: moment } = await db
    .from("moments").select("id, ref, title, status, killed").eq("id", momentId).maybeSingle();
  if (!moment) return json({ error: `no moment with id ${momentId}` }, 404);
  if (moment.killed) return json({ error: `moment ${momentId} has been killed` }, 409);

  // An answer with no question is a thought, not an answer — and filing it as one would put it in a
  // transcript under a question nobody asked.
  const session = await loadSession(db, momentId);
  const last = session.turns[session.turns.length - 1];
  if (last?.role !== "question") {
    return json({
      error: "There is no open question on that moment.",
      name: moment.title,
      next: "Call next_interview_question first, or capture_thought if this is something new.",
    }, 409);
  }

  await appendTurn(db, momentId, {
    role: "answer",
    body: answer,
    question_key: null,
    depth: null,
    is_pushback: false,
  });

  // Synchronous rather than enqueued, deliberately. `enqueue("interview_step")` would work and the
  // next question would go to TELEGRAM, which is the surface this whole route exists to avoid.
  const step = await chooseNextQuestion(db, momentId);

  await logEvent(db, "interview_answered_via_mcp", "info", {
    moment_id: momentId,
    ref: moment.ref,
    action: step.action,
  });

  return json({ ok: true, ...step, moment_id: momentId, name: moment.title, next: nextFor(step.action) });
}

function nextFor(action: string): string {
  if (action === "asked") return "Answer it with answer_interview.";
  if (action === "finished") {
    return "The interview is over and extraction is queued. It will become material on its own; " +
      "call get_moment in a minute to see what it produced.";
  }
  if (action === "parked") {
    return "Parked, which is a real outcome and not a failure (clause 5). It stays in the bank and " +
      "reopens if he adds to it.";
  }
  return "Nothing to do on that moment.";
}

/* ── A draft, written in Claude ────────────────────────────────────────────────────────────────
 *
 * Drafting moved to Claude and judging stayed on the server. This is the seam between them.
 *
 * The draft is filed by applyDraft — the same function the server's own drafter uses — so the claim
 * ledger, the one-row-per-check rule, the three-strike retry and the eight checks afterwards are all
 * exactly what they were. Only who holds the pen changed.
 */

interface DraftBody {
  moment_id?: number;
  body?: string;
  hook?: string;
  framework?: string;
  claims?: Claim[];
  model?: string;
}

async function fileDraft(db: SupabaseClient, body: DraftBody) {
  const momentId = Number(body.moment_id);
  if (!Number.isInteger(momentId)) return json({ error: "moment_id must be an integer" }, 400);

  const text = String(body.body ?? "").trim();
  if (!text) return json({ error: "body is required" }, 400);

  /*
   * THE STANDARD HAS TO HAVE BEEN READ, AND THIS IS WHERE THAT CAN BE REFUSED.
   *
   * The writing order is also guarded by a Claude Code hook, which runs only in a clone of this
   * repo and fails open by design — so for Josh, on the hosted connector, it has never guarded
   * anything. Two steps were already enforced below and above: a moment that was never mined
   * cannot be drafted, and an extraction is verified against a source rebuilt server-side. The
   * brief was the one step with no server-side equivalent, because reading it wrote nothing down.
   *
   * It does now, so this can ask. Durable per moment rather than per session: there is no session
   * id on the hosted transport, and "the brief for this moment has been read" is the property that
   * actually matters — a brief read in October is still the brief for that moment's material.
   *
   * write_post already calls get_drafting_brief itself, so the one-step path satisfies this
   * without anyone doing anything differently. What it refuses is a create_draft that went
   * straight to filing, which is the 14 October failure.
   */
  const { data: briefRead } = await db
    .from("system_events")
    .select("id")
    .eq("kind", "brief_read")
    .filter("detail->>moment_id", "eq", String(momentId))
    .limit(1);

  if (!briefRead || briefRead.length === 0) {
    return json({
      error: "The brief for this moment has not been read, so there is no standard this draft " +
        "was written against.",
      next: "Call get_drafting_brief for this moment and write from what it returns — it carries " +
        "the live library, the material, and the names that must not appear. For a rewrite, " +
        "get_rewrite_brief does the same and names what to keep.",
    }, 409);
  }
  if (!Array.isArray(body.claims)) return json({ error: "claims must be an array (it may be empty)" }, 400);

  const { data: moment } = await db
    .from("moments").select("id, ref, title, status, killed, parked_reason").eq("id", momentId).maybeSingle();
  if (!moment) return json({ error: `no moment with id ${momentId}` }, 404);
  if (moment.killed) return json({ error: `moment ${momentId} has been killed` }, 409);

  /*
   * `gated` BELONGS ON THIS LIST, AND LEAVING IT OFF WAS A DEAD END.
   *
   * Mined or queued is a first draft; drafted is a rewrite; GATED is a draft the gate rejected — the
   * one case where a rewrite is most obviously wanted. Without it the system told Josh to rewrite a
   * post and then refused the rewrite, saying the idea had "already moved past drafting". He reported
   * it on 5 October with both of his most recent ideas stuck exactly there, and he was right: there
   * was no way out of that state from any surface.
   *
   * The loop guard is not this list. It is the three-strike park in applyDraft (9.8), which counts
   * attempts from the waiting draft job and parks the idea after the third failure.
   */
  if (!["mined", "queued", "drafted", "gated"].includes(moment.status)) {
    return json({
      error: `"${moment.title}" is ${moment.status}, so it cannot be drafted yet.`,
      // Each state gets the sentence that is true of it. "It has already moved past drafting" is
      // the string from his 5 October bug report, and every status that was not captured or
      // half_mined fell through to it — including parked, where it is both wrong and the exact
      // words that would tell him a fixed bug had come back.
      next: moment.status === "captured" || moment.status === "half_mined"
        ? "It has not been interviewed. Run the interview first with next_interview_question."
        : moment.status === "parked"
        ? `It parked rather than being drafted again${
          moment.parked_reason ? `: ${moment.parked_reason}` : "."
        } Nothing is lost — reopen_idea brings it back with its material intact.`
        : "It has already been published or scheduled, so it is not drafted again.",
    }, 409);
  }

  /*
   * THE WAITING JOB, IF THERE IS ONE.
   *
   * A draft job left pending for Claude carries the attempt number and the near-miss warning. The
   * attempt matters: it is what makes the third failure park the moment (9.8) instead of looping
   * forever. Taking it from the job rather than the caller means a caller cannot reset the count by
   * saying "attempt 1".
   */
  const { data: job } = await db
    .from("jobs")
    .select("id, payload")
    .eq("type", "draft")
    .eq("status", "pending")
    .eq("payload->>moment_id", String(momentId))
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();

  const payload = (job?.payload ?? {}) as Record<string, unknown>;

  /*
   * THE ATTEMPT NUMBER, WHEN NO JOB CARRIES ONE.
   *
   * It came off the waiting rewrite job, defaulting to 1, and that was right while every rejection
   * queued a rewrite. In one_step mode the gate is advisory: finishGate deliberately skips
   * retryOrPark, so no job is ever queued and `payload.attempt` is never set. Three drafts were
   * written against moment 101 on 14 Oct and all three recorded `attempt: 1`.
   *
   * The consequence is not cosmetic. 9.8 — an idea parks after three failures — counts attempts,
   * so with the counter frozen the clause cannot fire at all in the mode Josh is actually using,
   * and nothing anywhere says how many times a moment has been tried.
   *
   * So when there is no job, the number is read off the record instead: how many previous drafts of
   * this moment the gate has already rejected. The interviewed path is untouched, because there a
   * job exists and it still wins — a caller cannot reset the count by saying "attempt 1", which is
   * the property the original comment below was protecting.
   *
   * This makes the count honest. It does NOT make advisory mode park an idea: finishGate still
   * skips retryOrPark, because in this mode the decision is his. The number is for the record and
   * for telling him it is the third go, not for taking the choice away.
   */
  const { count: rejectedBefore } = await db
    .from("drafts")
    .select("id", { count: "exact", head: true })
    .eq("moment_id", momentId)
    .eq("gate_passed", false);

  const attempt = payload.attempt !== undefined
    ? Number(payload.attempt)
    : (rejectedBefore ?? 0) + 1;
  /*
   * 7.2 ON THIS PATH, BECAUSE IT RAN ON NO PATH AT ALL.
   *
   * "near_miss" came off the waiting draft job, which is written by worker-select. In one_step mode
   * the selector never runs — 38 skips in the fortnight to 19 October — so there was no job, no
   * near_miss, and checkRetelling was imported by exactly one file in the repository: the
   * selector. Across 49 drafts nothing had ever compared new material against a story Josh has
   * already told. moment_embeddings stopped being written on 5 October and nobody noticed, because
   * a check that is never called logs nothing at all.
   *
   * ADVISORY, DELIBERATELY. The selector HOLDS a moment it cannot check (dedup.ts:111) and that is
   * right there: nothing is lost by waiting four hours. Here the draft is already written and Josh
   * is in the room, so the verdict is reported and he decides — the same stance the gate takes in
   * this mode. "unavailable" therefore does not hold the draft; it says so and files it.
   *
   * The result is carried in nearMiss, the channel the interviewed path already uses, so the
   * drafter and the rewrite brief read it the way they always have. A job-carried value still
   * wins: a caller cannot talk its way out of a warning the selector already recorded.
   */
  let retelling = null;
  if ((payload.near_miss as string | null | undefined) === undefined) {
    const text = await dedupText(db, momentId);
    if (text.trim().length > 0) {
      retelling = await checkRetelling(db, momentId, text, await loadThresholds(db));
    }
  }

  const nearMiss = (payload.near_miss as string | null | undefined) ??
    (retelling && (retelling.verdict === "warn" || retelling.verdict === "block")
      ? retelling.against
      : null);

  const { data: library } = await db
    .from("library_versions").select("version").order("version", { ascending: false }).limit(1).maybeSingle();

  const filed = await applyDraft(db, {
    momentId,
    attempt,
    nearMiss,
    body: text,
    hook: String(body.hook ?? "").trim(),
    framework: String(body.framework ?? "").trim(),
    claims: body.claims,
    // 8.4 — what wrote it. "claude-code" when the caller does not say, never a role name.
    model: String(body.model ?? "claude-code").trim() || "claude-code",
    libraryVersion: (library?.version as number | undefined) ?? null,
  });

  // The job is answered. Left pending it would be offered as work again, and written twice.
  if (job) {
    await db.from("jobs").update({ status: "done", updated_at: new Date().toISOString() }).eq("id", job.id);
  }

  await logEvent(db, "draft_written_in_claude", "info", {
    moment_id: momentId,
    ref: moment.ref,
    draft_id: filed.draftId,
    attempt,
    verified: filed.verified,
  });

  return json({
    ok: true,
    name: moment.title,
    draft_id: filed.draftId,
    attempt,
    claims_verified: filed.verified,
    failures: filed.failures,
    // 7.2's verdict travels with the draft rather than waiting to be asked for, the same way the
    // arguable AI tells do. Nothing here refused anything.
    ...(retelling
      ? {
        retelling: {
          verdict: retelling.verdict,
          similarity: retelling.similarity,
          against: retelling.against,
          method: retelling.method,
          means: retelling.verdict === "block"
            ? "This reads as the same incident Josh has already told. It is filed anyway because " +
              "the decision is his, but read him what it resembles before he approves it."
            : retelling.verdict === "warn"
            ? "Close to something already told. Rewriting an angle is fine; repeating the " +
              "anecdote is not — so say what it resembles and let him judge which this is."
            : retelling.verdict === "unavailable"
            ? "The retelling check could not run, so nothing has been compared. Not a pass."
            : "Nothing resembling this has been told before.",
        },
      }
      : {}),
    /*
     * SAY WHAT ACTUALLY HAPPENED.
     *
     * This read the queued-gate flag alone, so once the gate moved into Claude a perfectly verified
     * draft was answered with "the claim ledger failed, so the checks were not run" — which was
     * false twice over, and is exactly the kind of message that makes a working system look broken.
     * The two facts are independent: did the ledger verify, and who runs the checks.
     */
    next: !filed.verified
      ? attempt >= 3
        ? "The claim ledger failed on the third attempt, so the idea has been parked (9.8)."
        : "The claim ledger failed, so the checks were not run. It is back on next_work with the " +
          "failures attached — fix those claims against what he actually said."
      : filed.gateQueued
      ? `Filed, and every claim traced. The server is running the ${GATE_CHECKS.length} checks ` +
        "now. If it is " +
        "rejected, it comes back to next_work with the reasons attached."
      : `Filed, and every claim traced. The ${GATE_CHECKS.length} checks are waiting for you: ` +
        "call next_work and " +
        "it hands you this draft with its rubrics, in a fresh session.",
  });
}

/**
 * "The brief for this moment was read." One row, so the write door can ask.
 *
 * Deliberately not a moment or draft update: this is an observation about a session, it is never
 * read back as state, and clause 13's events table is where observations live. Unknown moments are
 * accepted without complaint — a bad id makes a useless row, not a failed brief, and refusing here
 * would turn bookkeeping into something that can cost someone their brief.
 */
async function recordBriefRead(db: SupabaseClient, body: Body) {
  const momentId = Number((body as Record<string, unknown>).moment_id);
  if (!Number.isInteger(momentId)) return json({ error: "moment_id must be an integer" }, 400);

  const which = String((body as Record<string, unknown>).which ?? "drafting");
  await logEvent(db, "brief_read", "info", { moment_id: momentId, which });
  return json({ ok: true, moment_id: momentId, which });
}

/**
 * The eight verdicts are in. Give the draft its ending.
 *
 * WHY THIS EXISTS
 *
 * `record_gate_verdict` writes one row per check and has no authority to do anything else: content_mcp
 * can insert into gate_runs and cannot update a draft, a moment or the calendar. That was fine while
 * the server did the judging, because the server's own gate worker closed the draft out afterwards.
 * With the gate in Claude nobody did, and draft 57 sat with eight verdicts — one of them a rejection —
 * while `gate_passed` stayed null, no rewrite was queued and Josh was never told. The tool replied
 * "the draft is ready for Josh's calendar", which nothing implemented.
 *
 * So the ending runs here, through the one write door, using the same `finishGate` the server's worker
 * now calls. Not a second implementation: the same function, so the two paths cannot drift.
 *
 * It is safe to call more than once. A draft already decided returns that decision instead of queueing
 * a second rewrite, and a draft short of eight verdicts is told what is still missing.
 */
async function closeGate(db: SupabaseClient, body: Record<string, unknown>): Promise<Response> {
  const draftId = Number(body.draft_id);
  if (!Number.isInteger(draftId)) return json({ error: "draft_id is required" }, 400);

  const { data: draft } = await db.from("drafts").select("id,moment_id").eq("id", draftId).maybeSingle();
  if (!draft) return json({ error: `no draft with id ${draftId}` }, 404);

  // 7.2's warn band is carried in the draft job's payload rather than on the draft row, and the retry
  // needs it or attempt three writes the post attempt two was warned off. The job that produced this
  // draft is already closed, so it is read back by moment, newest first.
  const { data: jobs } = await db.from("jobs")
    .select("payload")
    .eq("type", "draft")
    .order("id", { ascending: false })
    .limit(20);
  const nearMiss = (jobs ?? [])
    .map((j) => j.payload as Record<string, unknown>)
    .find((p) => Number(p?.moment_id) === Number(draft.moment_id))?.near_miss as string | null ?? null;

  const result = await finishGate(db, draftId, nearMiss);

  await logEvent(db, "gate_closed_from_claude", "info", {
    draft_id: draftId,
    moment_id: draft.moment_id,
    outcome: result.outcome,
    failed: result.failed,
  });

  const next = result.outcome === "incomplete"
    ? `Only ${result.judged} of ${GATE_CHECKS.length} checks have a verdict. Record the rest; nothing ` +
      `is decided until ` +
      `every check has answered.`
    : result.outcome === "rejected"
    ? `Rejected by ${result.failed.join(", ")}. The rewrite is queued with the reasons attached — ` +
      `call next_work. After three failed attempts the idea parks instead (9.8).`
    : result.outcome === "advisory"
    ? `${result.failed.length} of ${GATE_CHECKS.length} checks flagged it: ` +
      `${result.failed.join(", ")}. The post is in ` +
      `his calendar and the decision is his. Read him the post in full first, then say which ` +
      `checks flagged it and what each one said — in one line each, not a lecture. Do not talk him ` +
      `into it and do not talk him out of it. If he wants it changed, edit_post or ` +
      `push_back_on_draft in his words; if he wants it out, mark_ready with the date.`
    : result.outcome === "passed"
    ? "Passed. It is in Josh's calendar and he has been told it is ready."
    : "Already decided. Nothing was changed.";

  return json({ ok: true, draft_id: draftId, ...result, next });
}
