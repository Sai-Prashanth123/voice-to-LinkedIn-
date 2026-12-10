-- R1 and R2 reworded, by Josh, in his own words.
--
-- His email of 10 December 2026: "Here's the wording, to replace the text under each heading in
-- core rules." Clause 12.10 makes him the only person who can authorise this, and this is him
-- doing it. The headings do not move -- he asked to replace the text under them.
--
-- WHY THIS IS A MIGRATION AND NOT A TOOL CALL. Every tool refuses this edit, deliberately and in
-- four places: add_library_rule can only append and bails on an immutable section
-- (_shared/library.ts), propose_library_change throws (mcp-server/tools/write.mjs), a trigger on
-- library_proposals rejects the insert (0004_reference_library.sql), and decide_proposal's update
-- filters on immutable = false (_shared/proposals.ts). The learning loop's schema omits the key
-- altogether. All four of those guards exist to stop the SYSTEM loosening its own core rules on the
-- strength of engagement numbers, and all four still stand. None of them was ever meant to stop
-- Josh. There is no constraint on the row itself, so a migration is the route: in git, reviewable,
-- and it leaves a readable trail where an ad-hoc UPDATE would leave "v2, (no reason recorded)".
--
-- WHAT CHANGED, AND THE EVIDENCE BEHIND IT. R1 used to pass a post only when "only Josh was in that
-- room and had that conversation". On 8 December six drafts on moment 171 (169, 170, 171, 175, 177,
-- 178) all failed the anyone_else check, every one of them for the same reason: the only
-- first-person content was an observation, an opinion or a stated practice rather than an instance.
-- His new R1 admits that category when it commits him to something falsifiable. The gate's rubric
-- in _shared/prompts.ts moves with this, in the same commit -- a rule the judge is not asked would
-- be decoration, and core_rules is in GATING_SECTIONS, so leaving the rubric as it was would have
-- handed the judge two contradictory instructions.
--
-- R2 is widened in what it NAMES rather than in what it allows: "figure" and "account of something
-- Josh did, saw or was told" were always enforced, and now they are written down. One limb of it was
-- aspirational until this commit -- verifyAddition in _shared/claims.ts checked figures, quotes and
-- first-person accounts but never names, while two comments claimed it did. Closed alongside this.

update public.library_sections
set body = E'# Core rules\n\nThese two are not open to adjustment by the learning loop, whatever the numbers say.\n\n## R1 - The lived experience test (clause 1)\nCould anyone else have written this? A post passes if it draws on a specific instance of something\nJosh did, measured, saw or was told, or if it is a framework, how-to or opinion written for the\nreader in the audience section and takes a position that could turn out wrong. Agreeing with common\nadvice, or hedging until there is no claim left to test, fails.\n\n## R2 - No fabrication (clauses 5.4, 9.4)\nEvery factual claim, figure, quote, name and account of something Josh did, saw or was told must\ntrace to the idea bank entry, and every name must also be cleared. The writer may add reasoning,\nargument, an implication or a general example, each marked with a one-line reason, but may never\nfill in a missing detail or add a figure (even in words), a quote, an uncleared name or an account\ninvolving Josh.\n'
where key = 'core_rules';

-- The snapshot trigger (0004_reference_library.sql) writes the history row with reason = null,
-- because a trigger cannot know why. proposals.ts back-fills it on the approved-proposal path and
-- records what happens when nothing does: "the rollback list read 'v5 v4 v3'". Do it by hand here,
-- against whichever version the bump just produced rather than a hardcoded 2.
update public.library_section_versions v
set reason = 'R1 and R2 reworded by Josh, his own wording, email of 10 December 2026'
where v.key = 'core_rules'
  and v.version = (select s.version from public.library_sections s where s.key = 'core_rules');
