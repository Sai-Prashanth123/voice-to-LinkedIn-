**Subject:** Re: System Updates – Fixes, New Features & Operational Improvements

---

Hi Josh,

**Seven-day poll — yes, applied.** You were right that the deploy script doesn't push migrations, so
this one went in separately on 9 December. The schedule row now reads `0 7,15 * * *` where it used to
read `* * 1-5`. Live before the weekend.

**R1 and R2 — in, word for word.** One thing worth knowing: the wording also had to go into three
prompts that spelled out the old rule in prose. The gate was the worst of them — it refused "a
taxonomy anyone in the field could compile" by name, so your new R1 would have been handed to it as
context and then overruled. All three now match your wording, with a test so they can't drift apart
again.

**You're right about R2.** A figure you supplied traces and passes; the hard refusal only applies to
what the writer adds on its own. Two caveats. "21" passed that check and then failed a different one
— a figure plus a niche is treated as identifying the company, which is the client rule rather than
R2. And rewording R1 wouldn't have saved those six drafts: all six also failed the hook check, and
four failed banned phrases.

**Your R2 wording caught something we had wrong.** Names were always checked across the draft itself,
but never inside the writer's own added reasoning — and two comments in our code claimed otherwise.
Now fixed.

**Scanner.** Confirmed reporting from our side, every two hours. The 3 is its per-run cap, and 15 are
still queued. Of the ten sessions judged so far one produced an idea, which is the old R1 again: the
session judge held the strictest copy of it, and nearly every working session failed that test.

Cheers,
Naga
