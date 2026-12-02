/**
 * Everything about how Josh sounds, in one answer.
 *
 * WHY THIS IS NOT JUST get_library
 *
 * "How does he write?" currently needs three sources and, worse, knowledge of which parts of each
 * one transfer:
 *
 *   the library's voice_guide   — how he builds a thought. Transfers.
 *   voiceprint.json             — measured, but from SPEECH. The lexicon transfers; the rhythm
 *                                 explicitly does not, and the file says so.
 *   the sentinel measurements   — the measured corpus, which is where a rhythm target comes
 *                                 from, and which are STRUCTURE ONLY (8.3).
 *
 * A writer who fetches all three and does not know that split will use his spoken sentence length
 * as a target for his written one. That is a confident, precise, completely wrong instruction, and
 * it is the easiest mistake available here.
 *
 * So this assembles them and states the split as part of the answer.
 *
 * WHAT IT IS NOT
 *
 * Not a drafting brief. It carries no moment and no material, and nothing here may become a claim —
 * 9.4 has no exception for the voice guide, and the claim ledger only accepts spans from the idea
 * bank entry. This says how to sound. get_drafting_brief says what may be said.
 */

import { z } from "zod";

import { renderLibrary } from "../../supabase/functions/_shared/views.ts";
// The ninth gate check's own target function. Imported rather than reimplemented so the number a
// draft is written to and the number it is judged against cannot differ.
import { writerShapeTargets } from "../../supabase/functions/_shared/shape.ts";
import { splitModes } from "../../supabase/functions/_shared/library-spans.ts";
import { FUNCTION_WORDS } from "../../scripts/lib/stopwords.mjs";
import { shapedWriterRows } from "../shape-rows.mjs";
// The clean handle-to-name map. The scrape's own author_name carries whatever the writer has in
// their profile — outboundphd's is stored as "🦾Eric Nowoslawski", and it reached a drafting brief
// as "BUILD THIS ONE IN 🦾ERIC NOWOSLAWSKI'S SHAPE." through .toUpperCase().
import { REFERENCE_WRITERS, WRITER_CHOICES } from "../writers.mjs";
import voiceprint from "../../data/josh/law/voiceprint.json" with { type: "json" };
import sentinels from "../../data/josh/sentinels/latest.json" with { type: "json" };
/*
 * The hook patterns, derived by scripts/build-hook-patterns.mjs and imported the same way the
 * sentinel measurements are — a file read, no database call. Structure only: the script refuses to
 * write if any post's text reaches it, so nothing here can be quoted into a draft.
 */
import hooks from "../../data/josh/hooks/latest.json" with { type: "json" };
// The first line of a draft, spelled once. Shared with the own-words check so the two cannot
// disagree about what an opening is.
import { firstLine } from "../self-echo.mjs";
import law from "../../data/josh/law/law.json" with { type: "json" };

/** The four whose structure matches what his own rules describe. See resources.mjs for why. */

/**
 * The spread of habitual post length across the writers, as a phrase.
 *
 * It was written out as "53 to 408 words" in three tool descriptions. The 5 October refresh moved the
 * top of that range to 422 and all three went quietly stale, which is the failure the measurements
 * exist to prevent. Derived here, once.
 */
export function medianWordRange(rows) {
  const xs = (rows ?? []).map((r) => r.median_words).filter((n) => typeof n === "number");
  if (xs.length === 0) return null;
  return { low: Math.min(...xs), high: Math.max(...xs) };
}

/*
 * Derived, for the reasons spelled out at the matching set in `tools/measure.mjs`: the hardcoded
 * copy said "the other three are the cut" when there are four, and cited a passage in the
 * reference_posts section that the 20 October refresh had already deleted.
 *
 * Two copies of a judgement is how they come to disagree, so both now read the same function.
 */
const SCENE = new Set(splitModes(sentinels.report ?? []).scene.map((r) => r.handle));

/** The display name, from the handle map rather than from the scrape. Never emoji. */
export const writerName = (handle) =>
  REFERENCE_WRITERS.find((w) => w.handle === handle)?.name ?? handle;

/**
 * ONE WRITER'S MEASURED FIGURES, OR A REFUSAL — added 28 October.
 *
 * WHY A TOOL NEEDS THIS AT ALL
 *
 * `measure_draft` and `compare_to_references` both judged every draft against the same four-writer
 * default, with no way to say which writer the draft was aimed at. Measured on 28 October: a draft
 * written for ryanscarlin (sd_median 14.9) scoring 9.8 was told "within their range (7.1–18.8)" —
 * 5.1 away from its actual target, and Carlin is not in that band at all. A false pass, and a false
 * pass is worse than a false fail because nothing prompts a second look.
 *
 * AND WIDENING THE BAND DOES NOT FIX IT. The band across all eight is also 7.1–18.8: every one of
 * the four cut writers (10.9, 10.6, 13.9, 14.9) falls inside the scene four's range. Only the named
 * writer's own figure catches it, which is why this returns the figure and not a verdict.
 *
 * REFUSES RATHER THAN DEGRADES, on the same two grounds as writerShapeBlock: an unknown handle is
 * never answered with the corpus by way of a silent fallback, and a writer whose shape rests on too
 * few readable posts gets no target at all. Both said out loud.
 */
export function writerTarget(handle) {
  const row = (sentinels.report ?? []).find((r) => r.handle === handle);
  if (!row) {
    return {
      handle,
      refused: `Nothing measured for "${handle}". The measured writers are: ` +
        `${(sentinels.report ?? []).map((r) => r.handle).join(", ")}.`,
    };
  }

  const name = writerName(handle);
  const basis = row.shape_basis ?? 0;
  const measured = row.posts_measured ?? 0;

  /*
   * The same threshold writerShapeBlock refuses on — under 12 readable posts, or under 60% of the
   * writer's corpus. Repeated here because this path reads latest.json directly and so bypasses
   * that refusal entirely; a tool that reads the stored report instead of the database would
   * otherwise hand out a confident median off eight posts where the brief would not.
   *
   * It fires for none of the eight today (the thinnest is outboundphd at 232 of 250). That is the
   * honest reason this is safe, and also why it must stay.
   */
  if (basis < 12 || (measured > 0 && basis / measured < 0.6)) {
    return {
      handle,
      name,
      refused: `${basis} of ${measured} of ${name}'s measured posts can be read for shape, which ` +
        "is not enough to call any of it a habit of theirs. No per-writer target was given. Read " +
        "the posts themselves with get_reference_posts.",
    };
  }

  return {
    handle,
    name,
    group: SCENE.has(handle) ? "scene" : "cut",
    sd: row.sd_median,
    words: row.median_words,
    above_fold_words: row.above_fold_words_median,
    opening_words: row.opening_words_median,
    paragraphs: row.paragraphs_median,
    opening_shapes: row.opening_shapes ?? [],
    close_shapes: row.close_shapes ?? [],
    list_rate: row.list_rate,
    basis: `Measured across ${measured} posts, ${basis} of them readable for shape` +
      `${row.window ? `, ${row.window.from} to ${row.window.to}` : ""}.`,
  };
}

/** The low and high of one measured column across the whole corpus. Context, never a verdict. */
export function corpusBand(key) {
  const xs = (sentinels.report ?? [])
    .map((r) => r[key])
    .filter((n) => typeof n === "number")
    .sort((a, b) => a - b);
  return xs.length ? { low: xs[0], high: xs[xs.length - 1] } : null;
}

/** Read once at load, from the measurements themselves, so no description can go stale on its own. */
const RANGE = medianWordRange(sentinels.report) ?? { low: 0, high: 0 };

/**
 * How many posts the measurements rest on, read from the measurements.
 *
 * "59 measured posts" was written out in four descriptions here and five more across measure.mjs and
 * resources.mjs. It was true on 8 September. The 5 October refresh made it 112 and every one of those
 * strings kept saying 59 — the same drift `RANGE` exists to prevent, in the field next to it.
 */
const MEASURED = sentinels.posts ?? (sentinels.report ?? []).reduce((n, r) => n + (r.posts_measured ?? 0), 0);
const WRITERS = (sentinels.report ?? []).length;

const wordsOf = (list) => (list ?? []).map((e) => String(e?.word ?? e));

export const voiceTools = [
  {
    name: "get_voice_brief",
    config: {
      title: "How Josh sounds, from every source at once",
      description:
        "The voice guide, the measured voiceprint and the reference-writer structure, assembled " +
        "with the one thing that is easy to get wrong made explicit: which measurements transfer " +
        "from speech to writing and which do not. Read this before writing or rewriting anything " +
        "in his voice. It carries no material and nothing in it may become a claim in a post.",
      inputSchema: {
        include_law: z.boolean().optional()
          .describe("Include the full voice.md law file as prose. Default false."),
      },
    },

    async handler(args, { db }) {
      const rows = await db.select("library_sections", {
        select: "key,title,body,sort_order",
        order: "sort_order.asc",
      });

      // The drafting view, because that is the one the writer is judged against — and it is the
      // view that contains voice_guide, banned_phrases and reference_posts together.
      //
      // The VIEW NAME, not VIEWS.drafting. renderLibrary does `new Set(VIEWS[view])` itself, so
      // passing the array gave it an undefined lookup, an empty wanted-set, and every section
      // silently blank — no error, just three empty strings where the voice guide should be.
      const { sections } = renderLibrary(rows, "drafting");

      /*
       * The peer list, filtered, and which of its entries the library has carved out.
       *
       * Computed here rather than inline in the return so the carve-out scan reads the same
       * `sections` the rest of the brief is built from — one read of the library, one answer.
       */
      const peerWords = wordsOf(voiceprint.contrast?.peer_words_he_avoids)
        .filter((w) => !FUNCTION_WORDS.has(w))
        .slice(0, 25);
      const allowedLines = String(sections.banned_phrases ?? "")
        .split("\n")
        .filter((l) => /^\s*-\s*(?:allowed|extends the)\b/i.test(l));
      /*
       * Matched as a WHOLE WORD, not as a substring.
       *
       * `includes` reported `ai` and `ads` as carved out, because "ai" sits inside "said" and "ads"
       * inside "leads" in the allowed lines. Three words claimed where one is true — a loose match
       * reporting more than it knows, which is the shape of defect this whole pass has been about.
       *
       * The trailing boundary is `(?![\w'’])` rather than `\b`, because `here's` ends in `s` and a
       * plain `\b` would also match the `here'` of a longer token; and the leading one excludes an
       * apostrophe so `here's` is not matched inside a word that ends with it.
       */
      const wholeWord = (w) =>
        new RegExp(`(?<![\\w'’])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w'’])`, "i");
      const carvedPeerWords = peerWords.filter((w) =>
        allowedLines.some((l) => wholeWord(w).test(l))
      );

      const sceneRows = (sentinels.report ?? []).filter((r) => SCENE.has(r.handle));
      const sds = sceneRows.map((r) => r.sd_median).sort((a, b) => a - b);

      return {
        transfers_from_speech: {
          what: "The lexicon and the surface habits.",
          signature_terms: wordsOf(voiceprint.contrast?.signature_terms).slice(0, 25),
          /*
           * FILTERED AT READ TIME, because the stored artefact still carries function words.
           *
           * `build-voiceprint.mjs`'s `contrast()` applies its stopword set to `signature_terms` and
           * to the spoken filler, and applied NOTHING to `peer_words_he_avoids` — that list is
           * purely rate-based (12+ occurrences in their corpus, and his rate under a third of
           * theirs), and function words pass that trivially because written register uses more
           * subordination and possessives than speech does. So the live list shows Josh `your`,
           * `by`, `who`, `every`, `last`, `same`, `down` and `before` as "words the reference
           * writers use far more than he does", which is true and useless.
           *
           * The filter is in the script now too, before its top-25 slice. But the artefact could
           * not be regenerated: the 59-post September corpus it was computed from is not on disk,
           * and the two scrapes that survive are different corpora, so a rebuild would SWAP the
           * comparison rather than filter the list. Read-time filtering is the honest half.
           *
           * One consequence worth stating rather than hiding: the stored list was already cut to 25
           * before any filter could run, so removing eight leaves SEVENTEEN. The missing slots are
           * real peer words that were ranked 26th and below and are not recoverable without a
           * regeneration. Seventeen true entries beat twenty-five with eight lies in them.
           *
           * `signature_terms` is deliberately NOT filtered with this set: `aitells.mjs`'s
           * EXEMPTIONS cite four of those terms as evidence and a test asserts the citation.
           */
          peer_words_he_avoids: peerWords,
          /*
           * Derived from the live section, not written here, so it dies with the rule.
           *
           * A peer word is a MEASUREMENT — these writers use it more than he does, which is true of
           * `here's`. But he added a carve-out to `banned_phrases` himself on 13 October allowing
           * `here's my system:` as a lead-in to a list, in his own words, and a drafter reading this
           * list without that caveat would avoid the exact construction he asked for.
           *
           * So any peer word that appears on an "Allowed" line of the live banned-phrases section is
           * named here. If he withdraws the carve-out, the sentence disappears on the next read with
           * no deploy — which is the same discipline `prefile.mjs` states for itself: this can only
           * ever be NARROWER than the library, never broader.
           *
           * `measure_draft` suppresses the flag outright, but only when the body earns it — every
           * occurrence inside the allowed phrase. That needs a body. This tool has none, so it
           * states the caveat instead of acting on it.
           */
          ...(carvedPeerWords.length > 0 && {
            peer_words_with_a_carve_out: carvedPeerWords,
            peer_words_caveat:
              `${carvedPeerWords.join(", ")} appears above as a peer word, and that measurement is ` +
              `real — but the banned-phrases section carries a carve-out he wrote allowing a ` +
              `specific construction using it. Read that section before avoiding it. A peer word is ` +
              `a count, not a rule, and only he changes the rules (12.10).`,
          }),
          em_dashes: voiceprint.surface?.em_dashes,
          i_vs_we: voiceprint.register?.i_vs_we,
          note: "He speaks as himself, not for a company. Em dashes are zero across 11,022 words " +
            "and the banned-phrases section calls them an AI tell.",
        },

        does_not_transfer: {
          what: "The rhythm figures. All of them.",
          spoken_sentence_sd: voiceprint.rhythm?.sentence_words_sd,
          why: "Spoken sentences run shorter and hedge more than written ones for everybody. The " +
            "voiceprint says outright that its rhythm is a baseline for his thinking, not a " +
            "target for his posts. Using his spoken sd as a target is the easiest mistake here.",
          use_instead: {
            // Backticks. This was a double-quoted string, so every caller of get_voice_brief was
            // handed the literal text "${MEASURED} measured posts by the ${WRITERS} writers he
            // chose" — the one field whose whole job was to carry the current numbers, emitting
            // neither. The comment above these constants exists specifically to stop them going
            // stale, and the field it was protecting had never once interpolated.
            source: `${MEASURED} measured posts by the ${WRITERS} writers he chose`,
            scene_writers_sd: Object.fromEntries(sceneRows.map((r) => [r.handle, r.sd_median])),
            range: sds.length ? `${sds[0]}–${sds[sds.length - 1]}` : null,
          },
        },

        // Spoken filler is listed BECAUSE a writer who has read the transcripts will be tempted to
        // reproduce it as authenticity. It scores highest of everything on the raw contrast and
        // belongs in none of it.
        never_reproduce: {
          spoken_filler: wordsOf(voiceprint.contrast?.spoken_filler).slice(0, 15),
          why: "These score highest of all on the contrast against the reference writers, and not " +
            "one of them belongs in a post. Written filler does not read as authentic; it reads " +
            "as padding, and imitating his disfluencies fails the master test by sounding like a " +
            "transcript rather than like him.",
        },

        structure: {
          he_writes_in: "the scene — a longer opening that gives real information before the " +
            "reader has to commit",
          not: "the cut — a very short opener with the substance below the fold and heavy lists",
          closest_match: "outboundphd (Eric Nowoslawski): long, prose rather than bullets, opens " +
            "on a specific number, closes soft. That is his formatting section already being " +
            "executed by somebody.",
          caution: "Matt Barker is not a peer reference. He is where these rules came from, so " +
            "his cadence is the most likely to leak — be suspicious of a draft that starts " +
            "sounding like him.",
          length: `Their medians run ${RANGE.low} to ${RANGE.high} words and all of it works. No ` +
            "target length goes near a draft.",
        },

        // The live sections, so an edit Josh makes reaches this the same way it reaches the drafter.
        from_the_library: {
          voice_guide: sections.voice_guide || "(not filled in)",
          banned_phrases: sections.banned_phrases || "(not filled in)",
          formatting: sections.formatting || "(not filled in)",
        },

        ...(args.include_law ? { law_voice_md: (law.files ?? {})["voice.md"] ?? null } : {}),

        two_sources_that_may_disagree:
          "The law set (law:// resources) is for a person thinking about how he writes. The " +
          "library is what the gate enforces. Where they contradict each other on something that " +
          "matters, say so rather than picking one — that divergence is the most interesting " +
          "thing you could report.",

        next: "This says how to sound. It says nothing about what may be said: every factual " +
          "claim still traces to the idea bank entry, with no exception for anything here.",
      };
    },
  },

  {
    name: "compare_to_references",
    config: {
      title: "Which reference writer's shape this draft resembles",
      description:
        `Places a draft against the ${MEASURED} measured posts on the dimensions that separate the two ` +
        "structural modes: opening length, how much sits above the fold, paragraph count, list " +
        "use and sentence variation. Answers 'am I writing in the shape Josh's own rules point " +
        "at, or the one that would fight them?'. Structure only — no words are compared, because " +
        "none are held (8.3). " +
        "Pass writer_handle when the draft was written for one named writer: it then reports the " +
        "distance to THAT writer's measured shape as well as the ranking, because a draft aimed at " +
        "one of the eight is not trying to land in the default neighbourhood.",
      inputSchema: {
        body: z.string().min(1).describe("The draft to place"),
        writer_handle: z.string().optional().describe(
          `The writer this draft was written for, if any: ${WRITER_CHOICES}. Omit when the draft ` +
            "was not aimed at anyone in particular.",
        ),
      },
    },

    async handler(args) {
      const { measurePost } = await import("../../scripts/lib/prose.mjs");
      const m = measurePost(args.body);

      /*
       * THE BRIEF SAID WHICH WRITER, AND THIS TOOL HAD NOWHERE TO PUT IT — fixed 28 October.
       *
       * The verdict keyed on `nearest.mode` and nothing else. Measured on one moment, same
       * material, with ryanscarlin in the brief: the draft that MISSED Carlin by four places
       * (nearest Barker, 0.71) was told "that is the right neighbourhood", and the draft that hit
       * Carlin first (0.94) was told "this shape would fight them". The grading was against the
       * default the brief had explicitly overridden — the drafting brief says in as many words
       * that "where the two disagree about structure, the measured shape wins for this post".
       *
       * An unknown handle refuses rather than quietly falling back to the default reading, which
       * is the behaviour writerShapeBlock already has and the one a caller can act on.
       */
      const target = args.writer_handle ? writerTarget(args.writer_handle) : null;
      if (target?.refused) return { refused: target.refused, handle: target.handle };

      // Distance on the four dimensions that actually separate the cut from the scene. Scaled by
      // each dimension's own spread so paragraph count does not drown out list rate.
      const dims = [
        ["opening_words_median", m.opening_words],
        ["above_fold_words_median", m.above_fold_words],
        ["paragraphs_median", m.paragraphs],
        ["sd_median", m.sentence_words_sd],
      ];

      const spread = {};
      for (const [key] of dims) {
        const values = (sentinels.report ?? []).map((r) => r[key]).filter((n) => typeof n === "number");
        spread[key] = Math.max(1, Math.max(...values) - Math.min(...values));
      }

      const scored = (sentinels.report ?? []).map((r) => {
        let distance = 0;
        for (const [key, mine] of dims) {
          if (typeof r[key] !== "number") continue;
          distance += Math.abs(r[key] - mine) / spread[key];
        }
        return {
          handle: r.handle,
          // writerName, not r.name: the stored name for outboundphd is "🦾Eric Nowoslawski".
          name: writerName(r.handle),
          mode: SCENE.has(r.handle) ? "scene" : "cut",
          distance: +distance.toFixed(2),
        };
      }).sort((a, b) => a.distance - b.distance);

      const nearest = scored[0];

      /*
       * DISTANCE TO THE WRITER THAT WAS ASKED FOR. Four differences and no verdict.
       *
       * Every number here is "yours, theirs, and the gap", because the only honest answer to "am I
       * writing like Carlin" is the four gaps. Deliberately NOT scored into a pass: this tool
       * reports where a draft sits, and the sentence that said "the right neighbourhood" is
       * exactly the pass/fail word that produced the false pass.
       */
      const against = target
        ? {
          handle: target.handle,
          name: target.name,
          their_mode: target.group,
          rank: scored.findIndex((s) => s.handle === target.handle) + 1,
          of: scored.length,
          distance: scored.find((s) => s.handle === target.handle)?.distance ?? null,
          dimensions: [
            ["sentence_words_sd", m.sentence_words_sd, target.sd],
            ["above_fold_words", m.above_fold_words, target.above_fold_words],
            ["paragraphs", m.paragraphs, target.paragraphs],
            ["opening_words", m.opening_words, target.opening_words],
          ].map(([what, yours, theirs]) => ({
            what,
            yours,
            their_median: theirs,
            gap: typeof theirs === "number" && typeof yours === "number"
              ? +(yours - theirs).toFixed(1)
              : null,
          })),
          their_commonest_opening: target.opening_shapes[0]?.[0] ?? null,
          your_opening: m.opening_shape,
          /*
           * The opening bucket against their own tally, which latest.json already carries, so no
           * database call is needed to say whether the move a draft makes is one this writer
           * makes. openingShape() in prose.mjs produced both sides, so the buckets are the same
           * seven and the comparison is like for like.
           */
          your_opening_in_their_posts: (() => {
            const i = target.opening_shapes.findIndex(([shape]) => shape === m.opening_shape);
            if (i === -1) {
              return `${m.opening_shape} does not appear in ${target.name}'s measured openings ` +
                "at all";
            }
            const [, n] = target.opening_shapes[i];
            const all = target.opening_shapes.reduce((t, [, c]) => t + c, 0);
            return `${m.opening_shape} is their #${i + 1} opening — ${n} of ${all} posts`;
          })(),
          basis: target.basis,
        }
        : null;

      return {
        ...(against && { against_the_writer_asked_for: against }),

        yours: {
          words: m.words,
          opening_words: m.opening_words,
          above_fold_words: m.above_fold_words,
          paragraphs: m.paragraphs,
          uses_list: m.uses_list,
          sentence_words_sd: m.sentence_words_sd,
        },

        nearest,
        ranked: scored,

        /*
         * TWO READINGS, AND WHICH ONE APPLIES IS DECIDED BY WHETHER A WRITER WAS NAMED.
         *
         * The scene/cut reading is correct when nobody was named: the default IS the scene, and a
         * draft drifting into the cut mode by accident is worth saying so about. It is wrong the
         * moment a writer has been asked for, because then the measured shape is the target and
         * the default is the thing being overridden — and four of the eight are cut writers, so
         * the old reading told a draft aimed at one of them that it was fighting Josh's rules for
         * hitting exactly what the brief asked it to hit.
         */
        reading: against
          ? `Aimed at ${against.name}, and ${against.rank === 1
            ? `nearest to them of the ${against.of}`
            : `${against.rank}th of ${against.of} — nearest is ${nearest.name}`}` +
            `. The four gaps are under against_the_writer_asked_for, and they are the answer: ` +
            `${against.dimensions
              .filter((d) => d.gap !== null)
              .map((d) => `${d.what} ${d.yours} against their ${d.their_median}`)
              .join(", ")}. ` +
            (against.their_mode === "cut"
              ? `${against.name} writes in the cut mode rather than the scene, which is what was ` +
                "asked for here, so the default shape is not the standard for this draft. The " +
                "drafting brief says the measured shape wins where the two disagree."
              : `${against.name} writes in the scene mode, the same one the default describes.`)
          : nearest.mode === "scene"
          ? `Closest to ${nearest.name}, who writes in the scene mode Josh's own rules point at. ` +
            `That is the right neighbourhood. No writer was named, so this is measured against the ` +
            `default and nothing else.`
          : `Closest to ${nearest.name}, who writes in the CUT mode — a very short opener with ` +
            `the substance below the fold. Josh's rules point at the scene: a five-element hook ` +
            `with stakes, a time and a person. This shape would fight them. (No writer was named. ` +
            `If this draft was written for one of the four cut writers, say so with ` +
            `writer_handle and this reading does not apply.)`,

        caution: nearest.handle === "mattjbarker1"
          ? "And Matt Barker is where Josh's rules came from rather than a peer, so resembling " +
            "him is not evidence of Josh's voice. Be suspicious."
          : undefined,

        note: "Structure only. No words were compared with theirs, because none are held — the " +
          "derivation refuses to emit anything containing a run of their text (8.3).",
      };
    },
  },
];

/**
 * The reference measurements, as a TOOL rather than only a resource.
 *
 * sentinels://latest has existed since the resources were added, and a model cannot reach it. A
 * resource is something a PERSON browses and attaches; a tool is something a model decides to call.
 * So the measured shape of the writers Josh chose was visible to him and invisible to anything
 * doing the writing — which is the half that needed it.
 *
 * get_voice_brief and compare_to_references already expose fragments: four sd values, a ranked
 * distance. Neither returns the opening shapes, the close shapes, the above-fold lengths or the list
 * rates, which are the measurements that answer "how do these posts actually get in".
 */
/**
 * The posts themselves — what Josh asked for and could not get.
 *
 * He wrote: "I tried testing with Matt Barker and it returned nothing, and I can't get to the posts
 * through Claude Code." He was right to expect them. He chose these eight writers, he wants to study
 * how they build a post, and `get_sentinels` answered with medians.
 *
 * So this reads `reference_posts` (migration 0044) and hands back the text. What does NOT change is
 * the drafting path: `loadLibrary(db, "drafting")` and `"gate"` still receive measurements only, so a
 * draft is never written against another writer's sentences and the gate never judges against their
 * voice. That split is the whole protection now, and reference-split.test.ts holds it.
 */
export const referencePostTools = [
  {
    name: "get_reference_posts",
    config: {
      title: "Read the reference writers' actual posts",
      description:
        "The real posts by the writers Josh chose for their storytelling structure. Use it " +
        "whenever he wants to SEE how one of them writes: " +
        "\"show me Matt Barker's recent posts\", \"how does he open\", \"what did he post about " +
        "distillation\". Read them to him, quote them to him, discuss them. " +
        "What must never happen is their words reaching a draft of his: borrow the shape, never the " +
        "sentence. A post of Josh's that could have been Matt's fails the only test that matters.",
      inputSchema: {
        // Built from the canonical list rather than written out. This was hand-typed and had been
        // missing Tim Scheuer since Josh added him as the ninth on 5 November, so a session reading
        // its own tool description would have told him that writer was not available.
        handle: z.string().optional().describe(
          `One of: ${WRITER_CHOICES}. Omit for the newest across all of them.`,
        ),
        /*
         * The cap was 50 with nothing to page past it — the second half of what Josh reported on
         * 18 November: "get_reference_posts stops at 50 with no paging."
         *
         * 200 rather than unlimited, and the reason is one layer down: PostgREST truncates any
         * response at 1,000 rows regardless of what is asked for, silently. A tool that accepted
         * `limit: 5000` would return 1,000 and look like the whole corpus. `offset` is the honest
         * way past that, and the reply says whether more remain.
         */
        limit: z.number().int().min(1).max(200).optional().describe("Default 10, up to 200"),
        offset: z.number().int().min(0).optional().describe(
          "Skip this many first. With limit, this is how to page through more than one screenful.",
        ),
        since: z.string().optional().describe("ISO date, e.g. 2026-09-01"),
        search: z.string().optional().describe("Only posts containing this text"),
      },
    },

    async handler(args, { db }) {
      const query = {
        select: "activity_id,handle,author_name,url,posted_at,text,words,paragraphs," +
          "above_fold_words,opening_shape,close_shape,uses_list,has_line_breaks," +
          "reaction_count,comment_count",
        order: "posted_at.desc",
        limit: String(args.limit ?? 10),
      };
      if (args.offset) query.offset = String(args.offset);
      if (args.handle) query.handle = `eq.${args.handle}`;
      if (args.since) query.posted_at = `gte.${args.since}`;
      if (args.search) query.text = `ilike.*${args.search}*`;

      const posts = await db.select("reference_writer_posts", query);

      if (posts.length === 0) {
        /*
         * WHY THE HANDLE IS CHECKED AGAINST THE CANONICAL LIST AND NOT AGAINST A READBACK.
         *
         * Corrected 28 October. This read back `limit: "500"` rows with no order and no distinct to
         * work out which handles exist. The table holds ~1,900 rows served by the index on
         * (handle, posted_at desc), so 500 rows is adam-treboutat's 250 plus amangrowth's 250 and
         * nothing else. Every other handle therefore tested as absent, and the tool told callers
         * "Nothing stored for mattjbarker1" while holding 250 of his posts, then enumerated two of
         * the eight as the complete stored set. Two false statements in one sentence.
         *
         * It only fired when a handle was passed WITH a search or since that matched nothing, which
         * is why the drafting path never saw it — and why a session that did see it was told the
         * corpus was broken and pointed at a re-scrape it did not need.
         *
         * REFERENCE_WRITERS is the eight, as data, in process, free. An unknown handle is a typo
         * and a known handle with no matches is a filter that missed, and those get different
         * sentences now because they are different facts.
         */
        const canonical = new Set(REFERENCE_WRITERS.map((w) => w.handle));
        const unknownHandle = args.handle && !canonical.has(String(args.handle).toLowerCase());
        const narrowed = [args.search && `search "${args.search}"`, args.since && `since ${args.since}`]
          .filter(Boolean)
          .join(" and ");

        return {
          posts: [],
          note: unknownHandle
            ? `"${args.handle}" is not one of the eight. They are: ` +
              `${[...canonical].sort().join(", ")}.`
            : narrowed
            ? `Nothing matched ${narrowed}${args.handle ? ` for ${args.handle}` : ""}. ` +
              `That is the filter missing, not an empty corpus — drop it and the posts are there.`
            : "Nothing matched. Refresh with scripts/load-reference-posts.mjs after a scrape.",
        };
      }

      return {
        posts,
        how_to_use_these: {
          take: "The shape. How the first line earns the second, where the turn lands, what is held " +
            "back, how the close works. Say which post you are taking it from.",
          never: "Their words, their cadence, their phrasing — not quoted, not near-quoted, not " +
            "paraphrased into a draft. If a run of words from one of these could be recognised in " +
            "something of Josh's, it has been used wrongly.",
          matt_barker: "He is not a peer reference — he is where Josh's own rules came from. A draft " +
            "agreeing with him is not evidence of Josh's voice, and his cadence is the one most " +
            "likely to leak.",
          shape_caveat: "has_line_breaks false means the scrape returned the post as one line, so its " +
            "paragraph and above-fold figures are null rather than wrong. The words are intact.",
        },
      };
    },
  },

  {
    name: "analyse_reference_writer",
    config: {
      title: "How one reference writer builds a post",
      description:
        "A structural read of one writer from their stored posts: how long they run, how they open, " +
        "how they close, how often they use a list, how much sits above the fold, and how much they " +
        "vary sentence length. Use it when Josh asks what he should take from someone — especially " +
        "Matt Barker, whose frameworks he asked to lean most into. It also says what would break " +
        "Josh's own rules if copied, which is the part that matters.",
      inputSchema: { handle: z.string().describe("e.g. mattjbarker1") },
    },

    async handler(args, { db }) {
      return await writerShapeFor(db, args.handle);
    },
  },

  {
    name: "what_did_well",
    config: {
      title: "What has done well for a reference writer lately",
      description:
        "Their recent posts ranked against THEIR OWN usual, not against each other. Josh asked for " +
        "this on 18 November: \"add a way to ask what's done well for a writer lately, ranked " +
        "against their own usual.\" Follower counts across these accounts differ by two orders of " +
        "magnitude, so an un-normalised ranking just puts the biggest account's habits first — " +
        "every figure here is a multiple of that writer's own median post.\n\n" +
        "READ IT TO HIM; IT IS NOT A RULE AND MUST NOT BECOME ONE. Nothing in the gate sees a " +
        "reaction count. Migration 0004 is explicit about why: a system optimising freely against " +
        "LinkedIn engagement finds its way to engagement bait, because that is what the metric " +
        "rewards. This ranks a swipe file for a human to read and goes no further.",
      inputSchema: {
        handle: z.string().optional().describe(
          `One of: ${WRITER_CHOICES}. Omit for every writer that has counts stored.`,
        ),
        days: z.number().int().min(1).max(365).optional().describe(
          "How far back counts as 'lately'. Default 30.",
        ),
        limit: z.number().int().min(1).max(50).optional().describe("How many to return. Default 10."),
      },
    },

    async handler(args, { db }) {
      const days = args.days ?? 30;
      const since = new Date(Date.now() - days * 86_400_000).toISOString();

      /*
       * The baseline is the writer's WHOLE stored history, not the recent window.
       *
       * A median computed over the same posts being ranked would make roughly half of them
       * "above average" by construction, whatever happened. The comparison Josh asked for is
       * against their usual, and their usual is everything we hold.
       */
      const query = {
        /*
         * NO POST TEXT, and a guard caught the first version of this reaching for it.
         *
         * reference-split.test.ts asserts that exactly ONE select in this file asks for the
         * writers text, and its reason is worth keeping: "If a second place starts selecting from
         * this table... this is where it is noticed, because by then the symptom is a draft that
         * sounds like somebody else and the cause is three weeks old." This tool wanted each
         * posts first line beside its figure, which is pleasant and not worth a second door.
         *
         * The ranking says WHICH post. get_reference_posts is the one door that returns the words.
         */
        select: "handle,author_name,url,posted_at,words,has_line_breaks," +
          "reaction_count,comment_count",
        order: "posted_at.desc",
        limit: "1000",
        reaction_count: "not.is.null",
      };
      if (args.handle) query.handle = `eq.${args.handle}`;

      const rows = await db.select("reference_writer_posts", query);

      /*
       * THE HONEST ANSWER FIRST, BECAUSE FOR MOST OF THEM IT IS THE ONLY ONE.
       *
       * This tool exists because the counts are missing. Re-measured 2 December: of 2,239 stored
       * posts, 590 carry a count and 1,649 do not. mattjbarker1 (262/262) and
       * tim-scheuer-91b005237 (260/260) are complete from the October Apify run. Six writers that
       * had 0 or 1 on 18 November now sit between 8 and 16 — the console IS bringing counts in, at
       * about eight recent posts a run. ryanscarlin has 0 of 150: his batch failed on 23 November
       * and the rotation recorded the attempt rather than the outcome, so he was not retried.
       *
       * So the shape of the gap changed: it is no longer "the console cannot do this", it is "the
       * console cannot reach backwards". Say which, because they have different fixes.
       *
       * So an empty result here is not "nothing did well". Saying which it is, and what would fix
       * it, is the whole difference between this tool and a value nothing reads.
       */
      if (rows.length === 0) {
        const who = args.handle ? `"${args.handle}"` : "any reference writer";
        return {
          writer: args.handle ?? null,
          window_days: days,
          posts: [],
          why_empty:
            `No stored post for ${who} carries a reaction count, so there is nothing to rank. ` +
            `This is a gap in what was collected, NOT a finding that nothing performed. The ` +
            `console reads the public profile page, which shows about eight recent posts, so it ` +
            `fills counts going FORWARD and cannot reach a backlog however often it runs. Only an ` +
            `Apify run can, because that actor pages back years.`,
          what_would_fix_it:
            `For new posts: nothing — corpus-refresh collects on Monday and Thursday mornings and ` +
            `the counts arrive with them. run_worker with "corpus" does it now. For posts already ` +
            `stored without a count, an Apify-backed backfill from a laptop: APIFY_TOKEN is not in ` +
            `the vault, and the cloud path has never run. Note also that ranking needs 15 counted ` +
            `posts for a median, so a writer sitting at eight or ten will still not appear.`,
        };
      }

      const byHandle = new Map();
      for (const r of rows) {
        if (!byHandle.has(r.handle)) byHandle.set(r.handle, []);
        byHandle.get(r.handle).push(r);
      }

      const median = (ns) => {
        const s = ns.filter((n) => typeof n === "number").sort((a, b) => a - b);
        if (s.length === 0) return 0;
        const mid = Math.floor(s.length / 2);
        return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
      };

      const ranked = [];
      const thin = [];
      for (const [handle, posts] of byHandle) {
        /*
         * Fewer than 15 posts is not a median worth dividing by. The same floor the hook-pattern
         * build uses, and its reason: "a median of six posts is not one."
         */
        if (posts.length < 15) {
          thin.push({ handle, posts_with_counts: posts.length });
          continue;
        }
        const med = median(posts.map((p) => p.reaction_count));
        if (med <= 0) {
          thin.push({ handle, posts_with_counts: posts.length, why: "median is zero" });
          continue;
        }
        for (const p of posts.filter((p) => (p.posted_at ?? "") >= since)) {
          ranked.push({
            handle,
            author_name: p.author_name,
            posted_at: p.posted_at,
            url: p.url,
            reactions: p.reaction_count,
            comments: p.comment_count,
            // The figure Josh asked for: 1.00 is that writer's own median post.
            vs_their_own_median: Math.round((p.reaction_count / med) * 100) / 100,
            their_median: med,
            words: p.words,
          });
        }
      }

      ranked.sort((a, b) => b.vs_their_own_median - a.vs_their_own_median);

      return {
        writer: args.handle ?? null,
        window_days: days,
        means: "1.00 is that writer's own median post across everything stored for them. 2.00 is " +
          "twice their usual.",
        posts: ranked.slice(0, args.limit ?? 10),
        /*
         * THE REASON IS COMPUTED, NOT ASSERTED.
         *
         * The first version of this said "the newest stored post for most of these writers is
         * 19 October", which was true when it was written and false forty minutes later, when the
         * first corpus refresh brought the corpus up to 18 November. A date written into prose
         * beside data that moves is the defect this whole session has been clearing out, and it
         * reappeared here in the fix for it.
         *
         * It also blamed the wrong thing. A writer with counts on fewer than 15 posts is excluded
         * by the median floor, not by the window, and telling someone to widen the window would
         * never have helped them.
         */
        ...(ranked.length === 0 && {
          why_empty: (() => {
            const newest = rows
              .map((r) => r.posted_at)
              .filter(Boolean)
              .sort()
              .at(-1);
            if (thin.length > 0 && byHandle.size === thin.length) {
              return `Counts are stored, but every writer here has them on fewer than 15 posts, ` +
                `which is not a median worth ranking against. Widening the window will not help; ` +
                `the corpus needs more posts with counts on it. See not_ranked below.`;
            }
            return `Counts are stored, but nothing was published in the last ${days} days. The ` +
              `newest stored post is ${newest ? String(newest).slice(0, 10) : "not recorded"} — ` +
              `try a wider window.`;
          })(),
        }),
        ...(thin.length > 0 && {
          not_ranked: thin,
          not_ranked_means: "Too few posts with counts to have a median worth comparing against. " +
            "A median of six posts is not a median.",
        }),
        to_read_them: "This says WHICH posts, not what they say. get_reference_posts is the one " +
          "door that returns their words — pass the handle and a since date from the dates above. " +
          "Talk about how they are built; a run of their words in a draft of his fails 8.3 and the " +
          "only test that matters.",
        /*
         * Found by running this on 18 November, which is why it is here rather than left for a
         * session to discover live. Matt Barker's highest-performing stored post is 17.1 times his
         * own median, and it is "Andddddd we have a baby girl". Second and third are 5.3 and 4.3.
         *
         * So the top of this list is reliably personal news, and it tells Josh nothing about how to
         * build a B2B post. Proposal 25's evidence had already had to strip "announcements, job ads
         * and personal posts" by hand before it could measure anything structural. A ranking that
         * presents a birth announcement as the thing to learn from is worse than no ranking.
         */
        read_past_the_top_if_it_is_personal: "Engagement ranks personal news first and it is not a " +
          "lesson. The strongest post in this corpus is a baby announcement at 17 times its " +
          "author's median; a job move or a bereavement does the same. Skip those and look at the " +
          "best post that is actually about the work — that is the one with something to take.",
        not_a_rule: "Reported, never tuned against. No gate check sees a reaction count.",
      };
    },
  },
];

/**
 * The structural read of one writer, extracted so more than one caller can have it.
 *
 * It was the body of `analyse_reference_writer` and nothing else could reach it. On 26 October Josh
 * wrote: "I keep asking for a specific writer's shape, usually Matt Barker, and the draft uses the
 * default framework instead. This is the one place I'd call out a specific fix." The numbers he
 * wanted the drafter to aim at were computed here, behind a tool a drafter was never told to call.
 *
 * Still returns exactly what the tool returned. `writerShapeBlock` below turns it into the handful
 * of lines a drafting brief can carry.
 */
export async function writerShapeFor(db, handle) {
      const posts = await db.select("reference_writer_posts", {
        select: "posted_at,words,paragraphs,above_fold_words,opening_words,opening_shape," +
          "close_shape,uses_list,sentence_words_sd,has_line_breaks,reaction_count",
        handle: `eq.${handle}`,
        order: "posted_at.desc",
        /*
         * 200 was above every writer's count until 20 October, when the Apify backend first ran and
         * each of the eight landed at 250. Newest-first, so it would have dropped the oldest fifth
         * and reported the rest as the writer's habits without saying a word. posts_read below is
         * the honest number either way.
         */
        limit: "1000",
      });

      if (posts.length === 0) {
        return { handle: handle, note: `Nothing stored for "${handle}".` };
      }

      // Shape figures come only from posts that kept their line breaks. Averaging in a post that
      // arrived as one line would report the scraper as a habit of the writer.
      const shaped = posts.filter((p) => p.has_line_breaks);
      const med = (xs) => {
        const s = xs.filter((n) => typeof n === "number").sort((a, b) => a - b);
        if (s.length === 0) return null;
        const m = Math.floor(s.length / 2);
        return +(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(1);
      };
      const tally = (xs) =>
        Object.entries(xs.filter(Boolean).reduce((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {}))
          .sort((a, b) => b[1] - a[1]);

      const dates = posts.map((p) => p.posted_at).filter(Boolean).sort();

      /*
       * SAY WHAT THE SHAPE FIGURES REST ON, EVERY TIME.
       *
       * `shape_basis` was a bare number next to `posts_read`, and a reader could take
       * "median_paragraphs: 5" as a fact about the writer when it came from eight posts out of
       * nineteen. The console strips line breaks from most of what it returns — measured at 70 of
       * 70 on 9 October, and again on a fresh scrape on the 13th — and paragraphs, above-the-fold
       * and opening and closing shape are all counted from line breaks. So between a third and a
       * half of every writer's stored posts can say nothing about structure.
       *
       * This matters most for the one writer Josh asked to lean hardest into. A confident shape
       * read from eight posts, presented as a read of the writer, is the kind of quiet overclaim
       * this system exists to refuse.
       */
      const thin = shaped.length < 12 || shaped.length / posts.length < 0.6;

      return {
        handle: handle,
        posts_read: posts.length,
        shape_basis: {
          posts: shaped.length,
          of: posts.length,
          means: "Every figure under getting_in, getting_out and body is measured from these " +
            `${shaped.length} post(s) only. The rest arrived from the scraper with their line ` +
            "breaks stripped, and structure is counted from line breaks.",
          ...(thin && {
            caution: `Thin. ${shaped.length} of ${posts.length} is not enough to call this the ` +
              "writer's habit. Treat these as indicative, say so if you quote them to Josh, and " +
              "read the posts themselves with get_reference_posts rather than relying on the " +
              "numbers.",
          }),
        },
        window: dates.length ? { from: dates[0].slice(0, 10), to: dates.at(-1).slice(0, 10) } : null,
        length: { median_words: med(posts.map((p) => p.words)) },
        rhythm: { median_sentence_sd: med(posts.map((p) => Number(p.sentence_words_sd))) },
        getting_in: {
          median_opening_words: med(shaped.map((p) => p.opening_words)),
          median_words_above_fold: med(shaped.map((p) => p.above_fold_words)),
          opening_shapes: tally(shaped.map((p) => p.opening_shape)),
        },
        getting_out: { close_shapes: tally(shaped.map((p) => p.close_shape)) },
        body: {
          median_paragraphs: med(shaped.map((p) => p.paragraphs)),
          list_rate: shaped.length
            ? +(shaped.filter((p) => p.uses_list).length / shaped.length).toFixed(2)
            : null,
        },
        next: "get_reference_posts with this handle to read them. Take the shape and name which post " +
          "it came from; never the words.",
        if_this_is_matt_barker: handle === "mattjbarker1"
          ? {
            transfers: [
              "Open on someone else's situation with their number in it — it anonymises, which " +
                "suits material Josh cannot name.",
              "Anchor the point to something mundane and specific: a weekday, an errand.",
              "One mechanism per post. List it only when the point IS a process.",
              "Name the audience once, in the middle, where a reader who stayed is deciding.",
            ],
            /*
             * ONE, not two. The second used to be "he closes on an ask in nearly every post", read
             * off six of his posts on 5 October whose line breaks the scrape had stripped. Measured
             * across 241 he closes on an ask 9% of the time — less than the other seven at 17% and
             * less than the 20% Josh's own rule allows. The six showed his postscript habit, which
             * is one post in five and which no other writer here comes near.
             */
            does_not_transfer: [
              "His turn renames the reader's problem — state it, deny it, substitute another. That " +
                "is the exact construction Josh's banned-phrases section forbids, and the most " +
                "recognisable AI cadence on LinkedIn. It is a reading of the construction rather " +
                "than a count — nothing measures it, so treat it as the judgement it is.",
            ],
            why_careful: "He is where Josh's rules came from, not a peer. His cadence is the most " +
              "likely to leak, and a draft that agrees with him proves nothing about Josh's voice.",
          }
          : undefined,
      };
}

/**
 * The same read, reduced to what a drafting brief can carry.
 *
 * WHY THE NUMBERS COME FROM writerShapeTargets AND NOT FROM THE READ ABOVE
 *
 * `paragraphs` and `above_fold_words` are handed to the drafter through the SAME function the ninth
 * gate check is handed them through (`shape.ts:writerShapeTargets`), filtered to one writer. So the
 * target a draft is written to and the target it is judged against are the same number, computed
 * once. A target the gate cannot see is advice, and advice is what Josh has been overruling by hand.
 *
 * WHAT IT WILL NOT DO
 *
 * Carry a single word of their prose. Everything here is a count or a median, which is what keeps
 * `reference-split.test.ts` true and 8.3 mechanical rather than aspirational.
 *
 * And it will not hand back a target without its exclusions — see the note on `excludes`.
 */
export async function writerShapeBlock(db, handle) {
  const read = await writerShapeFor(db, handle);
  if (read.note) return { handle, refused: read.note };

  /*
   * THE NAME COMES FROM THE HANDLE MAP, NOT FROM THE SCRAPE — 28 October.
   *
   * This read `name` off the stored report, where outboundphd is "🦾Eric Nowoslawski" because that
   * is what his profile says. The brief renders it through .toUpperCase(), so a drafter was handed
   * "BUILD THIS ONE IN 🦾ERIC NOWOSLAWSKI'S SHAPE." writers.mjs carries the clean name once.
   */
  const name = writerName(handle);

  /*
   * REFUSE RATHER THAN DEGRADE.
   *
   * `thin` is already computed above: under 12 measurable posts, or under 60% of the writer's
   * corpus. A confident median off eight posts, handed to a drafter as "this is what he does", is
   * the quiet overclaim the caution in writerShapeFor exists to flag — and a caution a model reads
   * past is not a safeguard. So there is no target at all, and the reason is said out loud.
   *
   * For mattjbarker1 this never fires: 241 of 250. That is the honest reason this is safe to ship,
   * and it is also why it must stay — the seven others are not all in that position.
   */
  if (read.shape_basis?.caution) {
    return {
      handle,
      name,
      refused: `${read.shape_basis.posts} of ${read.shape_basis.of} of ${name}'s stored posts can ` +
        "be read for shape, which is not enough to call any of it a habit of theirs. No target " +
        "was given for this draft. Read their posts with get_reference_posts instead.",
    };
  }

  // The gate's own numbers, from the gate's own loader, for this writer and for the eight together.
  // Paged, because a single limit cannot reach past PostgREST's silent 1,000-row ceiling — see the
  // note in shape-rows.mjs. Asking for 2,000 here returned 1,000 and put Barker's median paragraphs
  // at 10.5 off 44 posts, against 13 off all 241.
  const rows = await shapedWriterRows(db);
  const mine = writerShapeTargets(rows.filter((r) => r.handle === handle));
  const all = writerShapeTargets(rows);
  const band = (xs) => (xs?.length ? `${Math.min(...xs)} to ${Math.max(...xs)}` : "not measured");
  const one = (xs) => (xs?.length ? String(xs[0]) : "not measured");

  const opens = read.getting_in?.opening_shapes ?? [];
  const closes = read.getting_out?.close_shapes ?? [];
  const basisPosts = read.shape_basis?.posts ?? 0;
  const pct = (n) => (basisPosts ? `${Math.round((100 * n) / basisPosts)}%` : "—");

  const lines = [];
  if (opens.length) {
    const [shape, n] = opens[0];
    lines.push(
      `HOW THEY GET IN: the commonest opening is ${shape.replace(/_/g, " ")} — ${n} of ` +
        `${basisPosts} posts (${pct(n)}). The next is ${opens[1]?.[0]?.replace(/_/g, " ") ?? "—"}.`,
    );
  }
  lines.push(
    `ABOVE THE FOLD: ${one(mine.aboveFold)} words, where the eight run ${band(all.aboveFold)}. ` +
      "That is the number the shape check will measure this draft against.",
  );
  /*
   * LINE ONE REACHES THIS PATH TOO — 2 November, corrected the same day.
   *
   * `lineOne()` was called only from `corpusShapeBlock`. But `brief.mjs` calls THIS function
   * whenever Josh names a writer, and naming a writer — Matt Barker more than anyone — is his
   * commonest ask. So the headline answer to "the hooks need to be stronger" was absent from the
   * most common drafting path, and nothing reported that it was absent.
   *
   * The data is corpus-level, so it is the same block here. It sits after this writer's own
   * opening line rather than replacing it: one says what THIS writer does, the other says how long
   * a first line runs across all eight, and a drafter aiming at one writer needs both.
   */
  lines.push(...lineOne());
  lines.push(
    `PARAGRAPHS: ${one(mine.paragraphs)}, where the eight run ${band(all.paragraphs)}.`,
  );
  /*
   * SENTENCE VARIATION, WHICH THIS BLOCK HANDED OVER EVERY NUMBER BUT.
   *
   * opening, fold, paragraphs, close, lists and length all travelled; sd did not. So the one
   * rhythm figure a drafter aims at never reached them from the brief, and it is the figure
   * measure_draft reports and the figure that separates the eight most sharply — 7.1 to 18.8, more
   * than a factor of two. It came only from analyse_reference_writer or get_sentinels, neither of
   * which the drafting path calls.
   *
   * Read from the stored report rather than from `rows`, because `shapedWriterRows` selects
   * handle, paragraphs and above_fold_words only — the sd is not in those rows at all, and adding
   * it to that query would change what the ninth gate check loads. Same measurements, one call
   * less, and the figure is the one get_sentinels returns.
   */
  const measuredSd = writerTarget(handle);
  if (typeof measuredSd.sd === "number") {
    const sdBand = corpusBand("sd_median");
    lines.push(
      `SENTENCE VARIATION: their median post has an sd of ${measuredSd.sd} words, where the eight ` +
        `run ${sdBand.low} to ${sdBand.high}. measure_draft reports this number for a draft, so it ` +
        "is the one to check against before the gate. It is a spread, not a length: a run of " +
        "same-sized sentences is what it catches.",
    );
  }
  /*
   * WHERE IT TURNS, which this block was missing while corpusShapeBlock carried it. Same discovery,
   * same 2 November check, opposite direction — see the note on SENTENCE VARIATION in the corpus
   * block. A drafter aiming at one writer needs the turn as much as one aiming at the band.
   */
  if (typeof hooks?.all_writers?.has_a_marked_turn_pct === "number") {
    lines.push(
      `WHERE IT TURNS: ${hooks.all_writers.has_a_marked_turn_pct}% of the corpus reverses on a ` +
        "marked turn — but, then, turns out, except, the problem. The rest have none, which is a " +
        "real shape and not a fault. If a draft reads flat, this is the first place to look: " +
        "nothing in it changes direction.",
    );
  }
  if (closes.length) {
    const [shape, n] = closes[0];
    lines.push(
      `HOW THEY LAND: most often ${shape.replace(/_/g, " ")} — ${n} of ${basisPosts} (${pct(n)}).`,
    );
  }
  if (typeof read.body?.list_rate === "number") {
    lines.push(
      `LISTS: ${Math.round(read.body.list_rate * 100)}% of these posts use one. A list is a ` +
        "choice made some of the time, not the default shape.",
    );
  }
  if (typeof read.length?.median_words === "number") {
    lines.push(`LENGTH: the median post here is ${read.length.median_words} words. Not a target.`);
  }

  /*
   * THE EXCLUSIONS TRAVEL WITH THE TARGET, IN THE SAME OBJECT.
   *
   * The failure mode is a refactor that keeps the shape and drops the thing the shape is not
   * allowed to include — which for Matt Barker is the one construction Josh's banned-phrases
   * section forbids outright. So this is never a separate optional field, and where a writer has no
   * exclusions recorded it says so rather than returning nothing, following shape.ts's "not
   * measured" rather than silence. A test asserts both halves.
   */
  const excludes = read.if_this_is_matt_barker?.does_not_transfer ?? [];

  return {
    handle,
    name,
    lines,
    excludes: excludes.length
      ? excludes
      : [`No exclusions are recorded for ${name}. That is not the same as "nothing to avoid" — it ` +
        "means nobody has read this writer structurally yet. The banned-phrases section still " +
        "applies in full."],
    basis: `Measured across ${basisPosts} of ${read.posts_read} stored posts of theirs — the ones ` +
      `that kept their line breaks${read.window ? `, ${read.window.from} to ${read.window.to}` : ""}.`,
  };
}

/**
 * The eight together, as a band — what "go look at the Sentinel accounts" actually asks for.
 *
 * WHY THIS IS NOT writerShapeBlock WITH A LOOP
 *
 * Twice in two days Josh asked for this and got the default framework, because the only thing the
 * brief could carry was ONE writer:
 *
 *   26 Oct — "go look at the Sentinel accounts to see how others who have done lists like this
 *             would write it"
 *   27 Oct — "what makes a good opening hook from the Sentinel accounts"
 *
 * Answering that with Matt Barker would be the wrong answer and the dangerous one. He is where
 * Josh's rules came from, his cadence is the likeliest to leak, and a draft that agrees with him
 * proves nothing (8.3). What he asked for is how EIGHT different writers handle a problem, which is
 * a range, not a voice — so this returns the band and says plainly that the middle of it is not a
 * target.
 *
 * It is the same loader and the same function the ninth gate check uses, unfiltered, so the number
 * the drafter aims at is the number the draft is measured against.
 */
/**
 * LINE ONE, from 2 November. The thing the brief has never carried.
 *
 * Josh, 30 October, looking at a draft the gate had passed: "the hooks need to be stronger… it's
 * too long… it almost gives away what the post is going to be about in the hook itself rather than
 * leaving people wanting to click more."
 *
 * The ninth check judged the first THREE lines together, so a long opening sentence followed by two
 * short ones measured the same as three even lines. `opening_words` had been stored on all 1,839
 * measurable posts since the loader was written and reached nothing.
 *
 * WHAT IS DELIBERATELY NOT HERE: a floor on the hooks section's three investment elements. The plan
 * this was built from asked for a minimum of two in every first line. Measured across the same
 * 1,839 posts, the writers Josh chose hit two or more 8.6% of the time — specificity 76.7%, stakes
 * 10.3%, emotion 2.7%. Requiring two would fail about nine in ten of the posts he picked as his own
 * references. The triad is good advice about what makes a reader care; it is not these writers'
 * measured habit, and a brief that stated it as a target would be inventing a standard and
 * attributing it to them.
 *
 * So the floor is length and withholding, which are measured, and the triad is reported as what it
 * is. Both figures come from data/josh/hooks/latest.json, re-derivable by script.
 */
function lineOne() {
  const aw = hooks?.all_writers;
  if (!aw?.line_one_words?.median) return [];
  // A shape with no median would render "colon setup undefined", and an empty list would leave the
  // sentence as "the medians are ." Today's file is complete; this is a guard, not a fix.
  const byShape = (hooks.shapes ?? [])
    .filter((s) =>
      s.posts >= 50 && s.shape !== "question" && typeof s.line_one_words?.median === "number"
    )
    .map((s) => `${s.shape.replace(/_/g, " ")} ${s.line_one_words.median}`)
    .join(", ");

  const out = [
    `LINE ONE IS ITS OWN MEASUREMENT: their first lines run a median ${aw.line_one_words.median} ` +
    `words, and nine in ten are under ${aw.line_one_words.p90}.` +
    (byShape ? ` By shape, the medians are ${byShape}.` : "") +
    " The hook check reads only the first line, and so should you when you have written it.",
  ];

  if (typeof aw.first_figure_after_line_one_pct === "number") {
    out.push(
      `WITHHOLD THE FINDING, NOT THE SUBJECT. In ${aw.first_figure_after_line_one_pct}% of their ` +
      "posts the first figure arrives after line one. That is the curiosity gap as his hooks " +
      "section defines it: investment first, then the cut. Naming the method while withholding the " +
      "finding passes the check; naming the finding in line one only passes if the post still owes " +
      "the reader why it is true.",
    );
  }

  if (typeof aw.two_or_more_investment_elements_pct === "number") {
    const c = aw.investment_components_pct ?? {};
    out.push(
      "HIS SECTION ASKS FOR SPECIFICITY, STAKES AND A REAL EMOTION IN THE OPENING, AND THESE EIGHT " +
      `DO NOT RELIABLY DO IT: specificity ${c.specificity}% of first lines, stakes ${c.stakes}%, ` +
      `emotion ${c.emotion}%, two or more together ${aw.two_or_more_investment_elements_pct}%. ` +
      "Reported so nobody builds a quota out of it. It is his advice about what makes a reader " +
      "care, not a measured habit of theirs, and a draft is not better for ticking two.",
    );
  }

  if (typeof aw.names_the_reader_pct === "number") {
    out.push(
      `NAMING WHO IT IS FOR is what his hooks section calls the highest-value tool available. They ` +
      `do it in ${aw.names_the_reader_pct}% of first lines — so it is a real move and not a ` +
      "default. Worth reaching for when the post is only for one kind of reader.",
    );
  }

  return out;
}

export async function corpusShapeBlock(db) {
  const rows = await shapedWriterRows(db);
  const all = writerShapeTargets(rows);
  const band = (xs) => (xs?.length ? `${Math.min(...xs)} to ${Math.max(...xs)}` : "not measured");

  if (!all.aboveFold?.length && !all.paragraphs?.length) {
    return {
      kind: "corpus",
      refused: "Nothing measurable is stored for any of the eight, so there is no band to aim at. " +
        "Read them with get_reference_posts instead.",
    };
  }

  const handles = new Set(rows.map((r) => r.handle));

  /*
   * HOW THEY GET IN, WHICH THIS BLOCK WAS BUILT TO ANSWER AND DID NOT CARRY.
   *
   * Josh's ask on 27 October, recorded in his own words a few lines down this file, was "what
   * makes a good opening hook from the Sentinel accounts". This is the block that answers a corpus
   * ask — and it returned fold width, paragraph count, and a line saying "what to take from them is
   * where the post gets in" without ever saying where they get in. The drafter was told to take the
   * opening from them and shown no opening.
   *
   * The distribution has existed the whole time, in the per-writer reports, and reached no brief.
   * `hook_opens_loop` fails 59% of drafts, the worst rate of the nine after claims_trace.
   *
   * READ FROM THE STORED REPORT, not from `rows`, for the same reason the sd figure is: the stored
   * report already holds the tally, so this needs no extra call.
   *
   * That paragraph used to end "widening that query would change what the ninth gate check loads",
   * which was the right caution and is no longer true of `opening_words`. It joined
   * SHAPE_ROWS_SELECT on 2 November, and `writerShapeTargets` collects it beside the original
   * joint guard rather than inside it — so a row with a null `opening_words` still counts toward
   * the paragraph and above-fold tallies exactly as it did before. The two bands every recorded
   * `shape` verdict rests on are unchanged, which is the only reason the widening was allowed.
   */
  const openTally = {};
  let openBasis = 0;
  for (const w of sentinels.report ?? []) {
    openBasis += w.shape_basis ?? 0;
    for (const [shape, n] of w.opening_shapes ?? []) openTally[shape] = (openTally[shape] ?? 0) + n;
  }
  const opens = Object.entries(openTally).sort((a, b) => b[1] - a[1]);
  const openPct = (n) => (openBasis ? `${Math.round((100 * n) / openBasis)}%` : "—");

  const gettingIn = opens.length
    ? [
      `HOW THEY GET IN: across ${openBasis} posts the openings run ` +
      `${opens.map(([s, n]) => `${s.replace(/_/g, " ")} ${openPct(n)}`).join(", ")}. ` +
      `Two of them carry most of it — ${opens[0][0].replace(/_/g, " ")} and ` +
      `${opens[1]?.[0]?.replace(/_/g, " ") ?? "—"} together are ` +
      `${openPct((opens[0][1] ?? 0) + (opens[1]?.[1] ?? 0))} of every post they write.`,
      "PICK ONE AND COMMIT TO IT. The distribution is what they do, not a quota — but a first line " +
      "that is none of these shapes is usually a topic announcement, which is the commonest way " +
      "this draft will fail the hook check. Question openings are in the data and are ruled out " +
      "for him: his hooks section forbids opening on one, and that rule is his.",
    ]
    : [];

  return {
    kind: "corpus",
    name: "the eight together",
    lines: [
      ...gettingIn,
      /*
       * Outside `gettingIn` from 2 November, the same day it went in.
       *
       * It was spread inside that array, which is `[]` unless the stored sentinel report happens to
       * carry an opening tally. So the line-one block — the headline answer to Josh's 30 October
       * complaint — was conditional on an unrelated artefact, and silently absent when it was empty.
       * It is corpus-level data and belongs on every corpus brief unconditionally.
       */
      ...lineOne(),
      `ABOVE THE FOLD: they run ${band(all.aboveFold)} words. That is the range the shape check ` +
        "will measure this draft against.",
      `PARAGRAPHS: they run ${band(all.paragraphs)}.`,
      /*
       * SENTENCE VARIATION, which this block was missing while writerShapeBlock carried it.
       *
       * Found 2 November by checking both blocks for the same two signals: the writer block had sd
       * and no turn, this one had the turn and no sd. So what a drafter was told about rhythm
       * depended on whether Josh happened to name a writer — two readers of one standard, which is
       * the defect this repository keeps finding.
       *
       * It matters because it is the figure that catches a flat draft. A sample post written on
       * 2 November passed every mechanical check and came back at sd 5.9, below all eight, and his
       * banned_phrases section calls uniform sentence length the strongest statistical signal of
       * generated text.
       */
      ...(() => {
        const sdBand = corpusBand("sd_median");
        return typeof sdBand?.low === "number"
          ? [
            `SENTENCE VARIATION: the eight run an sd of ${sdBand.low} to ${sdBand.high} words. ` +
            "measure_draft reports this for a draft, so it is the one to check before the gate. " +
            "It is a spread, not a length — a run of same-sized sentences is what it catches, and " +
            "the fix is one long sentence next to a short one rather than trimming a medium one.",
          ]
          : [];
      })(),
      "THE RANGE IS NOT A TARGET. It is eight writers who disagree with each other, and the " +
        "middle of it is nobody's habit. Land anywhere inside it deliberately; being outside it " +
        "is not automatically wrong, and the check is told so.",
      "WHAT TO TAKE FROM THEM is where the post gets in, where it turns and how it lands — not a " +
        "length. If you want one writer's habits rather than the range, that is a different ask " +
        "and it needs their name.",
      /*
       * WHERE IT TURNS, said rather than implied. The line above has promised "where it turns"
       * since it was written and no brief has ever carried a number for it. `turnAt` has been in
       * prose.mjs since 26 October and measure_draft reports it, but only after a draft exists —
       * which is the wrong end. Josh's word for the problem, 30 October, was that a post reads
       * flat.
       */
      ...(typeof hooks?.all_writers?.has_a_marked_turn_pct === "number"
        ? [
          `WHERE IT TURNS: ${hooks.all_writers.has_a_marked_turn_pct}% of their posts reverse on a ` +
          "marked turn — but, then, turns out, except, the problem. The rest have none, which is a " +
          "real shape and not a fault. It does mean that if a draft reads flat, this is the first " +
          "place to look: nothing in it changes direction.",
        ]
        : []),
      "THE SHAPE IS NOT THE SENTENCE. A number-claim opening means a first line built on a real " +
        "figure of his, not one of theirs reworded. The figure has to be in the moment, and the " +
        "words have to be yours.",
    ],
    excludes: [
      "Not one of their sentences. Every seven-word run of this draft is checked against every " +
        "stored post of all eight before it is filed, and a borrowed run is refused.",
      ...(handles.has("mattjbarker1")
        ? ["Matt Barker is in this set, and his turn that renames the reader's problem — state it, " +
          "deny it, substitute another — is the exact construction Josh's banned-phrases section " +
          "forbids. The range may be taken from him; that move may not."]
        : []),
    ],
    basis: `Measured across ${rows.length} posts by ${handles.size} of the eight — the ones that ` +
      "kept their line breaks.",
  };
}

export const sentinelTools = [
  {
    name: "get_hook_brief",
    config: {
      title: "What a first line has to do, measured",
      description:
        "Everything needed to WRITE an opening rather than judge one: how long first lines run by " +
        "shape, how much of the three visible lines the hook itself eats, how often the finding is " +
        "withheld past line one, and the openings Josh has already used so a new one does not " +
        "repeat them. Measurements only — no sentences from anybody's posts. Use it with the " +
        "josh-hook-lab skill when he wants options, and read the hooks library section alongside " +
        "it, because that section is the standard and this is only what the corpus does.",
      inputSchema: {
        moment_id: z.number().int().optional().describe(
          "Narrows the recent-openings list to everything EXCEPT this moment's own drafts, so a " +
            "redraft is not warned about repeating itself. Omit it and every recent opening is " +
            "returned.",
        ),
      },
    },
    /*
     * A TOOL RATHER THAN A FILE, and that is the whole reason it exists.
     *
     * Josh has never used a clone — every session he has run went through the hosted connector. A
     * skill that read data/josh/hooks/latest.json would work on this laptop and do nothing for
     * him, which is the shape of defect this repository keeps finding. The visual skills already
     * solve it the right way by fetching `visual_brand`, and this follows them.
     */
    handler: async (args, { db }) => {
      const aw = hooks?.all_writers ?? {};
      const recent = await (async () => {
        try {
          const rows = await db.select("drafts", {
            select: "id,moment_id,body",
            order: "id.desc",
            limit: "60",
          });
          return (rows ?? [])
            .filter((r) => !args.moment_id || Number(r.moment_id) !== Number(args.moment_id))
            .map((r) => firstLine(r.body))
            .filter(Boolean);
        } catch {
          return null; // advisory; a brief is not worth failing over a read
        }
      })();

      return {
        read_the_standard_first: {
          section: "hooks",
          how: 'get_library with key: "hooks"',
          why: "3,677 characters of his own rules, including the two nevers and the three ways a " +
            "curiosity gap fails. Everything below is what a corpus DOES; that section is what he " +
            "has decided. Where they disagree, he wins (12.10).",
        },
        line_one: {
          by_shape: (hooks?.shapes ?? []).map((s) => ({
            shape: s.shape,
            posts: s.posts,
            words: s.line_one_words,
            fold: s.fold,
            first_figure_after_line_one_pct: s.first_figure_arrives?.later ?? null,
            names_the_reader_pct: s.names_the_reader_pct,
          })),
          across_all: aw.line_one_words ?? null,
          /*
           * WHAT THE BIGGEST SHAPE IS ACTUALLY DOING, carried into the brief rather than left in
           * the artefact — which is where it sat for the first twenty minutes of its life.
           *
           * `statement` is over half the corpus and is the classifier's fallthrough, so a drafter
           * told "statement is the commonest opening" has been told nothing. These seven kinds came
           * from reading 478 of them. `assertion` is still the bulk of it and that is the finding:
           * most openings in this corpus are a claim about how the world works, which is the most
           * generic move available and the easiest one to write badly.
           */
          when_it_is_a_statement: aw.statement_is_really ?? null,
          /*
           * The second line, which his hooks section describes as a tool and nothing had measured.
           * "Two stacked gaps": line two refuses to answer line one.
           */
          line_two: aw.line_two ?? null,
        },
        /*
         * The measurement his complaint was actually about. "It's just a wall of text… there's
         * nothing here" — 30 October, reading his own post in a preview tool.
         */
        what_the_hook_costs_of_the_fold: aw.fold ?? null,
        reactions_by_fold_use: aw.reactions_by_fold_use ?? null,
        withholding: {
          first_figure_after_line_one_pct: aw.first_figure_after_line_one_pct ?? null,
          means:
            "The share of posts whose first digit arrives after line one. That is the curiosity " +
            "gap as his hooks section defines it: investment first, then the cut.",
        },
        /*
         * MODEL-WRITTEN OPENINGS, AND THE LABEL MATTERS.
         *
         * This reads the last 60 `drafts` rows, which are bodies the system wrote. It is a
         * repetition guard — do not open a post the way the last six opened — and it was called
         * "openings he has used", which reads as evidence of his taste. It is not. Renamed
         * 18 November, when Josh pointed out the system holds none of his own openings: "Of the
         * last 11 posts, I typed the surviving opening myself on 3, and on 3 more it came from my
         * idea or my edit. Those are the best examples you've got."
         */
        openings_already_written_for_him: recent === null
          ? { checked: false, why: "The read of earlier drafts failed, so nothing was compared." }
          : {
            checked: recent.length,
            lines: recent,
            means: "Openings the SYSTEM wrote, not his. Use them to avoid repeating one, never as " +
              "evidence of what he likes.",
          },

        /*
         * THE OPENINGS HE TYPED HIMSELF — the best examples there are, and nothing read them.
         *
         * Josh, 18 November: "Of the last 11 posts, I typed the surviving opening myself on 3, and
         * on 3 more it came from my idea or my edit. Those are the best examples you've got."
         *
         * He was right that they existed and right that nothing used them. `outcomes` stores the
         * body a draft was filed with and the body he approved, and `joshs_notes` already hands
         * both back as `before_text` and `after_text` — the drafting brief has used them since
         * 2 November to show what he changed. Nobody had ever taken the FIRST LINE of a pair and
         * noticed that when it differs, the one on the right is an opening he wrote.
         *
         * No new read, no new grant: the same RPC the drafting brief calls, asked a question nobody
         * had asked it. Weighed above everything else in this brief — the corpus figures are
         * strangers, and these are him.
         */
        openings_he_wrote_himself: await (async () => {
          try {
            const rows = await db.rpc("joshs_notes", { p_limit: 120 });
            const his = [];
            for (const r of rows ?? []) {
              const before = firstLine(r.before_text);
              const after = firstLine(r.after_text);
              // Only when he CHANGED it. An identical first line means he approved ours, which is
              // weaker evidence and is already covered by the block above.
              if (!after || after === before) continue;
              if (args.moment_id && Number(r.moment_id) === Number(args.moment_id)) continue;
              his.push({
                he_wrote: after,
                over: before || "(the draft had no first line)",
                on: r.moment_title ?? null,
                when: r.said_at ? String(r.said_at).slice(0, 10) : null,
              });
            }
            if (his.length === 0) {
              return {
                count: 0,
                means: "No post yet where he rewrote the opening and both versions were captured. " +
                  "That is a gap in the record, not evidence that he is happy with ours — the " +
                  "pairing needs record_post_verdict to have stored the body he approved.",
              };
            }
            return {
              count: his.length,
              weigh_these_highest: "These are openings JOSH TYPED, over one the system had written. " +
                "Everything else in this brief is what strangers do. Read the shape he reached for " +
                "and what he dropped to get there.",
              openings: his.slice(0, 12),
            };
          } catch (err) {
            return {
              count: false,
              why: `Could not read his approved bodies (${String(err).slice(0, 120)}). Not a ` +
                `finding that he has never rewritten an opening — nothing looked.`,
            };
          }
        })(),
        /*
         * WHAT HE HAS ACTUALLY PICKED, which is the only hook evidence here that is his.
         *
         * Everything else in this brief is what 3,261 other people's openings do. This is what
         * Josh chose when he was shown alternatives — and the rejected ones are the point, because
         * they are controls: same moment, same material, same minute.
         *
         * Empty until he uses the lab. Said so explicitly rather than returned as an empty array,
         * because "he has never been offered a choice" and "he has no preferences" are different
         * answers and only one of them is true today.
         */
        openings_he_has_chosen: await (async () => {
          try {
            const rows = await db.rpc("hook_choices", { p_limit: 40 });
            if (!rows?.length) {
              return {
                count: 0,
                means: "He has not been offered a set of candidate openings yet, so there is " +
                  "nothing here. This is not a finding about his taste — it is an empty record. " +
                  "Call record_hook_choice the next time he picks one.",
              };
            }
            return {
              count: rows.length,
              means: "What he picked, and what he turned down beside it. Evidence of taste, never " +
                "a rule — the hooks section is his (12.10). Weigh this above the corpus figures: " +
                "those are strangers, this is him.",
              choices: rows.map((r) => ({
                chose: r.chosen,
                over: Array.isArray(r.rejected) ? r.rejected : [],
                ...(r.why ? { his_reason: r.why } : {}),
              })),
            };
          } catch {
            return { count: null, why: "The read of his past choices failed. Not a pass." };
          }
        })(),
        corpora: hooks?.basis ?? null,
        /*
         * The error on the soft figures, carried with them. A detector that was reported at 2.9%
         * and found two of every nine was cut on 2 November; the one that survived ships its
         * recall and precision so nobody reads it as a count.
         */
        how_good_the_soft_measures_are: aw.investment_detector_accuracy ?? null,
        not_a_quota:
          "None of this is a target. The corpus says what these writers do; it cannot say what " +
          "this post needs. An investment-element floor was proposed on 2 November and the corpus " +
          "refused it — the writers carry both surviving elements in 6% of their openings.",
      };
    },
  },

  {
    name: "get_sentinels",
    config: {
      title: "The reference writers, measured",
      description:
        `Structural measurements of ${MEASURED} posts by the ${WRITERS} accounts Josh chose: median length, ` +
        "how much sits above the fold, opening and closing shapes, paragraph counts, list rate and " +
        "sentence-length variation. Use it to answer how a post should be SHAPED — where the turn " +
        "lands, how long the opening runs, whether a list belongs. " +
        "This tool returns MEASUREMENTS ONLY — no sentences. Use get_reference_posts when Josh " +
        "wants to read what they actually wrote. The split is deliberate: a drafting or gate brief " +
        "never contains another writer's words, because a gate that has read their posts starts " +
        "judging against their voice (8.3).",
      inputSchema: {
        group: z.enum(["scene", "cut", "all"]).optional().describe(
          "scene = the four whose structure matches Josh's own rules (prose, a scene before the " +
            "fold). cut = the three that do the opposite: very short openers, heavy lists, " +
            "everything below the fold. Default all.",
        ),
      },
    },

    async handler(args) {
      const group = args.group ?? "all";
      const rows = (sentinels.report ?? []).filter((r) =>
        group === "all" ? true : group === "scene" ? SCENE.has(r.handle) : !SCENE.has(r.handle)
      );

      return {
        measured_at: sentinels.measured_at ?? null,
        accounts: rows.length,
        posts: rows.reduce((n, r) => n + (r.posts_measured ?? 0), 0),
        writers: rows.map((r) => ({ ...r, group: SCENE.has(r.handle) ? "scene" : "cut" })),

        how_to_read_this: {
          structure_only:
            "8.3 — shapes, not sentences, in THIS tool. Nothing here may be quoted, near-quoted or " +
            "paraphrased into a draft: Josh's voice comes from the voice guide and nowhere else, " +
            "whatever he has read in the meantime. get_reference_posts returns the posts themselves " +
            "for him to study.",
          the_split:
            `The scene/cut split is derived from the corpus's own median above-fold figures, which ` +
            `divide the two modes with a clear gap rather than at a chosen threshold. ` +
            `measure_draft compares rhythm against the ${SCENE.size} scene writers only, because ` +
            `the other ${(sentinels.report ?? []).length - SCENE.size} are a different kind of ` +
            `post. Both counts are read off the measurement: this sentence said "the other three" ` +
            `until 28 October, by which time a fourth had joined them.`,
          not_a_target:
            `A range is what ${sentinels.report.length} people who all work happen to do. Their ` +
            `medians run from ${RANGE.low} to ${RANGE.high} words and every one of them works, so ` +
            "there is no correct length to hit.",
          shape_basis:
            "Where a writer's row carries shape_basis, the opening, close, paragraph, above-fold " +
            "and list figures rest on that many of their posts rather than all of them: a scrape " +
            "that loses the line breaks cannot be read for shape, and those posts are left out " +
            "instead of being counted as one long paragraph.",
        },
      };
    },
  },
];
