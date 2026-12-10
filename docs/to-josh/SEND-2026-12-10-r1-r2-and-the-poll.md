**Subject:** Re: System Updates – Fixes, New Features & Operational Improvements

---

Hi Josh,

All four done.

**Scanner — working.** Reporting every two hours, and your 207 and 3 is the 01:13 run exactly. The 3
is a daily cap rather than the scanner being shy; 15 more are queued and arrive over the next day.

**Seven-day poll — applied, and fair of you to check.** You're right that the deploy script doesn't
push migrations, so this one went in separately on 9 December. The schedule now reads `0 7,15 * * *`
where it read `* * 1-5`. Live before the weekend.

**R1 and R2 — in, and the wording was the easy half.** Your text is the live core rules. But R1 was
also spelled out in prose inside three prompts, all three carrying the old version. The gate was the
worst of them: it refused "a taxonomy anyone in the field could compile" by name, twice. Your new
rule would have been handed to it as context and then overruled by the question actually being
asked. All three now carry your wording, with a test that fails if they ever drift apart again.

**You're right about R2.** A figure you gave traces and passes; the hard refusal only bites on what
the writer adds by itself. Two caveats. "21" passed that check and then failed a different one — a
figure plus a niche is treated as identifying the company, which is the client rule rather than R2.
And rewording R1 wouldn't have saved those six drafts: all six also failed the hook, and four failed
banned phrases.

**Your wording caught something we had wrong.** R2 says the writer may never add an uncleared name.
Two places in our code claimed we checked that. We didn't — figures, quotes and first-person
accounts only, never a name. Fixed.

**It also explains the scanner's quiet.** The session judge held the strictest copy of the old rule:
a session anyone with the same tools could have had didn't pass. That is nearly every working
session, which is why nine of the ten it judged surfaced nothing. On your wording it found a clear
one first try — though that was a made-up session, so treat it as a sign. The next day of real ones
will tell.

**And the cost figure I owed you.** Measured rather than estimated: 154 model calls in thirty days,
all on free tiers, under a cent in total. Nothing at all for drafting or the gate, because those run
inside your own session and need no key. On a paid key it would be about **$2 a month**, not the $30
in the cost model — that document was billing six lines of work that never touches a key. Corrected.
The only real monthly cost today is Supabase, at $25.

Cheers,
Naga
