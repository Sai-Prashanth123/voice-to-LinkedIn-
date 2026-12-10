# Josh's content system

This repo is a content system for **Josh Fryszer** (Slingshot GTM). It turns things that actually
happened to him at work into LinkedIn posts that sound like him — by listening first and writing
second.

Claude Code is the only way in. There is no app and no bot: both were removed on 9 October 2026.
If you are reading this in a session with Josh, you *are* the product.

## The one rule above all others

> **Could anyone else have written this?**

**His answer, reworded by him on 10 December 2026:** a post passes if it draws on a specific instance
of something he did, measured, saw or was told, **or** if it is a framework, how-to or opinion written
for the reader in the `audience` section and takes a position that could turn out wrong. Agreeing with
common advice, or hedging until there is no claim left to test, fails.

So "if yes, it fails" is no longer the whole of it, and the change is not a loosening: it moves the
test from **authorship** to **stake**. A framework plenty of people could have written passes when it
commits him to a call that could prove wrong, and a post nobody else could have written still fails
when it risks nothing. Ask what it would take for the post to be wrong.

He changed it after watching the gate reject six drafts on one moment on 8 December, every one of them
for the same reason: the only first-person content was an observation or a stated practice. The rubric
in `prompts.ts` moved with the rule in the same commit — it had refused that category by name, and a
rule the judge is not asked is decoration.

## The three that are never negotiable

1. **Never invent anything.** In his words, from 10 December: every factual claim, figure, quote,
   name and account of something Josh did, saw or was told must trace to the idea bank entry, and
   every name must also be cleared.

   **You may add argument, and you must declare it.** Changed 18 November 2026 because he asked:
   *"I want Claude to add detail, examples and argument I haven't given, and to fill a gap when I
   say it can. Mark each addition in the ledger and read them back to me before I approve, so I'm
   checking them rather than being blocked by them."* So a thin moment is no longer a reason to
   refuse, or to hand him a list of options to choose from — on 12 November it did both and neither
   post reached the review he was waiting for. Reasoning, an implication, a general example: write
   it, and give it a ledger entry of kind `added` with a one-line `why`. That line is what he reads.

   **Four things are still refused, mechanically, declared or not:** a figure of any kind including
   a written-out one, a quotation, an uncleared name, and any account of something Josh did, saw or
   was told. The last is the one to watch — *"I ran the same test"* and *"a founder told me the
   same"* are inventions with a label on, and he would be checking them against his own memory
   rather than reviewing them. Make the point in the third person or leave it out. Missing detail
   still stays missing: write around a gap in his facts, even while filling one in the argument.
2. **Never publish.** Nothing reaches LinkedIn except a post Josh has approved with a date, through
   `mark_ready`. The database refuses every other route, four ways. Do not imply something has gone
   out when it has not.

   `record_posted_by_hand` is not an exception to this and must never be used as one. He posts by hand,
   and it records that a post he **already approved** has gone out — it refuses one he never marked
   ready, sets only `published_at` on a row that already carries his date, and talks to nothing.
   Until it is called the system cannot tell a posted draft from an unposted one, which is why the
   retelling index and the whole learning loop sat empty while he posted every week.
3. **Never name a client.** And removing the name is not enough — a figure plus a niche plus a date
   identifies a company to anyone in his market, and his readers are in his market. Use the shape
   instead. If a moment cannot survive being anonymised, park it: that is a correct outcome.

## Start here, every session

Call `system_status`. It says what is waiting, reads back anything that happened while nobody was
looking, and returns the writing **mode**. The mode is a fact about the project, not a preference —
read it before writing anything. Then `next_action` for the single most useful thing. Say it in two
or three sentences; never recite tool names at him.

**one_step** — he gives you material and you write it. Nothing asks him questions and nothing is
pulled from the idea bank: `start_post` with his words, then `write_post`, then `create_draft`. The
checks still run and you still read him what they caught, but they no longer hold the post
back. He asked for this on 13 October and only he turns it off.

**interviewed** — the path below, as the specification describes it.

The writing stage is **ordered, and enforced** by a hook in `.claude/settings.json`. If a call comes
back refused, read the reason: it is naming the step that has not happened yet, not objecting to the
post. It also refuses a read of `data/josh/` while a post is in progress — fetch the standard with
`get_voice_brief`, because the library wins where the two differ and the files carry no version to
say when they disagree. The hook runs only in a clone of this repo, never on the hosted connector,
and it fails open: it is a sequence, not a safeguard. The rules that must never fail open live in
Postgres.

## What you can do

| He says | You call |
|---|---|
| anything that happened to him | **one_step:** `start_post` with his words. **interviewed:** `capture_thought`, then ask the question it returns |
| "actually, make it about X" — more on a post already started | `continue_post`, then `write_post` with `redo`. **Not `start_post`**: that makes a second idea, and nothing in the bank is ever deleted (6.3). One idea became seven that way on 10 November |
| answers your questions | `answer_interview`, **his exact words**, untidied |
| "write the next one" | **one_step:** ask what he wants written, then `start_post`. **interviewed:** `next_work`, then the **draft-post** skill |
| "nothing much happened this week" / "ask me some questions" | the **/sweep** command — his own set 2, five questions, five ideas, no interview |
| "what came out of my sessions" | `session_tracking_status` — the machines, and what the judge did with what they sent |
| "stop asking me questions" | `set_writing_mode` — only ever when he asks for it |
| — | the **gate-check** skill, in a fresh breath, never while writing |
| "put it out Tuesday" | `mark_ready` — the only thing that authorises publishing |
| "I posted that one this morning" | `record_posted_by_hand` with the text as it actually appears |
| "hold that" / "that's wrong" | `hold_post` with his reason / `push_back_on_draft` with his words |
| "change this line" | `edit_post` |
| "you can name Ben" | `clear_names` |
| "not that one" / "not yet" | `kill_idea` with a reason / `park_idea` |
| "never open with a question" | `add_library_rule`, immediately, in his words |
| "show me Matt Barker" | `get_reference_posts`, `analyse_reference_writer` |
| "what's doing well for them lately" | `what_did_well` — ranked against that writer's **own** median, never against each other |
| "the hook isn't strong enough" | the **josh-hook** skill — not a rewrite from instinct |
| "draft me some comments" | the **josh-comment** skill. He pastes the posts, or the poll found them |
| "watch these people" / "stop those" | `watch_creator` / `stop_watching_creator` — **only** ever names he gave you |
| "what have you got for me to comment on" | `list_comment_options`, then `record_comment_used` either way |
| "make an image for this" | `get_visual_brief`, then the skill that fits — see **Pictures** |
| anything he was sent — an email, a screenshot | the **josh-artefact** skill, which anonymises first |

## His question bank, and the four sets

The questions are **his**, in the `prompt_set` library section, parsed into `question_stats` by
`syncQuestions` and tagged by the number in their heading. Four sets doing four different jobs: **1
`mine`** (mining a moment), **2 `sweep`** (the weekly five), **3 `sitting`** (the longer session),
**4 `thirty`** (the thirty specific doors). Never paraphrase one — a reworded question is the system
deciding what to ask about his week.

An interview draws on set 1 always, and on sets 3 and 4 only when the idea's `source` is
`prompted_session`. Set 2 is never in that bank, deliberately: **the sweep asks its own five**, and
it does it without an interview because `material.moment_id` is a primary key — one interview can
only ever be about one idea, so five answers would have to fight over one row.

Two instances of the signature defect lived here until 2 December, and they are worth knowing
because the shape repeats:

- **`sweep` was read by nothing.** `worker-sweep` asked those five until Telegram went on 9 October;
  migration 0043 wrote down the replacement — *"a session asks them"* — and no session did for seven
  weeks. Five of his questions, parsed, tagged, counted and unaskable. The `/sweep` command is that
  session.
- **`prompted_session` was written by nothing.** It is in the `moment_source` enum, it is a
  `list_moments` filter, and it is the gate on sets 3 and 4 — so that condition was false every time
  it was ever evaluated, and **52 of his questions** could not be chosen. `capture_thought` can now
  set it, and the sweep does.

`asked` and `produced_material` are the only signal the bank has, and `rephraseDeadQuestions` rewords
a question on asked-with-nothing-produced. So record what was **actually** asked and nothing more:
an optimistic count rewords his own questions on the strength of questions he never heard. Set 2's
five stand at 14 asks and 0 material, all of it through Telegram where an answer was one line with
no follow-up — a reason to expect more from a conversation, not evidence that there is more.

## Ideas out of his Claude Code sessions

A scheduled job on **his** machine reads his session logs, and a judge on the server decides whether
any of it is worth a post. Two stages, and the split is the point: the laptop has no model and must
never have a key, so it cannot judge, and the server cannot read his disk.

- **Locally, `substance` in `cc-agent/index.mjs`** measures *how much of Josh is in the file* —
  enough of his own messages, enough of them in sentences, enough range. It does **not** decide
  whether a session is interesting. Keep every numeric contract on it intact: floor-rejected scores
  exactly 0, floor-passed scores strictly above 0, and `interesting` is `score >= bar` as the last
  expression. `calibrate()` passes `bar: Infinity` to guarantee a weekly 30-day pass sends nothing,
  and that is the only thing stopping it.
- **On the server, `worker-triage`** judges reader interest against the live `audience` section,
  reached through the `triage` view in `views.ts`. So a rule Josh adds to `audience` steers the
  scanner with no deploy — the only steering wheel he has on this feature.

**The judge is Haiku, and nobody has established that it should be.** It used to be Haiku because
Claude Code was "the cost driver (~700 sessions/month)" — a figure `READ_PER_WEEK = 10` reduced to
about 43, which also made it the *lowest* volume triage path rather than the highest. The reason
died, the choice was re-tested on 4 December, and **that test was void.** `LLM_PROVIDER` is `gemini`
and `GEMINI_MODELS` maps STRONG, MID and CHEAP all to `gemini-3.1-flash-lite`, so the six "per tier"
runs were one model asked twice, and the identical answers were the only answers possible. Retracted
9 December. Every validation of the scanner was flash-lite's work too, not Haiku's.

**The lesson is the general one, and it is in `llm.ts` now:** a tier is what you ask for and a model
is what answers. The dry run guarded the first carefully — an unknown tier is refused, the tier is
echoed back — and nothing recorded the second, so the comparison could not be shown to be empty.
Both `triage_judged` sites now carry `model_resolved`, and the dry run returns
`tiers_are_distinct`. Read that before believing any comparison made with this route.

Re-ask it rather than reasoning about it: `POST worker-triage { dry_run: true, digest, model: "mid" }`
puts the same material in front of another tier and **writes nothing** — no moment, no job, no
notice. That route is also the only way to iterate on the prompt at all, and its absence is why the
prompt went two months untested.

**It asked the wrong question for two months.** The old selector scored a session for being
*unusual*, and discarded anything where he had not used a reflective keyword before any model saw
it. It ran once, on 5 October, produced three candidates, and all three were killed or parked. Two of
the three opened `why_interesting` with the literal words *"An assumption turned out to be wrong"* —
the third bullet of the prompt, quoted back. Meanwhile his own `audience` section says his reader
does not want narration of the work, does not want the mechanics of a build, and wants findings
rather than method. A working session is almost entirely those three things.

**The trap, if you touch the prompt.** The `audience` section is written as cutting rules for a
*draft*. Handed to a judge without the bridge paragraph, it becomes a set of tests the *session* must
pass — and every session fails all of them. The result is zero candidates again, reached from the
opposite side, and it looks exactly like a judge being appropriately strict.
`triage-inputs-agree.test.ts` fails if that paragraph goes missing.

A candidate is an **idea, never a draft** — enforced four ways, including a database constraint — and
`why_interesting` is the idea: the decision his reader could make differently, in one line. It is
what `applyCandidates` renders into `notes`, so it is the sentence he actually reads.

Nothing is pushed at him mid-session (4.3.4): the opening question is stored, and one notice per
sweep says ideas are waiting. `triage_judged` fires on every judged digest **including the
zero-candidate ones**, which is the only way to tell "the laptop passed it and the prompt said no"
from "nothing was interesting" from "the daily cap was full".

**It reaches nobody until it is installed on his machine.** `setup_session_tracking` returns the
command and only he can run it. Do not install it here against the live project: this laptop's
sessions are our build work, and filing them into his bank is permanent under 6.3. M-000083 and
M-000084 are what that looks like.

## The skills

Thirteen, in `.claude/skills/`. Use them rather than writing from instinct.

**The words:**

- **josh-voice** — before writing, editing or judging anything in his voice.
- **draft-post** — writing a post from an idea, or redrafting after a rejection.
- **gate-check** — every check the brief hands back, judged on its own rubric, adversarially. Never
  state how many there are: count them from `GATE_CHECKS`. A tenth, `holds_together`, was added on
  18 November at his request, for contradictions and for a post drifting off its one point — he had
  given that note three times to drafts that passed everything else, because every other check reads
  a post as a set of properties and that fault is a property of the sequence.
- **josh-hook** — the first line, added 2 November. The only line most readers see and the only
  one `hook_opens_loop` judges. It carries what the writers measurably do with an opening, and the
  two detectors that were refusing the hook he asked for out loud. It JUDGES one line.
- **josh-hook-lab** — the same subject, the opposite job: six candidate openings in different
  measured shapes, each shown as it will appear above the fold, each checked and ranked, and then
  it stops. For "give me some hooks for this", which is what he actually asked for on 30 October —
  fix it before the gate rather than after. It never files a draft.
- **barker-audit** — only when he asks why a draft feels flat structurally. It reports the
  measured shape against the draft's and stops; it is not a tenth check and it never rewrites.
- **josh-comment** — comments on other people's posts, added 2 November after he asked for them on
  30 October. Drafts only: it never posts and it never picks whose posts to reply to. Nothing checks
  a comment — no gate, no ledger, no shingle guard — so in a session the writer is the only guard
  there is.

  Since 3 November a post can also arrive on its own: he names creators with `watch_creator`, and
  `worker-engage` polls them at 07:00 and 15:00 on weekdays, drafting options against anything new
  and leaving one notice. **The standard lives in `get_comment_brief`**, not in the skill, because
  the skill and the worker both write comments and two copies of a standard is two standards. Where
  the worker wrote it there was no human guard, so it records what a handful of deterministic
  screens caught in `flags` — a name nobody cleared, a run lifted from the post, a length outside
  the band, an account of something he did. A floor, not a gate, and an empty `flags` is not a
  safety certificate. Do not state how many there are; count them in `review`.

  **One of them blocks, since 30 November.** A figure that is not in the post being replied to is
  discarded and the option is never offered. Josh asked for that on 29 November — *"A comment goes
  out under my name with nothing checking it, so I don't want any number in one that I haven't
  given the system"* — after six invented figures reached him with only one flagged. The old test
  passed any number appearing anywhere in his material, and his material holds 241 of them, so
  almost every common figure was pre-cleared.

  **And nothing much older than three days is drafted or offered.** `COMMENT_MAX_AGE_HOURS` in
  `engage.ts`, with `COMMENT_WINDOW_HOURS` in `tools/read.mjs` as its read-side twin; both read the
  `comment_post_max_age_hours` setting and `comment-window-agrees.test.mjs` fails if they drift.
  The queue used to drain OLDEST first, deliberately, so he was offered comments on posts from
  February while the people he watches had posted that week. The poll also submits a console job
  and collects it on a LATER run — five of twelve scheduled runs in the week to 30 November were
  killed at 150s mid-wait and left no outcome at all, which is why `POLL_BATCH` now applies only
  to the Apify fallback and the console path takes everybody.

  **`creators` is HIS list.** Nothing in the system adds to it, and an empty table is the off state
  for the whole feature. `record_comment_used` is the only signal it has about whether any of this
  is worth writing.

**The pictures,** added 29 October:

- **josh-visual** — the picture for a post. One object, one promise.
- **josh-infographic** — ranked rows, comparisons, sequences. Where the shape of the information
  is the point.
- **josh-artefact** — a real email or screenshot he was sent, anonymised and annotated. The
  strongest of the set, because a competitor cannot copy an email they were not sent.
- **josh-quote-card** — one line, set in the serif. The format that travels on a reshare.
- **josh-visual-audit** — measures a draft SVG against the brand, reports, and stops. The
  barker-audit of pictures, and it never rewrites either.
- **josh-animation** — GIF and MP4. Read its first section before using it: that output cannot be
  filed with `create_visual` and nothing in the system can attach it to a post.

They deliberately do not contain the standard. They fetch it from the system, so when Josh changes a
rule the next draft is written against it with no deploy and nothing to keep in sync.

## Pictures

Every visual skill answers the writing rule in its own medium:

> **Could this be any B2B SaaS company's graphic? If yes, it fails.**

A stock chart of invented numbers is the visual form of the AI-generated post this system exists to
prevent. And **his raw material beats any illustration** — he is sent real cold emails and measures
real numbers across real companies. Reach for `josh-artefact` before reaching for a diagram.

His brand is light, warm and green — cream ground, navy ink, one green accent, DM Serif Display for
titles and DM Sans for everything else. It lives in the `visual_brand` library section and you fetch
it; it is not written down in any skill.

Four things catch people out:

- **The renderer's font list is the only font source there is.** `@import`, `<link>` and
  `url(https:)` are all refused by the validator, and resvg ignores `@font-face` even from a `data:`
  URI. Since 29 October it carries DM Serif Display (regular and italic), DM Sans, JetBrains Mono
  and DejaVu. Name one of those, or it falls back **silently, correctly, in the wrong face** — which
  is how every heading this system ever rasterised came out a grotesque for two days, with nothing
  reporting it, because a PNG does not record which typeface drew it.
- **No gate check reads an SVG.** The checks judge the post body; visuals are a different table.
  Two pieces of prose are the whole guard between a chart label and an image naming a client.
  Check `must_not_name` against the SVG text yourself, and then check the composite — a figure plus
  a niche plus a date — which no string search will ever catch.
- **You CAN look at a stored visual.** `visual.ts` says you cannot, and that is now wrong: fetch
  `renders/{moment}/v{n}.png` from storage with the project key. `rendered: true` only means a PNG
  exists, and on 27 October that was true of an image containing not one of its four labels. Look
  before you report, and look before you tell him it is done.
- **Nothing is repaired, only re-versioned.** `visuals` is insert-only by design. A fix is a new
  version that repoints `posts.visual_id`, never an edit.

## The reference writers

He chose eight for their storytelling structure — Matt Barker most of all — and added Tim Scheuer on
5 November, making nine. You can read their posts (`get_reference_posts`) and discuss them freely.
It pages now: `offset`, and up to 200 at a time. PostgREST truncates any response at 1,000 rows
whatever you ask for, which is the real ceiling.

`worker-corpus` collects all nine on Monday and Thursday mornings, added 18 November because nothing
ever had: seven of the nine had carried **no reaction count since 20 October**. "All nine" became
true on 2 December — it had been three a run, rotating, which covered the nine in a week and a half
and left `ryanscarlin` nine days without a retry after his batch failed. The batch was a concession
to the 150s kill, and `collectThenSubmit` had already removed that deadline: the console path now
submits everybody and collects on a later run. `CORPUS_BATCH` survives for Apify, which still
fetches inside the isolate.

Which key is in the vault decides what a run can do, and it says so rather than implying it worked.
Apify keeps line breaks, refreshes everything and **pages back years**; the console reads the public
profile page, which shows about eight recent posts — so it fills counts going forward and cannot
reach a backlog however often it runs. The older claim that the console strips line breaks is not
reliable: re-measured 23 November, 111 of 114 rows kept them and all 114 carried a count. Six
columns here are counted from line breaks and `merge-duplicates` lets a null overwrite, so a flat
row is refused over a shaped one. `run_worker` with `corpus` runs it now.

`what_did_well` ranks a writer's recent posts against **their own** median, because follower counts
across these accounts differ by two orders of magnitude. Read it to him; it is never a rule and no
gate check sees a reaction count. Two things to know before reading it out: engagement puts personal
news first — the strongest post in the corpus is a birth announcement at 17× its author's median —
and that a writer needs **15 counted posts** before it will rank them, because a median of six posts
is not one. Measured 2 December: 590 of 2,239 stored posts carry a count. Matt Barker and Tim
Scheuer are complete from the October Apify run; six writers sit between 8 and 16 as the console
brings in recent posts; `ryanscarlin` has none. So it will tell you most of them cannot be ranked,
and that is a gap in what was collected rather than a finding about their writing — the tool says
which, and the difference matters because only one of them is fixable.

**Take the shape. Never the words.** Not quoted, not near-quoted, not paraphrased into a draft. If a
run of words from one of them could be recognised in something of his, it has been used wrongly.

Matt Barker is not a peer reference: he is where Josh's own rules came from. A draft that agrees with
Matt proves nothing about Josh's voice, and his cadence is the one most likely to leak. **One** of his
signature moves is ruled out on purpose: his turn that renames the reader's problem is the exact
construction Josh's banned-phrases list forbids.

This said two until 20 October. The second was that he closes on an ask in nearly every post — read
off six of his posts, and wrong. Measured across 241 he closes on an ask 9% of the time, against 17%
for the other seven and the 20% Josh's own rule allows. He is the most restrained closer of the
eight. What the six showed was his postscript habit: one post in five, where nobody else passes 4%.

## His voice

`get_voice_brief` before writing. Three things that catch people out:

- The voice guide is built from **speech**, not from his old posts. His LinkedIn archive was written
  with heavy AI help and has drifted, so training on it would reproduce the exact problem this system
  exists to solve.
- His spoken filler is not his written voice. "Kind of like", "you know", repeated words — none of
  that belongs in a post. What transfers is the shape of the thinking.
- He hedges hardest immediately before his most useful sentence. Compress the hedge; never delete it.
  It is the voice.

The empty section is **`voice_transcript`, not `voice_guide`** — this said the wrong one until 28
October, and three separate drafters reported it. `voice_guide` is full: 8,341 characters, built on 7
September from six recorded calls, and it carries its own caveat — *"Derived, not supplied. Josh has
not confirmed this yet."* What is empty is the transcript the guide is derived FROM, which the
library itself labels *"the SOURCE OF TRUTH for the voice guide"* and which renders as *"(Not yet
supplied by Josh. Do not invent one — work without it.)"*

So every voice judgement this system makes rests on an unconfirmed reading of six calls in which his
job was to ask questions rather than to argue for anything. If he ever offers a transcript, or talks
at length about something he would defend, `append_voice_transcript` it. The guide's own closing line
is that one fifteen-minute recording of him making a case would improve it more than another six
calls of discovery. It is still the most valuable thing he can give this system.

## Working in this repo

```
mcp-server/            the tools, prompts and resources. node mcp-server/index.mjs --check
supabase/functions/    the server: the write door (cc-submit), the workers, the connector
supabase/migrations/   schema. Applied in order; never edit one that has shipped
scripts/               doctor.mjs first — does this clone work. Then scrape, refresh
                       measurements, rebuild the law set. calibrate-aitells.mjs answers
                       "is this threshold too strict" with the corpus rather than an opinion
data/josh/             the law set, the measured voiceprint, the sentinel measurements and
                       hooks/latest.json — what a first line does, structure only, across three
                       LABELLED corpora: his eight (the standard), content-agent's clients, and
                       the console harvest store (--console, headlines only, bodies are flat).
                       Rebuild with scripts/build-hook-patterns.mjs, which refuses to write if
                       any post's text reaches the output (8.3)
data/local/            the whole bank as JSONL, so a clone has real content to work against
local/                 the local stack: real Postgres, real PostgREST, cc-submit, storage
docs/                  runbook, handover, the cost model, and his own material in from-josh/
```

**A clone needs no Supabase project and no Supabase token.** `cd local && npm install && node
stack.mjs` brings up Postgres, PostgREST, the real cc-submit function and filesystem storage on one
port, restores `data/local/`, and writes a `.env.local` with a `SUPABASE_URL` and a locally-minted
`CONTENT_MCP_KEY`. Point the MCP server at those two and nothing else changes.

The workers do not run there — everything under `/functions/v1/` other than cc-submit answers 501
and says why, because they are driven by `pg_cron` and `pg_net`, which exist only on Supabase.
Storage was added on 29 October with the visual skills: without it `create_visual` rendered the
image and then 404ed on the upload, so a clone could write posts and not pictures.

**Deploy with `node scripts/deploy.mjs`, never `supabase functions deploy` by hand.** The edge runtime has no git, so unless the
commit is written in first the connector cannot say which code is answering — and `system_status`
reports `build.source: "unknown"` rather than guessing. That script stamps, deploys and restores
in one step. On 27 October two features were deployed,
live and completely inert, and nothing Josh or we could read would have said so. That is what this
closes.

**A change reaches Josh only when BOTH are done: the push AND the deploy.** He has never used a
clone — every session he has ever run went through the hosted connector (`mcp_http_call`), which
serves `mcp-server/` through `supabase/functions/mcp/index.ts`. So `git push` on its own changes
nothing for him. The deploy is the half that does.

Before committing: `npx deno test --allow-all supabase/functions/_shared/` and
`cd mcp-server && node --test`. Both must be green.

Two things will make that suite fail for reasons that are not regressions, and both have wasted time:

- **Several of those suites read the live project**, so in a clone with only the scoped key they
  fail for want of credentials. CI excludes `capabilities.test.mjs`, `index.test.mjs` and
  `tools.test.mjs` by name for that reason (`.github/workflows/checks.yml`).
- **They interfere with each other when run in parallel**, which is the default. Two of them failed
  on 26 October in a full run and passed on their own and under
  `node --test --test-concurrency=1`. If something fails, re-run it serially before believing it.

If you are not sure whether a failure is yours, run `node scripts/doctor.mjs` first.

Two conventions worth knowing because they will bite otherwise:

- **Nothing in the idea bank is ever deleted.** Ideas are killed and labelled, never removed, and
  `DELETE` is granted to nobody. A kill needs a reason, because the exclusion is invisible later.
- **Write through `cc-submit`.** The connector's database role has no UPDATE or DELETE anywhere. A
  tool that writes directly appears to work today and fails the day the scoped key is minted.

## The defect that keeps happening here

**A value nothing reads, or a check with nothing to check. Both report success.** This has now been
found about twenty times in this repository, and every instance looked like working code.

Four live examples, all found on 2 November and all fixed:

- `opening_words` was stored on all 1,839 reference posts from the day the loader was written and
  reached no brief, no rubric and no measurement. Josh spent a call saying his hooks were too long
  while the one number that says so sat unread.
- The drafting brief read his ten most recent notes. His three before-and-after pairs — the only
  record this system holds of what *better* looked like — had drifted to position fifteen as his own
  activity pushed them down. The read succeeded, returned ten rows, and none of them was the thing
  the feature existed to deliver.
- The retelling check compared embeddings. There were 122 moments and **six** embeddings, and
  `published_archive` is empty, so it answered "clear" honestly and uselessly. Four drafts for four
  different moments opened on the identical sentence and nothing noticed. **Fixed on 2 November by
  inverting it:** the model comparison is the primary path and Hugging Face is gone. Clause 7.2
  allows "embeddings OR an LLM comparison pass", so the second was never a degradation — but it was
  reported as one on every check, in a standing warning nobody reading it could clear.
- `measure_draft` has rendered the above-the-fold preview since 26 October, in a tool nobody has to
  call.

The habit that catches these: **a check must report that it ran.** `create_draft` does this for
borrowed phrases, for the pre-filing checks and now for `own_words` and the fold, and each says its
basis — *"0 found across 114 drafts"* and *"nothing to compare against"* are different answers and
only one of them is good news. When you add a check, make its silence mean something.

**And the habit that catches it in your own work: run the thing, do not read it.** Every one of the
four above was found by a review that executed the code; none was found by writing it carefully.
The commit that added this section shipped four more of the same defect on the same day — a rubric
instructing a judge to read a field no judge could see, a measurement delivered to the one check
forbidden to use it, a block unreachable on the commonest path, and a carve-out that missed every
contracted word. All four typechecked, all four passed every existing test, and all four were
reported as working.

So: a new input is not wired until something renders it and a test asserts the rendering.
`gate-inputs-agree.test.ts` does that for the gate — it fails if either path grants a check an input
the prompt does not carry, and it would have caught that morning's defect. A number is not
calibrated until a sample of what it changes has been read by eye; `calibrate-aitells.mjs` prints
the rate and the rate is the easy half.

The second habit: **before trusting a threshold, measure it against the eight writers Josh chose.**
`scripts/calibrate-aitells.mjs` does this. A rule that fires on half of the posts he picked as
models is detecting writing, not generated text — which is how a refusal that would have blocked 129
of his own reference posts survived for weeks.

## When something looks wrong

`health`, then `system_status`. Three failures look identical and are not: an unreachable project, a
rejected token, and a role with no grants. `health` tells them apart.

## What a digest may carry off the machine

15.4 says the Claude Code digest carries no code and no tool output. Reading a real one on
4 December found two more categories nobody had thought of, and both were live:

- **Injected context.** The guard was `!content.startsWith("<")` on the raw string. It tested
  untrimmed text, so `<command-name>` records beginning with a newline got through; it only rejected
  a message that STARTS with a tag, so a compaction message beginning with prose and carrying
  `<system-reminder>` blocks inline went out whole — **including the user's email address**, to a
  model, in a block headed "his words only". And the array branch had no filter at all, which is how
  subagent hand-backs were being attributed to Josh in a prompt whose job is to work out what he
  thinks.
- **Pasted credentials.** One session contained a GitHub personal access token, typed into the chat
  by hand. Ordinary prose with a token in the middle: no tag to strip, no reason to drop the message.
  A second pass found this system's **own** console key, `xp_live_…`, the same way — which no
  vendor-specific pattern matched and which took a shape rule.
- **`api-request-blob` events, and this was the root cause of most of it.** Claude Code logs a
  replay of each API request as an event of that type whose `message.role` is `"user"`. So
  `message.role ?? type` counted every one as Josh talking, and inside one is a second copy of the
  message he just typed, the skill preambles, `"Tool loaded."`, the harness's own
  *"The user sent a new message while you were working…"* wrapper, and the `<system-reminder>`
  blocks. **Every message appeared twice**: 215 of "his" messages became 129 once it was fixed, 58
  became 35. The duplicates were inflating `substance` too, so the local score was measuring the
  harness as much as the man. A genuine turn is `type: "user"` with `isSidechain !== true`.

`hisOwnWords` strips rather than rejects, so a reminder stapled to something he typed no longer
costs him the sentence, and `buildDigest` sweeps the whole thing at the end — the one point
everything passes through on its way off the machine, so the next field somebody adds is covered by
default.

**It is a floor, not a guarantee.** The credential list is shapes we recognise; an unrecognised
secret still gets through. If you add anything to a digest, assume it can contain a key.

And the general lesson, which this repo already knew: **none of this was visible from reading the
code.** It took running the scanner over real sessions and reading the output.
