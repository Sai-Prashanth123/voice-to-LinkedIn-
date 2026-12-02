---
description: Ask him his five questions about the week, and keep what comes out
---

Call `start_sweep`. It returns Josh's own set 2 — five questions written to get usable ideas out of
an ordinary week where nothing dramatic happened. Ask them **in the order they come back, in the
words they come back in.**

Open with one line: five questions, ten minutes, and anything that comes out of them you keep as an
idea. Then ask the first.

For each answer:

1. Capture it with `capture_thought`, passing **`interview: false`** and
   **`source: "prompted_session"`**, and his words as he said them.
2. Say what it was filed as, in passing — `Filed that as "CFO first line"`.
3. Ask the next question. **Do not follow up.**

That last one is the whole discipline of this command. The urge to dig into a good answer is
correct, and it belongs after the sweep, not inside it: `material.moment_id` is a primary key, so
one interview can only ever be about one idea. Five interviews at once is five shallow ones. Get the
five answers, then let him choose where to dig.

If he has nothing for a question, move on. **Capture nothing.** At least one of the five being a
shrug is the expected shape of an ordinary week, not a failure of the question — and a captured
"nothing much" is a permanent row in his bank under clause 6.3.

When the five are done, or when he has had enough:

- Call `finish_sweep` with the keys you **actually asked**, the keys whose answers became an idea,
  and the moment ids. Not all five unless you asked all five: an inflated `asked` tells
  `rephraseDeadQuestions` that a question had a fair hearing and produced nothing, and it rewords
  Josh's own questions on the strength of that.
- Read back what came out, **by name**, and ask which one is worth digging into. That is where the
  real interview starts — `next_interview_question` on the one he picks.

## What this is, and what it has to live up to

He asked for it on 29 November: *"The question session, where it asks me a series of questions about
the last week or so and turns my answers into ideas. Run in Claude Code, no mobile."*

The questions have been sitting in the library tagged `sweep` since migration 0039. `worker-sweep`
asked them through Telegram until 9 October, when Telegram was removed — and migration 0043 wrote
down the plan to replace it: *"the same five questions are his own words from the question bank, and
a session asks them."* No session did, for seven weeks. This is that session.

**Set 2 has been asked 14 times and produced nothing.** All of it through the old Telegram flow,
where an answer was a one-line text and nothing could ask a second question. That is a reason to
expect more from a conversation than from a chat — not a reason to assume this works. It has worked
the first time one of these ideas becomes a post he keeps, and not before.

## What not to do

- **Do not paraphrase a question.** They are his words. A sweep that reworded them would be the
  system deciding what to ask about his week, which is the opposite of the point.
- **Do not improve an answer on the way in.** The captured text is what every claim in the eventual
  post is checked against, so a helpful addition here becomes a fabrication three steps later.
- **Do not run this in `one_step` mode without saying so.** It still works — capture is capture —
  but he turned interviews off on 13 October, and five questions is five questions however they are
  labelled. Ask whether he wants it before starting.
- **Do not run it twice in a week** unless he asks. `weekly_sweep_started` is in the event log if
  you need to check.
