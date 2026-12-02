# Making a change yourself

Written for Josh, 2 December 2026, with the GitHub and Supabase access.

## The one thing that will catch you out

**A change reaches you only when BOTH the push and the deploy are done.**

Every session you have ever run goes through the hosted connector on claude.ai, not a copy of the
repository on your machine. So `git push` on its own changes nothing you can see. The deploy is the
half that does.

This is not a quirk worth working around — it is the single way to make a change that looks
completely successful and has no effect. On 27 October two features were pushed, deployed, live, and
entirely inert, and nothing either of us could read would have said so.

## The deploy

```bash
node scripts/deploy.mjs
```

**Not `supabase functions deploy`.** The difference is not convenience. The edge runtime has no git,
so unless the commit hash is written into the build first, nothing can tell you which version is
answering — and `system_status` will report `build.source: "unknown"` rather than guess. That script
stamps, deploys and restores in one step.

## Checking it landed

Ask any session for `health`. It reports the commit for both halves — the connector and the write
door — and whether they agree. If they disagree, one of them did not deploy.

## Before you push

```bash
npx deno test --allow-all supabase/functions/_shared/
cd mcp-server && node --test
```

Both should be green. Two things make them fail for reasons that are not your change:

- A few suites read the live project, so they need credentials. If you are missing them, those are
  the ones that fail.
- They interfere with each other in parallel. If something fails, re-run it on its own, or with
  `node --test --test-concurrency=1`, before believing it.

`node scripts/doctor.mjs` answers "is my copy of this working at all" if you are not sure whose
fault a failure is.

## What access does NOT reach

**The library.** Rules 1 and 2, the voice guide, banned phrases, the visual brand — all of it lives
in the database, and the core rules section is the one place no tool in the system will write. That
is deliberate: it is yours alone, and nothing automated gets to argue with it.

So a library change is either a sentence to us, or SQL you run yourself. It is not a repo change,
and no amount of deploy access will make it one.

## One thing worth knowing about library changes

When you took "opening with I" out of banned phrases on 24 November, you did it correctly and
through the system — and **the code carried on enforcing it**, because the detector was a separate
piece of ours that did not read your edit. Your change silently did not take effect.

That is fixed for that rule, but the general shape of it is not: the library and the code can
disagree, and nothing currently notices. Until that is closed, worth mentioning a library change to
us so we can check the code agrees with it.
