/**
 * Claude Code session tracking, set up and watched through the connector (4.4).
 *
 * The connector runs on a server and cannot open ~/.claude/projects on anybody's laptop — that is
 * why scan_sessions is local-only. What it CAN do is hand out the scanner and receive what the
 * scanner sends. So:
 *
 *   setup_session_tracking    the commands that download the scanner and schedule it on this machine
 *   session_tracking_status   which machines have reported in, when, and what reached the idea bank
 *
 * The scanner itself is cc-agent/scanner.mjs, served by http.mjs. Its reports land as
 * `session_scan` events, one per run, including the runs that found nothing — the only way to tell a
 * quiet week from a broken reader.
 */

import { z } from "zod";

// The constants come from the scanner itself, so these descriptions cannot drift from what it does.
import {
  CALIBRATION_DAYS,
  EVERY_HOURS,
  READ_PER_WEEK,
} from "../../cc-agent/index.mjs";

/**
 * One setting, by key, or `null` when it cannot be read.
 *
 * NULL RATHER THAN A FALLBACK NUMBER, deliberately. This is used to tell Josh what the daily cap
 * is, and the whole reason it stopped being the literal `3` is that a stated number which might be
 * wrong is worse than no number. A caller with no database gets a sentence without a figure in it,
 * not a figure from memory.
 */
async function setting(db, key) {
  if (!db?.select) return null;
  try {
    const [row] = await db.select("settings", { select: "value", key: `eq.${key}`, limit: 1 });
    return row?.value ?? null;
  } catch {
    return null;
  }
}

const PLACEHOLDER = "<YOUR_MCP_WRITE_TOKEN>";

function commandsFor(platform, endpoint, token) {
  const files = ["scanner.mjs", "index.mjs"];
  if (platform === "windows") {
    return [
      `$d = "$env:USERPROFILE\\.claude\\content-system\\download"; New-Item -ItemType Directory -Force $d | Out-Null`,
      ...files.map((f) => `Invoke-WebRequest -UseBasicParsing "${endpoint}/scanner/${f}" -OutFile "$d\\${f}"`),
      `node "$d\\scanner.mjs" --install --url "${endpoint}" --token "${token}"`,
    ];
  }
  return [
    `d="$HOME/.claude/content-system/download" && mkdir -p "$d"`,
    ...files.map((f) => `curl -fsSL "${endpoint}/scanner/${f}" -o "$d/${f}"`),
    `node "$d/scanner.mjs" --install --url "${endpoint}" --token "${token}"`,
  ];
}

export const trackingTools = [
  {
    name: "setup_session_tracking",
    config: {
      title: "Track this machine's Claude Code sessions",
      description:
        "Set up automatic reading of Claude Code sessions on the machine the person is using. " +
        "Returns shell commands that download a small scanner from this connector and schedule it " +
        "every 2 hours. The scanner reads ~/.claude/projects locally, sets its own bar from that " +
        "machine's last 30 days, and sends a short digest of the few sessions with enough of the " +
        "person's own thinking in them to be worth reading (their words and what was decided — " +
        "never code, tool output or the logs). It does not judge whether a session is interesting; " +
        "a model on the server does that, against who he writes for. Every run reports in, " +
        "so session_tracking_status shows the machine even on a quiet day. " +
        "IN CLAUDE CODE: run the commands yourself in the shell for the given platform, then call " +
        "session_tracking_status. IN CLAUDE DESKTOP OR CLAUDE.AI there is no shell: show the " +
        "commands and ask the person to paste them into a terminal on the computer they use " +
        "Claude Code on. Needs Node 18 or newer on that machine.",
      inputSchema: {
        platform: z.enum(["windows", "mac", "linux"]).optional().describe(
          "The operating system of the machine to track. Omit to get all three.",
        ),
      },
    },

    async handler(args, context) {
      const endpoint = context.endpoint ??
        (process.env.CONTENT_SYSTEM_MCP_URL ?? `${String(context.url ?? "").replace(/\/+$/, "")}/functions/v1/mcp`);
      const token = context.token ?? process.env.MCP_WRITE_TOKEN ?? PLACEHOLDER;

      // The live cap rather than the number 3: it is a setting, and a tool that states a setting
      // from memory is a second copy of it. `null` when it cannot be read, and the sentence below
      // then carries no figure rather than a remembered one.
      const dailyCap = await setting(context.db, "cc_candidates_per_day");

      const platforms = args.platform ? [args.platform] : ["windows", "mac", "linux"];
      const commands = Object.fromEntries(
        platforms.map((p) => [p, commandsFor(p, endpoint, token)]),
      );

      return {
        shell: { windows: "PowerShell", mac: "zsh / bash", linux: "bash" },
        commands,
        token_filled_in: token !== PLACEHOLDER,
        /*
         * DERIVED, not written down. These three sentences said "about 2 a week", "the last 30
         * days" and "3 new ideas a day" as prose, so they described the old selector to whoever
         * installed the new one — three statements that could be wrong and nothing to make them
         * right. They now come from the constants and the live setting.
         */
        what_it_does: [
          "Downloads scanner.mjs and index.mjs into ~/.claude/content-system/.",
          `Scores the last ${CALIBRATION_DAYS} days of sessions to choose this machine's bar ` +
          `(about ${READ_PER_WEEK} a week are sent for the server to read).`,
          `Schedules itself every ${EVERY_HOURS} hours (Task Scheduler on Windows, launchd on ` +
          `Mac, cron on Linux).`,
          "Runs once straight away, so session_tracking_status shows the machine within a minute.",
        ],
        privacy: "Session logs never leave the machine. Only a digest of what Josh SAID is sent — " +
          "no code, no tool output, no file contents. The local filter judges only whether there " +
          "is enough of his own prose to be worth reading; whether his reader would care is " +
          "decided on the server, which also caps how many new ideas a day reach him" +
          (dailyCap == null ? "." : ` — currently ${dailyCap}.`),
        undo: "node ~/.claude/content-system/scanner.mjs --uninstall",
        note: token === PLACEHOLDER
          ? `Replace ${PLACEHOLDER} with the connector's write token before running.`
          : "The token in these commands is the one this connection is using. Treat it as a password.",
      };
    },
  },

  {
    name: "session_tracking_status",
    config: {
      title: "Which machines are tracking Claude Code sessions",
      description:
        "Is Claude Code session tracking working? One row per machine that has reported in: when " +
        "it last ran, how many sessions it read, how many cleared its bar, and whether anything " +
        "was sent. Also lists the ideas that have reached the idea bank from Claude Code sessions. " +
        "A machine that has not reported in for more than 6 hours is marked stale — its schedule " +
        "has probably stopped.",
      inputSchema: {},
    },

    async handler(_args, context) {
      const events = await context.db.select("system_events", {
        select: "created_at,severity,detail",
        kind: "eq.session_scan",
        order: "created_at.desc",
        limit: 500,
      });

      const machines = new Map();
      for (const e of events) {
        const d = e.detail ?? {};
        const name = d.machine ?? "unknown";
        const m = machines.get(name) ?? {
          machine: name,
          platform: d.platform ?? null,
          last_run: e.created_at,
          last_result: {
            sessions_read: d.sessions_changed,
            passed_bar: d.passed,
            queued: d.queued,
            /*
             * The three reasons a run was quiet, which arrived as one number until 4 December.
             * `below_floor` means those sessions had too little of his own prose to be worth a
             * model read; `below_bar` means they had enough and this machine's bar sits above
             * them — only the second is a reason to recalibrate. `still_open` means he is in the
             * middle of them, which is neither.
             */
            below_floor: d.below_floor ?? null,
            below_bar: d.below_bar ?? null,
            unreadable: d.unreadable ?? null,
            still_open: d.still_open ?? null,
            error: d.error ?? null,
          },
          bar: d.bar,
          bar_calibrated: d.calibrated ?? false,
          // Which selector set that bar. A bar from before 4 December is on a different scale and
          // the two numbers are not comparable; `null` means an old scanner that never said.
          selector: d.selector ?? null,
          highest_score_last_run: d.highest_score,
          runs: 0,
          sessions_read_total: 0,
          sent_total: 0,
        };
        // The newest report may not carry a bar (an older scanner, or a hand-made report), so the
        // bar shown is the most recent one that did.
        if (m.bar == null && typeof d.bar === "number") m.bar = d.bar;
        m.runs += 1;
        m.sessions_read_total += Number(d.sessions_changed ?? 0);
        m.sent_total += Number(d.queued ?? 0);
        machines.set(name, m);
      }

      const staleAfter = Date.now() - 6 * 3600_000;
      const rows = [...machines.values()].map((m) => ({
        ...m,
        stale: new Date(m.last_run).getTime() < staleAfter,
      }));

      /*
       * WHAT THE SERVER JUDGE DID WITH THEM — the other half of the loop, and it did not exist.
       *
       * A machine could report "sent 3" and the idea bank could stay empty, and there was no way
       * to tell whether the judge had read them and said no, or whether the daily cap was full, or
       * whether the digests never arrived. Three different problems, one silence. `triage_judged`
       * fires on every judged digest INCLUDING the zero-candidate ones, which is the case that
       * could never be seen before, and it carries the local score beside the outcome — so "the
       * laptop passed it and the prompt rejected it" is finally a readable fact.
       */
      const judged = await context.db.select("system_events", {
        select: "created_at,detail",
        kind: "in.(triage_judged,triage_capped)",
        order: "created_at.desc",
        limit: 60,
      });

      const reads = judged
        .filter((e) => (e.detail ?? {}).source === "claude_code" || (e.detail ?? {}).cap != null)
        .slice(0, 20)
        .map((e) => {
          const d = e.detail ?? {};
          return d.cap != null
            ? { at: e.created_at, capped: true, cap: d.cap }
            : {
              at: e.created_at,
              session: d.source_ref ?? null,
              local_score: d.local_score ?? null,
              offered: d.offered ?? null,
              surfaced: d.surfaced ?? null,
              library_version: d.library_version ?? null,
            };
        });

      const ideas = (await context.db.select("moments", {
        select: "id,title,status,captured_at,source_ref,killed",
        source: "eq.claude_code",
        order: "captured_at.desc",
        limit: 50,
      })).filter((m) => !/^fx-|fixture/.test(String(m.source_ref ?? "")));

      return {
        tracking: rows.length > 0,
        machines: rows,
        what_the_judge_did: reads,
        how_to_read_the_judge: reads.length === 0
          ? "No digest has been judged yet, so nothing here says whether the prompt or the local " +
            "filter is the constraint."
          : "A row with a high local_score and surfaced: 0 is the PROMPT saying no, not a quiet " +
            "machine. Rows clustered just above the bar with surfaced: 0 suggest the local bar is " +
            "too low rather than the prompt too strict. `capped: true` means digests were not " +
            "judged at all that run.",
        ideas_from_sessions: ideas.map((m) => ({
          name: m.title ?? null,
          status: m.status,
          captured_at: m.captured_at,
          session: m.source_ref,
          killed: m.killed,
        })),
        note: rows.length === 0
          ? "No machine has reported in. Call setup_session_tracking on the machine Claude Code is used on."
          : "Most runs send nothing, which is intended: a session has to carry enough of his own " +
            "thinking to be worth reading, and then the judge on the server has to find something " +
            "in it his reader could act on. Anything sent is triaged within about 15 minutes and " +
            "still needs an interview before it can be drafted.",
      };
    },
  },
];
