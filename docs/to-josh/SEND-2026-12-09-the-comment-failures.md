Subject: Re: System Updates – Fixes, New Features & Operational Improvements

Hi Josh,

All three are fixed and live.

**1. The failing comments — fixed.** You were right, it was Groq's limit. The system was working out
that the request wouldn't fit and sending it anyway, then giving up instead of trying the next
provider. It now checks first and hands over.

**2. Arriving too late — fixed. That one was ours.** The poll only ran Monday to Friday, so Friday
3pm was the last run until Monday 7am, and the 72-hour cut-off we added on 30 November then expired
what that gap had delayed. It now runs seven days a week. We also found it was losing more than you
saw: 43 posts had aged out and 24 of those we'd had in time and never got to, across six of your
seven creators. Both are fixed and it now warns us when it happens.

**3. The models — your posts are already on Claude.** Every gate run since 1 November was Claude,
none were Gemini. That happens inside your session, so it needs no separate key. The free models only
run the unattended jobs — the comment poll, the scanner's judge, duplicate checks. So it's your
**comments** that a free model writes, not your posts. That's the piece worth paying for and it's
small; I'll come back with the exact figure.

**4. One thing on the comments.** Four of the six options it wrote yesterday claimed your own
experience — "I've seen", "the issue I find". They're flagged but still offered, so treat anything in
the first person as invented.

Also, I got something wrong on 4 December: I said the scanner's judge had been tested against a
better model and was no worse. That test was void — the free service uses the same model for all its
quality settings, so I was comparing it with itself. Corrected in the cost document.

**The scanner still hasn't reported since 5 October.** If you've run the install, this says why:

```
node ~/.claude/content-system/scanner.mjs --status
```

One good thing: `/sweep` worked. Four ideas from five questions on Monday, none killed, one already
drafted.

Cheers,
Naga
