# Running cost

For Josh Fryszer, from Thought Pilot. Satisfies clause 15.7 — "the expected monthly running cost must
be confirmed in writing before the build starts. Josh's current understanding is around fifty dollars
a month, which is fine, and it needs confirming rather than assuming."

This is the confirmation. **Expect $45–70 a month at four to five posts a week**, with a typical
month around **$53** -- for the configuration the spec describes, with a strong model doing the
drafting and the gating through an API key.

**What is being spent today is $25, and it is all Supabase.** Measured 10 December 2026: the
server made 154 model calls in thirty days, all on free tiers, at a recorded cost of $0.0006,
because drafting and gating run inside Josh's own Claude Code session and need no key. See "What
is actually being spent" below before quoting any figure from the table.

---

## What drives it

The system's cost is dominated by two things: how many moments get mined, and how many drafts get
written and re-written. Everything else is rounding.

Assumptions, stated so you can check them against reality:

- 4–5 posts published a week (~19/month)
- ~30 moments drafted a month, at an average of 1.6 attempts each (the gate rejects and rewrites)
- ~120 moments interviewed a month, averaging 6 turns
- ~700 Claude Code sessions a month reaching the server after local filtering
- ~40 recorded calls a month
- ~200 minutes of voice notes a month

## The numbers

Anthropic pricing per million tokens: Opus 5 $5 in / $25 out, Sonnet 5 $3 / $15, Haiku 4.5 $1 / $5.

| Item | Model / service | Monthly |
|---|---|---|
| Drafting (~48 generations including rewrites) | Opus 5 | $3 |
| The gate (8 independent checks per draft) | Opus 5 | $6 |
| The interview (~120 moments) | Sonnet 5 | $8 |
| Call transcript triage (~40 calls) | Sonnet 5 | $3 |
| Claude Code triage (~43 sessions) | Haiku 4.5 | under $1 |
| Learning loop and monthly reports | Opus 5 | $2 |
| Transcription (~200 minutes) | Deepgram | $2 |
| Embeddings for dedup | Hugging Face `bge-m3` | $0 on the free tier |
| Visuals (only when you send an image) | Opus 5 | $1 |
| Comment options (see below) | Sonnet 5 | $2 |
| **Model and service subtotal** | | **~$30** |
| Supabase Pro | | $25 |
| Scraping for the creator poll | the console (ours) | $0 |
| Vercel, Telegram, LinkedIn, GitHub | | $0 |
| Groq, Hugging Face (added mid-build, see 15.3) | free tiers | $0 |
| **Total** | | **~$55** |

### What is actually being spent, measured 10 December 2026

The table above is a projection for the configuration clause 15.7 describes: a strong model doing the
drafting and the gating through an API key. **That is not the configuration that is running**, and
the difference is large enough that quoting ~$30 of model spend would be wrong.

Read off `llm_calls` for the thirty days to 10 December 2026. These are the calls the SERVER made --
every model call that needs a key:

| Purpose | Calls | Tokens in | Tokens out |
|---|---|---|---|
| Comment options (the creator poll) | 88, of which 18 errored | 555,661 | 19,974 |
| Dedup | 34 | 70,151 | 3,430 |
| Idea naming | 22 | 7,055 | 127 |
| Session judge (`triage:claude_code`) | 9 | 31,603 | 441 |
| Rephrasing a dead question | 1 | 148 | 18 |
| **Total** | **154** | **664,618** | **23,990** |

**Recorded cost: $0.0006.** Everything above ran on Gemini's and Groq's free tiers. A further 59
`triage_dry_run` calls are excluded as our own prompt testing rather than steady-state work.

**Drafting, the gate, the interview, call-transcript triage, the learning loop and visuals made zero
server-side model calls in thirty days.** Not because they are idle -- thirteen drafts have passed
the gate -- but because they run inside Josh's Claude Code session. The model is his subscription's,
so there is no API line for them and never was. Six rows of the table above, $23 of its $30, bill
work that does not touch a key.

**So what would an Anthropic key actually cost, at the volumes measured?** Pricing the 154 calls
above: about **$2.35 a month** entirely on Sonnet 5, about **$0.78** entirely on Haiku 4.5, and about
**$2.10** on the sensible split of comments on Sonnet and the rest on Haiku. That is the honest
number for the unattended work, against ~$30 in the projection.

Two things this does not say. It is not an argument that the free tiers are fine -- Groq refused
comment drafts outright until 9 December, and the session judge runs on the cheapest model Google
sells with nothing establishing that it should. And it is not the cost of moving drafting and gating
onto a key, which would be a different decision at a different scale; the projection above is still
the right estimate for that, and it is Josh's call to make, not ours.

### The two lines added on 3 November, and the one risk in them

This table had **no scraping line at all** until the creator poll, because until then nothing in the
system fetched LinkedIn: `scripts/scrape-sentinels.mjs` runs on a laptop when somebody runs it. A
job on a schedule is a different kind of cost, so both halves are written down.

**The models: about $2.** Twice a weekday, three posts a run, three options each — so roughly 260
calls a month on Sonnet against a post and a short reply. The cap is a settings row
(`comment_posts_per_run`), and this number moves with it linearly: doubling the cap doubles the line.

**The scraping: $0 as configured, and this is the part to watch.** The poll runs on the console,
which is Thought Pilot's own infrastructure and already paid for. Two things follow:

- **It cannot narrow by date.** The console accepts a `since` and silently returns zero rows
  (probed 3 November), so every run is a full fetch of every profile on his list. Cost per run is
  flat in the number of creators, not in how much they posted. The schedule is weekdays-only for
  this reason — a third fewer runs for no loss, since his market posts little at the weekend.
- **The fallback is Apify, and Apify is metered.** The console flapped on 3 November — three jobs
  returned 11 rows, 11 rows, then zero while reporting success — so the fallback is not decoration
  and it will fire. A run cost **$3.85** for eight profiles in October. At 40 runs a month that
  would be more than this entire budget, so a prolonged console outage is a **cost incident, not
  just an availability one**. The token on file is a free plan, which bounds the damage by stopping
  rather than by billing, and `creator_poll_backend_failed` is logged at `warn` every time it hands
  over. If that event appears twice a day for a week, the console is down and the poll needs pausing
  rather than silently retrying — `stop_watching_creator` on everyone, or clear his list.

Clause 14.3 applies to the console line the same way it applies to the sentinel scrape: it points at
infrastructure we run, so a handover means moving this to his own Apify token and budgeting for it
properly. It is the same decision, now with a second thing depending on it.

## What is actually being spent today, which is not this (15.9)

The table above is the model for the system **as specified** — Opus drafting, Opus gating, Sonnet
interviewing. It is what to budget for and it is what we recommend.

It is not what is running. No Anthropic key has ever been configured, so the build has been running
on free tiers:

| | Modelled | Actually running |
|---|---|---|
| Drafting | Opus 5 | `openai/gpt-oss-120b` via Groq |
| The gate | Opus 5 | `openai/gpt-oss-120b` via Groq |
| Interview | Sonnet 5 | Groq / Hugging Face |
| Embeddings | OpenAI | Hugging Face `bge-m3` |
| **Monthly** | **~$53** | **~$0** |

Raising it here rather than letting the gap show up the other way round — as a bill that suddenly
appears when the key is added, or as a quality problem nobody can explain.

**Two things follow from it.** The first is that the $53 is still the right number to plan on; the
second is that **no draft has yet cleared all eight gate checks**, and the most likely reason is that
Groq's free tier allows 8,000 tokens a minute where one full gate run needs roughly 16,000. The
quality argument in these documents assumes Opus, and the acceptance test in 17a is measured against
a system that has not yet had it.

## Why the gate costs twice what the drafting does

Because it runs eight separate checks per draft rather than one blended judgement. That is
deliberate, and it is the difference between a gate and a formality: asked to weigh eight criteria in
one prompt, a model averages across them and lets marginal work through. Acceptance test 8 requires
that at least 9 of 10 deliberately generic drafts get rejected, and a single-call gate does not
reliably do that.

It is $6 a month to make the quality mechanism actually work. We would not economise here.

## Why Supabase Pro rather than the free tier

Two reasons, and the first is the real one:

1. **Backups.** The free tier has none. The idea bank is described in your own spec as "the asset"
   and the thing that has to survive every tool around it. Running it without backups would be
   negligent.
2. **Storage.** 4.1.2 requires keeping the audio as well as the transcript. At your volume that is
   roughly 2 GB a year, against a 1 GB limit on the free tier.

The free tier also pauses a project after a week of inactivity, which would silently stop the
calendar during a holiday.

## If you want it firmly under $50

Three levers, in the order we would pull them:

1. **Start on the Supabase free tier** for the first month or two while the bank is small. Saves $25.
   Move to Pro before the audio matters.
2. **Sonnet 5 for the interview instead of drafting-grade quality** — already the case, so no change.
3. **Drop the gate to Sonnet 5.** Saves ~$4. We would advise against it: the gate is what stops
   generic posts reaching your name.

We would not recommend moving drafting off Opus 5. It is $3 a month and it is the entire product.

## Where the number could move (15.9)

We will raise these with you rather than letting them appear on a bill:

- **Volume.** The model above assumes ~30 moments drafted a month. If capture goes well and that
  doubles, model costs roughly double — to about $56 in models, $81 all in. That is a good problem,
  but it is a change.
- **Gate rejection rate.** If early drafts fail the gate often, each moment costs up to three drafts
  and three full gate passes. Expect this to be higher in the first weeks and to fall as the library
  is tuned.
- **Claude Code volume — revised down, 4 December 2026.** This said ~700 sessions a month reaching
  the server. It is now about **43**, and the line in the table above moved from $2 to under $1.

  The local filter was rebuilt that day. It no longer decides whether a session is *interesting* —
  it measures whether there is enough of your own writing in one to be worth a model reading it, and
  the reader judgement happens on the server against your `audience` library section. The budget it
  aims at is explicit: `READ_PER_WEEK = 10`, roughly 43 model reads a month.

  **The per-call cost went up and the monthly total went down**, which is worth saying plainly
  rather than letting it arrive on a bill. Each call now carries your library in the prompt — about
  8,300 characters against roughly 1,200 before — so a single judgement costs several times what it
  used to. There are simply a fifteenth as many of them.

  **The model stayed on Haiku, and we have not shown that it should.** On 4 December we reported a
  test of this — six runs, three on Haiku and three on Sonnet, identical decisions — and that test
  was invalid. The system is currently configured to a free Google tier whose three quality settings
  all point at the same model, so both halves of the comparison were the same model and the matching
  answers meant nothing. We retracted it on 9 December. The honest position is that Haiku is an
  inherited choice, the question of whether a stronger judge would pick differently is open, and it
  cannot be settled until the system runs on paid models. `node eval/calibrate-cc.mjs` still
  calibrates the local filter against your own machine rather than an assumed threshold, and the
  model can be re-asked at any time without writing anything to your idea bank — the route now
  reports which model actually answered, which is what was missing.
- **Storage growth.** Audio accumulates and is never deleted, because 6.3 forbids it. Around 2 GB a
  year. Well inside Pro's 100 GB, but it is a line that only goes up.

## Maintenance (15.8)

**What tuning covers, at no additional cost, until acceptance:** changes to the reference library,
the prompt set, the gate rules and the drafting instructions — everything needed to reach five of the
last six drafts needing only light editing (17a). That is our obligation, not an extra.

It does not cover new inputs, new outputs or new features, which 17a excludes explicitly.

**After acceptance**, ongoing maintenance would cover: keeping the integrations working when
LinkedIn, Telegram or a model provider changes something; the LinkedIn token rotation; watching cost;
and fixing anything that breaks. To be agreed separately — and per clause 14.3, you are not obliged
to buy it. The system runs without us, and the runbook (`docs/03-runbook.md`) is written so someone
else could pick it up.
