/**
 * THE WEEKLY SWEEP — set 2 of Josh's prompt set, which nothing has ever asked in a session.
 *
 * His own header table says what it is for: "Refill the bank when nothing obvious has happened.
 * Once a week, ten minutes." Five questions, written to produce five candidates out of an ordinary
 * week where nothing dramatic happened.
 *
 * THE DEFECT THIS CLOSES, AND IT IS THE ONE THIS REPOSITORY KEEPS FINDING
 *
 * The five questions are already here. They are in the library section `prompt_set` in Josh's words,
 * `parsePromptSet` already tags them `sweep`, `syncQuestions` already files them in
 * `question_stats`, and migration 0039 already added the `set_key` column to hold the tag. Then
 * `chooseNextQuestion` builds its bank like this:
 *
 *     const allowed = new Set<SetKey>(
 *       moment.source === "prompted_session" ? ["sitting", "thirty", "mine"] : ["mine"],
 *     );
 *
 * `sweep` is in neither list, with a comment saying "Set 2 is never in here — the sweep asks its own
 * five." The thing that asked its own five was `worker-sweep`, deleted with Telegram on 9 October.
 * So since that day five of Josh's questions have been parsed, tagged, counted and unaskable.
 *
 * Migration 0043 even wrote down the intent when it unscheduled the Monday push: *"the same five
 * questions are his own words from the question bank, and a session asks them."* No session asked
 * them. This is that session's half.
 *
 * WHAT THE OLD ONE GOT RIGHT, KEPT VERBATIM IN SPIRIT
 *
 * From the deleted worker's header: *"Five answers do not start five interviews. That would be five
 * conversations at once, every one of them shallow."* That is not a style preference, it is
 * structural — `material.moment_id` is a primary key, so one interview can only ever belong to one
 * idea. A sweep that ran interviews would have to pick which of five answers to be about.
 *
 * So each answer is CAPTURED and nothing is asked about it. At the end he is shown what came out and
 * picks the one worth digging into, which is where the real interview starts.
 *
 * WHAT IT DOES NOT DO
 *
 * Ask a model anything. The five questions are read from the bank in document order and asked as
 * written. A sweep that paraphrased them would be the system deciding what to ask about his week,
 * which is the opposite of the point.
 *
 * ON THE ACCOUNTING BEING DONE AT THE END
 *
 * `asked` and `produced_material` are recorded by `closeSweep`, from the keys that were actually
 * asked — not handed out optimistically by `startSweep`. A sweep he abandons after two questions
 * must not report five. The cost is that a session which dies mid-way records nothing, and
 * under-counting is the right direction to be wrong in: `rephraseDeadQuestions` retires a question
 * for asked-with-nothing-produced, so an inflated `asked` would quietly reword Josh's own questions
 * out from under him.
 *
 * It lives here rather than in cc-submit for the reason `material.ts` gives: that file calls
 * `Deno.serve` at the top level, exports nothing and can be imported by no test. A new write route
 * nothing executes is the defect this repository keeps shipping.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { logEvent } from "../db.ts";
import { loadLibrary } from "../library.ts";
import { parsePromptSet, recordAsked, syncQuestions } from "../questions.ts";

export interface SweepResult {
  status: number;
  body: Record<string, unknown>;
}

export interface SweepQuestion {
  key: string;
  text: string;
}

/**
 * Set 2, in document order, as the library holds it today.
 *
 * SYNCED FIRST, so a question Josh edited into set 2 this morning is asked this morning. That is
 * also what makes the sweep reach the bank at all on a fresh database: `question_stats` is filled by
 * `syncQuestions` and by nothing else.
 *
 * DOCUMENT ORDER, NOT DATABASE ORDER. His five are a sequence that opens with the easiest question
 * ("What happened this week that surprised you, even slightly?") and ends with the one that needs a
 * running start ("What small thing happened that made you think about something bigger?"). Sorting
 * them by key would shuffle a deliberate order into an arbitrary one.
 *
 * The TEXT comes from `question_stats.current_text`, not from the parse, because a question that has
 * been rephrased by `rephraseDeadQuestions` has its live wording there and the parse only knows the
 * original. The parse decides the order; the bank decides the words.
 */
export async function sweepQuestions(db: SupabaseClient): Promise<SweepQuestion[]> {
  const library = await loadLibrary(db, "interview");
  const promptSet = library.sections.prompt_set ?? "";

  await syncQuestions(db, promptSet);

  const { data } = await db
    .from("question_stats")
    .select("key, current_text")
    .eq("set_key", "sweep");

  const byKey = new Map((data ?? []).map((q) => [q.key as string, q.current_text as string]));

  return parsePromptSet(promptSet)
    .filter((q) => q.set === "sweep" && byKey.has(q.key))
    .map((q) => ({ key: q.key, text: byKey.get(q.key)! }));
}

/** Open a sweep: the questions, in order, and nothing recorded as asked yet. */
export async function startSweep(db: SupabaseClient): Promise<SweepResult> {
  const questions = await sweepQuestions(db);

  if (questions.length === 0) {
    /*
     * Reported as a fault, not as an empty week.
     *
     * An empty list here means set 2 has been edited out of the prompt set or the heading number
     * changed — `parsePromptSet` matches on the NUMBER in the heading, deliberately, because Josh
     * renames the words after the dash. Either way the feature is off and nothing else would say so.
     */
    await logEvent(db, "weekly_sweep_empty", "warn", {
      means:
        "No question in the bank is tagged `sweep`, so there is nothing to ask. Set 2 may have " +
        "been edited out of the prompt_set library section, or its `## Set 2` heading renumbered. " +
        "This is the feature being unavailable, not a quiet week.",
    }).catch(() => {});

    return {
      status: 200,
      body: {
        ok: true,
        questions: [],
        total: 0,
        why_empty:
          "No question in the library is tagged `sweep`. Set 2 of the prompt set is where these " +
          "come from; if it has been edited out, nothing here can ask them.",
      },
    };
  }

  await logEvent(db, "weekly_sweep_started", "info", {
    questions: questions.length,
    keys: questions.map((q) => q.key),
    means:
      "A sweep was opened in a session. Each answer becomes its own idea and none of them starts " +
      "an interview; what was actually asked is recorded when the sweep closes.",
  }).catch(() => {});

  return {
    status: 200,
    body: {
      ok: true,
      total: questions.length,
      questions,
      how_to_run_it:
        "One question per message, in his words, as given. Capture each answer with " +
        "capture_thought and interview: false — five answers are five ideas, not one conversation. " +
        "Then close the sweep so the question bank learns which of his questions earned their keep.",
    },
  };
}

/**
 * Close a sweep: record what was asked, credit what produced an idea, and say what came out.
 *
 * `asked` and `produced` are given by the caller because only the caller knows. The session asked
 * the questions and saw the answers; this function did neither, and guessing from the moments that
 * happen to exist would attribute whatever else he captured this morning to the sweep.
 */
export async function closeSweep(
  db: SupabaseClient,
  body: { asked?: unknown; produced?: unknown; moments?: unknown },
): Promise<SweepResult> {
  const asked = asStringList(body.asked);
  const produced = asStringList(body.produced);
  const moments = asNumberList(body.moments);

  if (asked.length === 0) {
    return {
      status: 400,
      body: {
        error:
          "asked must list the question keys that were actually put to him. A sweep that asked " +
          "nothing has nothing to close.",
      },
    };
  }

  /*
   * `produced` must be a subset of `asked`. Not pedantry: crediting a question that was never asked
   * would tell `rephraseDeadQuestions` that a dud is earning its keep, and that function rewords
   * Josh's own questions on the strength of these two counters.
   */
  const notAsked = produced.filter((k) => !asked.includes(k));
  if (notAsked.length > 0) {
    return {
      status: 400,
      body: {
        error:
          `these produced an idea but were never asked: ${notAsked.join(", ")}. ` +
          `produced must be a subset of asked.`,
      },
    };
  }

  /*
   * Only questions that exist in the bank are recorded, and the rest are REPORTED rather than
   * dropped. `recordAsked` already returns quietly for a key it cannot find, which is correct for
   * it and useless here: a caller passing five keys and crediting none of them should be told, not
   * reassured. This is the "a check must report that it ran" habit applied to a write.
   */
  const { data: known } = await db
    .from("question_stats")
    .select("key, produced_material")
    .eq("set_key", "sweep");

  const bank = new Map((known ?? []).map((q) => [q.key as string, Number(q.produced_material ?? 0)]));
  const unknown = asked.filter((k) => !bank.has(k));

  for (const key of asked.filter((k) => bank.has(k))) {
    await recordAsked(db, key);
  }

  for (const key of produced.filter((k) => bank.has(k))) {
    await db.from("question_stats").update({
      produced_material: (bank.get(key) ?? 0) + 1,
      updated_at: new Date().toISOString(),
    }).eq("key", key);
  }

  await logEvent(db, "weekly_sweep_finished", "info", {
    asked: asked.length,
    produced: produced.length,
    moments,
    unknown_keys: unknown,
    means:
      `${produced.length} of ${asked.length} questions produced an idea. Those ideas are captured ` +
      `and nothing has been asked about them: the next step is his, picking one to dig into.`,
  }).catch(() => {});

  return {
    status: 200,
    body: {
      ok: true,
      asked: asked.length,
      produced: produced.length,
      ideas: moments,
      /*
       * Named, because 0 of 5 and 5 of 5 are both plausible outcomes of a real week and only one of
       * them is a problem. Set 2's five have been asked 14 times and produced nothing, all of it
       * through the deleted Telegram flow where an answer was a one-line text with no follow-up.
       */
      recorded: unknown.length === 0
        ? "Every question asked is recorded against the bank."
        : `Recorded, except ${unknown.length} key(s) not in the bank: ${unknown.join(", ")}. ` +
          `Those were asked but cannot be credited, so the bank's counts understate this sweep.`,
      next:
        moments.length === 0
          ? "Nothing came out of it, which is a real outcome for a quiet week and not a failure."
          : "Read him back what came out, by name, and let him pick one to interview.",
    },
  };
}

/** A list of non-empty strings, from whatever JSON arrived. */
function asStringList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => String(x ?? "").trim()).filter(Boolean))];
}

/** A list of positive integers, from whatever JSON arrived. */
function asNumberList(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))];
}
