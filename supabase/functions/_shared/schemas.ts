/**
 * Structured output schemas. Enforced at the API layer via `output_config.format`, so a malformed
 * response is retried by the model rather than crashing a worker on JSON.parse.
 */

import { z } from "npm:zod@4";

/* ── Interview ─────────────────────────────────────────────────────────────── */

export const NextQuestionSchema = z.object({
  action: z
    .enum(["ask", "finish", "park"])
    .describe(
      "ask = put the next question to Josh. finish = enough material, stop and extract. " +
        "park = none of the three depths produced anything; there is no post here.",
    ),
  question: z.string().describe("The single question to ask. Empty unless action is 'ask'."),
  depth: z
    .enum(["none", "scene", "time_anchored", "earned_perspective"])
    .describe("Which depth this question is probing, or the depth reached if finishing."),
  is_pushback: z
    .boolean()
    .describe("True only if this re-asks a question Josh answered vaguely. Allowed at most once."),
  question_key: z
    .string()
    .describe(
      "If this question came from the prompt set, its key. Empty if you wrote a follow-up of your " +
        "own. Used to track which questions actually produce material (4.2.6).",
    ),
  encouragement: z
    .string()
    .describe(
      "Optional one-line note when Josh has just given something strong, so he learns what good " +
        "material feels like (5.12). Empty otherwise.",
    ),
  park_reason: z
    .string()
    .describe("Plain-language reason there is no post here. Empty unless action is 'park'."),
});

export const ExtractionSchema = z.object({
  the_moment: z.string().describe("What happened. Empty if he never gave you a moment."),
  the_detail: z.string().describe("The specific detail that makes it real. Empty if absent."),
  the_realisation: z.string().describe("What he worked out. Empty if absent."),
  the_lesson: z.string().describe("What a reader should take from it. Empty if absent."),
  what_happened_before: z.string(),
  who_was_there: z.string(),
  their_actual_words: z
    .string()
    .describe("VERBATIM only. Empty if he paraphrased rather than quoting."),
  how_he_felt: z.string(),
  what_changed: z.string(),
  reader_takeaway: z.string(),
  pillar: z
    .string()
    .describe(
      "Which content pillar this belongs to. MUST be one of the pillars listed in the prompt, " +
        "copied exactly. Empty string if none of them fits, or if none were supplied. Never " +
        "invent a pillar name.",
    ),
  audience: z.string().describe("Who this post is for. Empty if you genuinely cannot tell."),
  audience_known: z
    .boolean()
    .describe(
      "True only if Josh made the reader clear, or the moment leaves no real doubt. False when " +
        "you are guessing — a guess here steers the drafter and one of the gate checks (5.6).",
    ),
  audience_is_buyer: z.boolean(),
  strength: z
    .number()
    .int()
    .min(1)
    .max(5)
    .describe("How strong this material is. 5 = a scene only he could have witnessed."),
  time_sensitive: z.boolean(),
  decays_in_days: z
    .number()
    .int()
    .describe("Roughly how many days until it stops being worth posting. 0 if not time sensitive."),
  names: z
    .array(
      z.object({
        name: z.string(),
        kind: z.enum(["person", "company"]),
      }),
    )
    .describe("Every person and company mentioned anywhere in the conversation."),
});

/** The shape applyExtraction() takes, so the Claude Code path and the model path agree on it. */
export type Extraction = z.infer<typeof ExtractionSchema>;


/* ── Drafting ──────────────────────────────────────────────────────────────── */

export const ClaimSchema = z.object({
  claim: z.string().describe("The factual assertion the post makes."),
  kind: z
    .enum(["quote", "number", "name", "event", "detail", "added"])
    .describe(
      "'added' is for something you reasoned or supplied that he did not say — argument, an " +
        "implication, a general example. It carries no span and is read back to him before he " +
        "approves. It may NEVER be a number, a quotation, a client's name, or a claim about " +
        "something he did, saw or was told.",
    ),
  source_field: z
    .string()
    .describe(
      "Which field of the entry it rests on, e.g. 'their_actual_words'. For an addition, the " +
        "literal 'added'.",
    ),
  source_span: z
    .string()
    .describe(
      "The VERBATIM span from that field. Copied exactly, not paraphrased. This is checked " +
        "mechanically against the source text and the draft is rejected if it does not appear. " +
        "Empty for an addition, which rests on nothing.",
    ),
  why: z
    .string()
    .optional()
    .describe(
      "Required for kind 'added' and ignored otherwise: why this belongs, in one line. This is " +
        "the sentence he reads when deciding whether to keep it.",
    ),
});

export const DraftSchema = z.object({
  hook: z.string().describe("The opening line, repeated here so it can be checked on its own."),
  body: z.string().describe("The complete post, including the hook, ready to publish."),
  framework: z.string().describe("Which body framework from the library you used."),
  claims: z.array(ClaimSchema).describe("The claim ledger. Every factual claim, with its span."),
  audience_note: z.string().describe("One line on who you wrote this for and why it lands for them."),
});

/* ── The gate ──────────────────────────────────────────────────────────────── */

export const GateVerdictSchema = z.object({
  passed: z.boolean().describe("False if the post fails this check. Unsure means false."),
  reason: z
    .string()
    .describe(
      "Why it failed, in plain language Josh would find useful. Empty only when passed is true.",
    ),
});

/* ── Triage (candidates only) ──────────────────────────────────────────────── */

export const TriageSchema = z.object({
  candidates: z
    .array(
      z.object({
        summary: z
          .string()
          .describe("What happened, in a sentence or two. Neutral. Never what Josh concluded."),
        why_interesting: z.string().describe("Which of the named criteria this meets, and how."),
        strength: z.number().int().min(1).max(5),
        opening_question: z
          .string()
          .describe("The one question to put to Josh to start mining this."),
        names: z.array(z.object({ name: z.string(), kind: z.enum(["person", "company"]) })),
      }),
    )
    .describe("Empty is the expected result most of the time. Do not pad it."),
});

/* ── Visuals ───────────────────────────────────────────────────────────────── */

export const VisualSchema = z.object({
  svg: z.string().describe("A complete self-contained SVG document."),
  notes: z.string().describe("What you took from the reference and how you rebuilt it differently."),
});

/* ── Learning ──────────────────────────────────────────────────────────────── */

export const ProposalsSchema = z.object({
  proposals: z
    .array(
      z.object({
        section_key: z
          .enum([
            "pillars",
            "frameworks",
            "hooks",
            "closes",
            "audience",
            "voice_guide",
            "prompt_set",
            "banned_phrases",
            "formatting",
            "gate_rules",
          ])
          .describe("core_rules is not available here and never will be."),
        claim: z.string().describe("The specific, evidenced claim. Names the posts behind it."),
        evidence: z
          .object({
            post_ids: z.array(z.number().int()),
            observation: z.string(),
          })
          .describe("Specific posts. A proposal without post ids is not a proposal."),
        proposed_body: z.string().describe("The complete new text for that section."),
      }),
    )
    .describe("Empty when the evidence is thin. A quiet month is an honest outcome."),
});

/* ── Monthly reporting ─────────────────────────────────────────────────────── */

export const ReportSchema = z.object({
  what_is_working: z.string().describe("With the underlying posts named, not summarised."),
  what_is_not: z.string().describe("With the underlying posts named, not summarised."),
  recommendation: z.string(),
});

/* ── 7.2, when embeddings are unavailable ──────────────────────────────────── */

/**
 * The fallback shape for "has he told this story before".
 *
 * Two booleans rather than one, because 7.2 draws a line the clause is explicit about: repeating the
 * anecdote is out, rewriting an angle is fine. Collapsing them would either block honest second
 * looks at a theme or wave through the same story twice.
 */
export const RetellingSchema = z.object({
  is_retelling: z
    .boolean()
    .describe(
      "The same specific incident: same conversation, same person, same moment. Not merely the " +
        "same subject. When unsure, false — a false positive silences a story never told.",
    ),
  same_theme_different_angle: z
    .boolean()
    .describe("Same territory, genuinely different story or conclusion. Allowed, but worth saying."),
  matches: z
    .string()
    .describe("Which prior post or moment, quoted enough to recognise. Empty when neither is true."),
  reasoning: z.string().describe("One or two sentences. Read by a person when a block looks wrong."),
});

/**
 * What an arriving Telegram message actually is (4.1, and the reason the bank filled with junk).
 *
 * Three intents rather than two, because "not a moment" collapses two different things that need
 * opposite handling: a question deserves an answer, a greeting deserves silence, and treating
 * either as material is how "Hello" became M-000033.
 *
 * The bias is stated in the field description rather than left to the model's taste. A swallowed
 * thought is invisible and unrecoverable; a wrongly-filed one is neither.
 */
export const ChatTriageSchema = z.object({
  intent: z
    .enum(["answer", "capture", "question", "action", "rename", "chatter"])
    .describe(
      "answer = it replies to the question the bot is waiting on, which the conversation above " +
        "shows. capture = a thought or something that happened to him, however short, that is NOT " +
        "answering that question. question = he is asking something: about the system, how to use " +
        "it, what is waiting, or what was just said. action = he wants the bot to DO something it " +
        "can do (start questions, show what is waiting, review drafts, show status, show help, " +
        "stop). rename = he is saying what an idea should be called (\"call it X\", \"name that " +
        "one X\"). chatter = greeting, thanks, typo. When torn between capture and question, " +
        "choose capture; when torn between answer and capture, use unsure.",
    ),
  action: z
    .enum([
      "none",
      "start_interview",
      "weekly_sweep",
      "show_waiting",
      "review_drafts",
      "status",
      "help",
      "stop",
    ])
    .describe("Only when intent is action. Otherwise none."),
  name: z
    .string()
    .describe(
      "Only when intent is rename: what he said to call it, in his words, without \"call it\". " +
        "Empty otherwise.",
    ),
  unsure: z
    .boolean()
    .describe(
      "True when this could genuinely be either an answer to the open question or a new thought, " +
        "and you cannot tell from the conversation. He is then asked which, with two buttons. Use " +
        "it rarely: it costs him a tap.",
    ),
  reply: z
    .string()
    .describe(
      "What to say. Required for question and action; empty for capture, answer and chatter. " +
        "Warm, plain, two to four short sentences, ending with the one thing to do next.",
    ),
});

/* ── Comments on other people's posts ──────────────────────────────────────── */

/**
 * What the model returns for one of a creator's posts.
 *
 * `options` may be EMPTY, and that is the whole reason `nothing_to_add` exists beside it. The skill
 * is explicit that "if the post has nothing he can genuinely add to, say that instead of writing
 * something" — so a worker that treated an empty list as a failure would be pressing the model to
 * invent an angle, which is the one outcome this feature must not have. An empty list with a reason
 * is a successful run.
 */
export const CommentOptionsSchema = z.object({
  options: z
    .array(
      z.object({
        body: z
          .string()
          .describe(
            "The comment exactly as Josh would paste it. Two to five sentences. No greeting, no " +
              "sign-off, no hashtags, and never his name.",
          ),
        why: z
          .string()
          .describe(
            "One line on why this one is his to leave rather than anyone's — the case the post " +
              "missed, the mechanism behind it, the thing he has run. Not a summary of the " +
              "comment, and not a figure.",
          ),
        /*
         * `his_number` WAS ONE OF THESE, AND JOSH DIAGNOSED IT HIMSELF.
         *
         * 29 November 2026: *"It's asked for a 'his number' kind of comment, so it invents one."*
         * He is right, and it is structural rather than a lapse by the model. The options must
         * differ across the set, so asking for three from a list of four containing `his_number`
         * is asking for one comment built on a figure — and nothing has ever given this writer a
         * ledger of his figures, so the only way to satisfy it is to make one up. Six did.
         *
         * `mechanism` replaces it: the same specificity, drawn from how the motion works rather
         * than from a number nobody can source. The deterministic check in `engage.ts` now
         * discards an unsourced figure outright, so leaving the angle in place would have produced
         * a run that wrote three options and offered two, every time, for ever.
         *
         * `angle` is folded into `why` when the row is written and is not a column, so retiring a
         * value here needs no migration and leaves the old rows readable.
         */
        angle: z
          .enum(["mechanism", "disagreement", "uncovered_case", "question"])
          .describe(
            "Which of the four kinds this is. Two options sharing an angle are one option, so " +
              "these should differ across the set.",
          ),
      }),
    )
    .describe("Up to the number asked for. Empty when nothing clears the one test."),
  nothing_to_add: z
    .string()
    .describe(
      "Why no option was worth leaving, when options is empty. One line, plain. Empty when there " +
        "are options.",
    ),
});
