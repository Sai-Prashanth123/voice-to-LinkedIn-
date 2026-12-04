/**
 * What happens to a triage result, whoever produced it.
 *
 * Extracted when triage moved off the free tier, so the Claude Code path and worker-triage share
 * one implementation of the three rules that actually protect Josh — rather than two that agree
 * today and diverge on the first improvement to either.
 *
 * THE RULES, AND WHY EACH IS HERE RATHER THAN IN A PROMPT
 *
 *   The daily cap (4.4.3). "A version of this that surfaces ten candidates a day is worse than no
 *   version at all, because Josh will stop reading them." Counted against what he has actually been
 *   SHOWN in the last day, across every source. A prompt asked to be selective drifts; a subtraction
 *   does not.
 *
 *   The strength bar. Applied AFTER the model's own judgement, because a model asked for its best
 *   candidates will always find some. Four out of five, or it does not surface.
 *
 *   half_mined, never mined (4.3.2). A candidate is something to ask Josh about, not material. The
 *   moments_half_mined_is_automatic constraint enforces the same thing at the database, so a caller
 *   trying to write finished material through this door fails rather than succeeds quietly.
 *
 * The opening question is STORED, not asked (4.3.4): candidates are raised when Josh next opens a
 * session, never pushed at him the moment they are found.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { logEvent } from "./db.ts";
import { firstWords, setIdeaName } from "./idea-names.ts";
import { resembles } from "./resembles.ts";
import type { MomentSource } from "./types.ts";

export interface Candidate {
  summary: string;
  why_interesting: string;
  strength: number;
  opening_question: string;
  names?: { name: string; kind: "person" | "company" }[];
}

/**
 * The bar a candidate clears to be worth Josh's attention at all.
 *
 * Re-exported from `prompts.ts`, which owns it. The number is both stated in the triage prompt and
 * enforced below after the model has answered, and `get_triage_brief` has to quote it — but that
 * handler is Node and this file imports the Supabase client, so the definition has to sit in the
 * module that imports nothing. One definition, two readers, no copy.
 */
export { MIN_STRENGTH } from "./prompts.ts";
import { MIN_STRENGTH } from "./prompts.ts";

/**
 * How many candidates may still be surfaced today.
 *
 * Deliberately counts moments rather than jobs: the cap is on what Josh SEES, and a job that
 * produced nothing cost him nothing.
 */
export async function candidateRoom(db: SupabaseClient, dailyCap: number): Promise<number> {
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { count } = await db
    .from("moments")
    .select("*", { count: "exact", head: true })
    .eq("status", "half_mined")
    .in("source", ["claude_code", "call_transcript", "slack"])
    .gte("captured_at", since);

  return Math.max(0, dailyCap - (count ?? 0));
}

/**
 * Which candidates actually surface, out of what was offered.
 *
 * Pure, and separated from the writing so it can be proved without a database and without waiting
 * for the daily cap to be free. Both rules live here:
 *
 *   the bar    — applied AFTER the model's own judgement, because a model asked for its best
 *                candidates will always find some. A caller inflating a score to get something
 *                through only wastes its own run.
 *   the order  — strongest first, so when the cap bites it takes the weakest, not the last.
 */
export function worthSurfacing(candidates: Candidate[], room: number): Candidate[] {
  return (candidates ?? [])
    .filter((c) => Number(c.strength) >= MIN_STRENGTH)
    .sort((a, b) => b.strength - a.strength)
    .slice(0, Math.max(0, room));
}

/**
 * Store the candidates worth storing, and return how many that was.
 *
 * @param room the most that may be surfaced now, from candidateRoom()
 */
export async function applyCandidates(
  db: SupabaseClient,
  p: { source: MomentSource; source_ref: string },
  candidates: Candidate[],
  room: number,
): Promise<number> {
  const worth = worthSurfacing(candidates, room);
  const priors = await earlierCandidates(db, p.source);

  let filed = 0;

  for (const c of worth) {
    /*
     * THE DUPLICATE GUARD, AND IT IS THE ONE PLACE RESEMBLANCE SHOULD DECIDE RATHER THAN ADVISE.
     *
     * `ingestDigests` dedupes on (source, source_ref), so one session cannot produce two
     * candidates. What it cannot catch is two different sessions about the same piece of work —
     * which, on a scanner that reads every two hours while Josh spends days on one thing, is the
     * normal case rather than an edge one.
     *
     * Everywhere else in this system resemblance is deliberately advisory, because a capture
     * refused on a machine's hunch is worse than a duplicate idea and only Josh can tell a second
     * angle from a retelling. Here the trade is the other way round: nothing in the idea bank is
     * ever deleted (6.3), so a duplicate is permanent, and nobody asked for it — the model offered
     * it without knowing what was already filed. It is also still recorded rather than discarded
     * silently, so the suppression is visible in the event log.
     *
     * `resembles` is the same pure comparison the capture path uses, not a second implementation.
     */
    /*
     * THE WHOLE CANDIDATE IS COMPARED, not just its summary, and the thresholds are left alone.
     *
     * `resembles` wants two shared passages or one of 25+ words — `MIN_LONG_PASSAGE_WORDS`, and its
     * own comment says that second arm "is not optional". A one-sentence summary is often under 25
     * words, so comparing summaries alone missed genuine repeats. Comparing the text that becomes
     * `notes` roughly doubles what is matched against and trips the two-passage arm properly.
     *
     * Lowering the thresholds was the other option and is the wrong one: a false positive here
     * SUPPRESSES an idea, suppression is invisible to Josh, and only he can tell a second angle
     * from a retelling. Being conservative means the occasional duplicate; being aggressive means
     * silently losing material, which is the worse failure in a bank nothing can delete from.
     */
    const candidateText = `${c.summary}\n\n${c.why_interesting}`;
    const seen = resembles(candidateText, priors, { limit: 1 });
    if (seen.found.length > 0) {
      const match = seen.found[0];
      await logEvent(db, "candidate_already_held", "info", {
        source: p.source,
        source_ref: p.source_ref,
        resembles_moment: match.moment_id,
        resembles_title: match.title ?? null,
        means:
          `A candidate from this ${p.source === "claude_code" ? "session" : "source"} repeats an ` +
          `idea already in the bank, so it was not filed a second time. Nothing was deleted and ` +
          `the earlier idea is untouched.`,
      }).catch(() => {});
      continue;
    }

    const { data: moment } = await db.from("moments").insert({
      source: p.source,
      source_ref: p.source_ref,
      // 4.3.2 — stored as half-mined, never as finished material.
      status: "half_mined",
      strength: c.strength,
      notes: `${c.summary}\n\nWhy this might be worth writing: ${c.why_interesting}`,
    }).select("id").single();
    if (!moment) continue;

    filed++;
    priors.push({ moment_id: moment.id, title: null, text: candidateText });

    /*
     * NAMED, which it was not until 4 December.
     *
     * `applyCandidates` wrote no `title`, so every idea the scanner has ever produced showed up in
     * `session_tracking_status` as `name: null` and could only be referred to by the internal ref
     * that migration 0037 exists to stop anyone saying out loud. Josh said he would "pick one and
     * write the post"; picking needs names.
     *
     * `firstWords` of the model's neutral summary, through the same `setIdeaName` the capture path
     * uses — so the handle is derived from the material rather than invented, and a clash falls
     * through to null exactly as it does elsewhere. Deliberately NOT `autoName`, which would spend a
     * second model call inside a worker that has already made one.
     */
    /*
     * REPORTED, NOT SWALLOWED. The first version of this line ended `.catch(() => {})`, and that
     * hid a real failure for an hour: `setIdeaName` uses `ilike`, the test fake did not have it,
     * the throw went into the empty catch, and "the candidate was named" read as a passing path
     * while no title was ever written. A clash genuinely is survivable — `setIdeaName` returns
     * `{ ok: false }` for one and the idea keeps a null title, which is no worse than before — but
     * a clash and a broken read are different answers and only one of them is fine.
     */
    const named = await setIdeaName(db, moment.id, firstWords(c.summary))
      .catch((err: unknown) => ({
        ok: false as const,
        reason: `naming threw: ${err instanceof Error ? err.message : String(err)}`,
      }));
    if (!named.ok) {
      await logEvent(db, "candidate_not_named", "warn", {
        moment: moment.id,
        reason: named.reason,
        means:
          "The idea is filed and usable, but it has no name — so it shows as a null name in " +
          "session_tracking_status and can only be referred to by its internal ref.",
      }).catch(() => {});
    }

    // 4.3.5 / 9c — every name recorded, none cleared. Slack especially: other people's words in a
    // place they did not expect to be quoted.
    for (const n of c.names ?? []) {
      if (!n.name?.trim()) continue;
      await db.from("moment_names").upsert(
        { moment_id: moment.id, name: n.name.trim(), kind: n.kind, cleared: false },
        { onConflict: "moment_id,name", ignoreDuplicates: true },
      );
    }

    // Stored, not sent. 4.3.4.
    await db.from("interview_turns").insert({
      moment_id: moment.id,
      turn_no: 1,
      role: "question",
      body: c.opening_question,
      depth: "scene",
      is_pushback: false,
    });
  }

  /*
   * `filed`, not `worth.length`.
   *
   * It returned the number it INTENDED to file, which the caller adds to `surfaced` and subtracts
   * from the daily cap. With the duplicate guard above, those two numbers can now differ — and
   * reporting an intention as an outcome is how a cap starts counting ideas Josh was never shown.
   */
  return filed;
}

/**
 * What is already in the bank from this source, for the duplicate comparison.
 *
 * `notes` rather than `raw_inputs`, because a candidate never writes a raw input — the capture
 * path's `resemblesEarlier` reads `raw_inputs` and would compare a candidate against Josh's own
 * captures, which is a different question and the wrong one here.
 *
 * NEWEST FIRST WITH A CEILING, for the reason `row-ceiling.test.ts` exists: an unordered limited
 * read returns an arbitrary slice, so past the cap this would compare against a random subset while
 * still looking like a full sweep. Descending id drops the oldest, which are the least likely to be
 * what the scanner just produced.
 *
 * A read that fails returns an empty list, and that is the right failure here: the guard's job is to
 * prevent a duplicate, and a duplicate is a worse outcome than a missed suppression. Said plainly
 * rather than implied, because "nothing resembles it" and "we could not check" are different
 * answers everywhere else in this system.
 */
async function earlierCandidates(
  db: SupabaseClient,
  source: MomentSource,
): Promise<{ moment_id: number; title: string | null; text: string }[]> {
  const { data, error } = await db
    .from("moments")
    .select("id, title, notes")
    .eq("source", source)
    .not("notes", "is", null)
    .order("id", { ascending: false })
    .limit(300);

  if (error) {
    await logEvent(db, "candidate_dedupe_unavailable", "warn", {
      source,
      error: error.message.slice(0, 300),
      means:
        "The already-held check could not read the idea bank, so a repeated idea may be filed " +
        "twice. This is not a clean bill of health.",
    }).catch(() => {});
    return [];
  }

  return (data ?? []).map((m) => ({
    moment_id: m.id as number,
    title: (m.title as string | null) ?? null,
    text: String(m.notes ?? ""),
  }));
}
