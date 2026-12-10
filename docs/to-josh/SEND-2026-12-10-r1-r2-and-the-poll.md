**Subject:** Re: System Updates – Fixes, New Features & Operational Improvements

---

Hi Josh,

All done. Taking yours in order.

**Scanner.** Confirmed from our side: it's reporting every two hours. Your 207 sessions and 3 sent is
the 01:13 run exactly. One thing to know — the 3 isn't the scanner being shy, it's a daily cap of 3
on what reaches you, and 15 sessions are queued behind it. They'll come through over the next day or
two.

**Seven-day poll — applied, and you were right to ask.** The deploy script doesn't push migrations,
so that was a fair thing to check. It went in separately on 9 December and the schedule row now reads
`0 7,15 * * *` where it used to read `* * 1-5`. Live before the weekend.

**R1 and R2 — in, and they needed more than the wording.** Your text is now the live core rules. But
R1 was also written out in prose inside three of the prompts, and all three had the old version. The
worst was the gate itself: it refused "a taxonomy anyone in the field could compile" by name, twice,
under an instruction not to widen the rule. So your new R1 would have been read as context and then
overruled by the question actually being asked. All three now carry your wording, and there's a test
that fails if the rule and any prompt that paraphrases it ever disagree again.

**Your R2 reading is right.** A figure you supplied traces and passes; the hard refusal only applies
to what the writer adds on its own. Two things worth knowing anyway. First, "21" passed that check
and then failed a different one — a figure plus a niche is treated as identifying the company, which
is the never-name-a-client rule rather than R2. Second, rewording R1 wouldn't have rescued those six
drafts: all six also failed the hook and four failed banned phrases.

**Your wording also caught something we had wrong.** R2 says the writer may never add an uncleared
name. Two places in our code claimed that check existed. It didn't — it checked figures, quotes and
first-person accounts and never looked at a name. Now it does.

**And it explains the scanner's quiet.** The session judge had the strictest copy of the old R1:
a session any competent person with the same tools would have had didn't pass. Almost every working
session is one of those, which is why nine of the ten it judged yesterday surfaced nothing. On your
new wording it picked out a clear one at top strength on the first test, and still returned nothing
for a session that was only build mechanics. That was a test run against a made-up session rather
than one of yours, so treat it as a sign rather than a result — the next day of real sessions is what
will show whether it holds.

**And the cost figure I owed you.** Measured over the last thirty days rather than estimated: the
server made 154 model calls, all on free tiers, at a recorded cost of less than a cent. Nothing at
all for drafting or the gate, because those run inside your own session and need no key. On a paid
key that workload would be roughly **$2 a month**, not the $30 in the cost model — that document was
billing six lines of work that never touches a key, and it's corrected now. The only real monthly
cost today is Supabase at $25.

Cheers,
Naga
