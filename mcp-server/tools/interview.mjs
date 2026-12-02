/**
 * The interview, and capture, from wherever Claude is running.
 *
 * WHY THESE EXIST
 *
 * Josh connected the MCP, and his own session told him:
 *
 *   Waiting on an interview with you (6). All came from call transcripts.
 *
 * There was no tool that could take an answer. Nine tools mentioned interviews and every one of them
 * only read. So the system could show him the question and not hear him — while Telegram, the only
 * surface that could hear him, was not reaching him. Both halves worked and the pair did nothing.
 *
 * All six questions expired at seven days and parked. That is every call transcript he has sent.
 *
 * WHAT THIS COMPLETES
 *
 * With these three, the whole pipeline runs from a client that has no shell, no repository and no
 * Telegram:
 *
 *   capture_thought   -> a moment, and its first question
 *   next_interview_question / answer_interview -> the conversation
 *   submit_extraction -> material          (already existed)
 *   create_draft      -> a post            (already existed)
 *   record_gate_verdict -> judged          (already existed)
 *
 * WHY THEY POST RATHER THAN WRITE
 *
 * Same reason submit_extraction does, and worth restating because it is the property that makes
 * handing these to a model safe: content_mcp holds INSERT on drafts, gate_runs and library_proposals
 * and nothing else. Not moments, not raw_inputs, not interview_turns. A confused model gets a
 * permission error instead of a corrupted idea bank. The model call moved off the server; the write
 * authority never did.
 */

import { z } from "zod";

/** One door, so the key check and the error shape are written once. */
async function post(url, contextKey, payload) {
  // From the context first. On the hosted connector the key lives in the env object the edge
  // function builds, not in process.env, so reading process.env alone made every write from
  // Claude Desktop and claude.ai fail with "not set" while the local server worked.
  const key = contextKey ?? process.env.CONTENT_MCP_KEY;
  if (!key) throw new Error("CONTENT_MCP_KEY is not set, so nothing can be submitted.");

  const res = await fetch(`${url}/functions/v1/cc-submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body.error ?? JSON.stringify(body).slice(0, 300);
    throw new Error(`${detail}${body.next ? `\n\n${body.next}` : ""}`);
  }
  return body;
}

export const interviewTools = [
  {
    name: "capture_thought",
    config: {
      title: "Put a thought into the idea bank",
      description:
        "Capture something that happened to Josh — a scene, a line someone said, a thing that " +
        "changed his mind — and start its interview. This is the only door now, and the reply " +
        "carries the first question so the conversation simply continues. " +
        "Capture his OWN words as closely as you can: everything downstream is checked against " +
        "this text span by span, and a tidied-up paraphrase is a worse source than a rough " +
        "sentence. Do not capture questions, instructions or your own summaries. " +
        "Every idea gets a short name, which is how it is found and referred to afterwards. DO NOT " +
        "ASK FOR ONE: if they said what to call it, pass that as name; otherwise leave name out and " +
        "the system derives a handle from their own words. The reply carries the name it used and " +
        "the FIRST interview question: tell them both, ask the question, then pass their answer to " +
        "answer_interview. If the name is wrong they say so, and you call name_idea. " +
        "The interview happens in the session: ask what comes back, and pass his answer to " +
        "answer_interview exactly as he said it. " +
        "THE REPLY ALSO CARRIES `resembles`: whether he has used some of these exact words in an " +
        "earlier idea. If it names one, say so in passing and let HIM decide — a second angle on " +
        "the same material is normal and a retelling is not, and only he can tell them apart. " +
        "Never park or kill anything over it, and read its `means` before repeating it. " +
        "A `checked: 0` means nothing was compared, which is not the same as nothing found.",
      inputSchema: {
        text: z.string().min(1).describe(
          "What happened, in his words. A fragment is fine — the interview is what fills it out.",
        ),
        name: z.string().min(1).max(80).optional().describe(
          "Only if they said what to call it, in their words. Leave it out otherwise — never invent " +
          "one, and never ask for one.",
        ),
        interview: z.boolean().optional().describe(
          "Leave this out almost always: the writing mode decides, and in `interviewed` mode the " +
          "reply carrying a question is the whole point. Pass false ONLY when this capture is one " +
          "answer among several that must each become their own idea — the weekly sweep, where " +
          "five answers are five ideas and starting five interviews at once would leave all five " +
          "shallow. With false, nothing is asked and the idea waits at `captured`.",
        ),
        source: z.enum(["raw_capture", "prompted_session"]).optional().describe(
          "Which door it came through. Leave it out for anything he brought you. " +
          "`prompted_session` means the system asked and he answered — a sweep, a sitting — and it " +
          "is not cosmetic: an idea marked that way may later be interviewed with sets 3 and 4, " +
          "the longer sitting and the thirty prompts, which clause 6 reserves for exactly that case.",
        ),
      },
    },
    async handler(args, { url, key }) {
      return await post(url, key, {
        kind: "capture",
        text: args.text,
        name: args.name ?? "",
        ...(args.interview === false ? { interview: false } : {}),
        ...(args.source ? { source: args.source } : {}),
      });
    },
  },

  {
    name: "start_sweep",
    config: {
      title: "Open the weekly sweep — his five questions about the week",
      description:
        "Josh's own set 2: five questions written to get usable ideas out of an ordinary week " +
        "where nothing dramatic happened. Returns them IN ORDER, in his words. He asked for this " +
        "on 29 November — \"it asks me a series of questions about the last week or so and turns " +
        "my answers into ideas\" — and nothing had asked them since 9 October. " +
        "HOW TO RUN IT: one question per message, as written, never paraphrased. Capture each " +
        "answer with capture_thought using `interview: false` and `source: \"prompted_session\"`, " +
        "so five answers become five ideas instead of five half-finished interviews. Do not ask " +
        "follow-ups during the sweep — that is what the interview afterwards is for. " +
        "If he has no answer to one, move on; a \"nothing\" is not worth capturing and skipping is " +
        "the expected case for at least one of the five. " +
        "When you are done call finish_sweep, then read back what came out by name and let him " +
        "pick one to dig into. Ten minutes is the whole budget he asked for.",
      inputSchema: {},
    },
    async handler(_args, { url, key }) {
      return await post(url, key, { kind: "sweep_start" });
    },
  },

  {
    name: "finish_sweep",
    config: {
      title: "Close the sweep and tell the question bank what earned its keep",
      description:
        "Call this once at the end of a sweep. It records which of his questions were actually " +
        "put to him and which of those produced an idea, which is the only signal the question " +
        "bank has: a question asked repeatedly that produces nothing is eventually reworded. " +
        "Pass the keys you ASKED, not all five — a sweep he stopped after two must not report " +
        "five, because an inflated count would reword questions that never had a fair hearing. " +
        "`produced` must be a subset of `asked`.",
      inputSchema: {
        asked: z.array(z.string()).min(1).describe(
          "The `key` of every question you actually put to him, including ones he had no answer to.",
        ),
        produced: z.array(z.string()).optional().describe(
          "The keys of the questions whose answers became an idea. Leave out or empty if none did " +
          "— a quiet week is a real outcome and recording it honestly is what makes the counts " +
          "worth anything.",
        ),
        moments: z.array(z.number().int().positive()).optional().describe(
          "The moment_id of each idea the sweep created, as capture_thought returned them.",
        ),
      },
    },
    async handler(args, { url, key }) {
      return await post(url, key, {
        kind: "sweep_close",
        asked: args.asked,
        produced: args.produced ?? [],
        moments: args.moments ?? [],
      });
    },
  },

  {
    name: "name_idea",
    config: {
      title: "Name or rename an idea",
      description:
        "Change what an idea is called, when the person says it should be called something else " +
        "(\"call it X\", \"that one should be the CFO thing\"). Use their words exactly; never " +
        "rename an idea on your own initiative. Naming an idea that somehow has no name also starts " +
        "its interview. Names are unique among live ideas and under 80 characters; a refusal says why.",
      inputSchema: {
        moment_id: z.number().int().describe("The idea to name (its id from list_moments)"),
        name: z.string().min(1).max(80).describe("What they said to call it, exactly"),
      },
    },
    async handler(args, { url, key }) {
      return await post(url, key, { kind: "name", moment_id: args.moment_id, name: args.name });
    },
  },

  {
    name: "next_interview_question",
    config: {
      title: "Get the open interview question for a moment",
      description:
        "Returns the question waiting on a moment, asking a new one if the last turn was an " +
        "answer. Use this on anything at status 'captured' or 'half_mined' — list_moments will " +
        "show you which. Calling it twice does NOT spend two questions: an already-open question " +
        "comes back as it is, because the budget is eight for the whole interview (5.8). " +
        "Read the question to Josh in his own words rather than paraphrasing it; it was chosen " +
        "against the prompt set he wrote.",
      inputSchema: {
        moment_id: z.number().int().describe("The moment to interview about"),
      },
    },
    async handler(args, { url, key }) {
      return await post(url, key, { kind: "interview_next", moment_id: args.moment_id });
    },
  },

  {
    name: "answer_interview",
    config: {
      title: "Answer an interview question, and get the next one",
      description:
        "Records Josh's answer and returns whatever comes next — another question, or the news " +
        "that the interview is finished and extraction has been queued. " +
        "SUBMIT WHAT HE ACTUALLY SAID. Do not tidy it, do not complete his sentences, and do not " +
        "add the detail you think he meant: this text becomes the source every later claim is " +
        "verified against, so an improvement here is a fabrication three steps downstream. " +
        "If he did not answer the question, say so in his words rather than inventing an answer.",
      inputSchema: {
        moment_id: z.number().int().describe("The moment being interviewed"),
        answer: z.string().min(1).describe("His answer, verbatim"),
      },
    },
    async handler(args, { url, key }) {
      return await post(url, key, {
        kind: "interview_answer",
        moment_id: args.moment_id,
        answer: args.answer,
      });
    },
  },
];
