/**
 * Building the MCP server, shared by both transports.
 *
 * index.mjs speaks stdio to a Claude Code process on this machine. http.mjs speaks Streamable HTTP
 * to anyone holding a token. They are two doors into ONE set of tools, and this is the only place
 * that turns a tool definition into a registered handler — so a change to how errors surface, or
 * how a value is rendered, cannot apply to one door and not the other.
 *
 * That mattered the moment there was a second door. Everything else in this build that had two
 * readers of one thing eventually disagreed.
 */

import { INSTRUCTIONS } from "./instructions.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DbError } from "./db.mjs";
import { assertUniqueNames } from "./tools/index.mjs";
import { annotationsFor } from "./auth.mjs";
import { promptsFor } from "./prompts.mjs";
import { resourcesFor } from "./resources.mjs";

export const NAME = "content-system";
export const VERSION = "0.1.0";

/**
 * MCP carries a tool's failure as a normal result with isError set, not as a protocol error.
 * That distinction matters: a protocol error is the server saying "I am broken", which ends the
 * exchange, while isError is a tool saying "that did not work, here is why", which the model can
 * read and act on. Almost everything that goes wrong here is the second kind.
 *
 * @param onCall optional audit hook, called with (name, ok, ms, why) after every invocation.
 *               `why` is the error text, and only on a failure.
 */
/**
 * Arguments a tool does not declare.
 *
 * Exported because the MCP SDK parses `params.arguments` against the zod shape BEFORE a handler
 * runs, and a non-strict zod object STRIPS what it does not recognise. So by the time wrap() sees
 * the arguments the unknown key is already gone — which is exactly why this went unnoticed. The
 * only place the real request still exists is the raw body, so http.mjs checks there and calls
 * this, rather than either of them deciding for itself what counts as unknown.
 */
export function unknownArguments(tool, args) {
  const declared = Object.keys(tool?.config?.inputSchema ?? {});
  return Object.keys(args ?? {}).filter((k) => !declared.includes(k));
}

/** The refusal, worded once, because two callers raise it. */
export function unknownArgumentMessage(tool, unknown) {
  const declared = Object.keys(tool?.config?.inputSchema ?? {});
  return `${tool.name} has no argument ${unknown.map((k) => `"${k}"`).join(", ")}. ` +
    (declared.length > 0
      ? `It takes: ${declared.join(", ")}. A name it does not know is dropped rather than applied, ` +
        "so the answer would have looked right and been wrong."
      : "It takes no arguments.");
}

export function wrap(tool, context, onCall) {
  return async (args) => {
    const started = Date.now();
    try {
      /*
       * THE UNKNOWN-ARGUMENT CHECK IS NOT HERE, AND MUST NOT BE PUT BACK.
       *
       * It was, for a day, and it did the opposite of its job in both directions.
       *
       * For a tool that declares arguments it was dead code: the SDK parses `params.arguments`
       * against the zod shape before this runs, and a non-strict object strips what it does not
       * recognise, so `unknown` was always empty. The real check reads the raw request body in
       * http.mjs, before the transport, and calls `unknownArguments` above.
       *
       * For a tool that declares NO arguments it was worse than dead. The SDK invokes a
       * zero-argument tool's callback as `(extra)` rather than `(args, extra)`, so `args` here was
       * the SDK's own context — `signal`, `sessionId`, `_meta`, `sendNotification`, `requestId` —
       * and with nothing declared, every one of those counted as an argument the tool does not
       * have. All eight zero-argument tools failed on stdio: `health`, `system_status`,
       * `next_action`, `next_work`, `get_learning_brief`, `session_tracking_status`,
       * `refresh_sentinels`, `export_bank`.
       *
       * Those are the four entry points CLAUDE.md tells every session to call, and the two it
       * names for when something looks wrong. `node index.mjs --check` passed throughout, because
       * it calls the handlers directly and never goes through the transport.
       *
       * So: nothing is checked here. The stdio path accepts an unknown argument silently, which is
       * a known and recorded gap, and a smaller one than refusing `health`.
       */
      const value = await tool.handler(args ?? {}, context);
      onCall?.(tool.name, true, Date.now() - started);
      return {
        content: [{
          type: "text",
          text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
        }],
      };
    } catch (err) {
      const message = err instanceof DbError
        ? err.message
        : `${tool.name} failed: ${err?.message ?? String(err)}`;
      /*
       * THE REASON GOES WITH IT.
       *
       * This used to call `onCall?.(tool.name, false, ms)` and drop `err` on the floor, so the audit
       * row said a tool failed and nothing about why. On 9 December that cost a diagnosis: six
       * `create_draft` failures on Josh's connector could be seen, counted and timed, and the only
       * way to find out what they were was to reason from how long they took.
       *
       * A failure nobody can read is most of the way to a failure nobody noticed, which is the
       * defect this repository keeps finding. The message is already built for the caller one line
       * down; the audit gets the same text.
       */
      onCall?.(tool.name, false, Date.now() - started, message);
      return { content: [{ type: "text", text: message }], isError: true };
    }
  };
}

/**
 * @param context  { db, url } handed to every tool
 * @param list     which tools to register. The HTTP door passes a scoped subset; stdio passes all.
 * @param onCall   audit hook
 */
/**
 * Put the unknown-argument check in front of a transport.
 *
 * WHY A TRANSPORT AND NOT THE DISPATCH
 *
 * The check cannot live in wrap(): see the comment there. The SDK parses `params.arguments` against
 * the zod shape before a handler runs and a non-strict object strips what it does not recognise, so
 * the only place the caller's real request still exists is the message as it arrived. http.mjs has
 * always read the raw body for this reason. stdio had nothing, and silently dropped the argument —
 * recorded as a known gap this morning, which is a poor place to leave it, because stdio is the
 * path anyone running this repo locally uses.
 *
 * It cannot be fixed through the schema either. `registerTool` takes a ZodRawShape and builds
 * `z.object(shape)` itself, so there is nowhere to apply `.strict()`.
 *
 * So the message is inspected on the way in, which is the same position and the same wording as the
 * HTTP check. A `tools/call` naming an argument the tool does not declare is answered here and
 * never reaches the server; everything else is passed through untouched.
 *
 * Reported as a tool result with isError, not a protocol error. A protocol error ends the exchange;
 * this is a caller who used the wrong name and can read the right one and retry.
 */
/*
 * CALLED AFTER connect(), AND THAT ORDER IS THE WHOLE TRICK.
 *
 * The first attempt defined `onmessage` as a getter returning a live closure, so the guard would be
 * in place whenever the SDK assigned its handler. That produced an infinite loop and the server
 * answered nothing at all — not even `initialize`.
 *
 * The SDK chains rather than assigns: it reads the existing `onmessage`, then installs a handler
 * that calls what it read. Reading a getter that returns a closure over the variable the setter
 * writes means the SDK's handler ends up calling itself. The trace was the same message arriving
 * three times with a live downstream, which is a cycle, not a dropped message.
 *
 * So the handler is read ONCE, after the server has finished connecting, and replaced with a plain
 * function. Nothing is live, nothing is re-entrant.
 */
export function guardMessages(transport, list) {
  const downstream = transport.onmessage;

  transport.onmessage = (message, extra) => {
    if (message?.method === "tools/call" && message?.id !== undefined) {
      const tool = list.find((t) => t.name === message?.params?.name);
      if (tool) {
        const unknown = unknownArguments(tool, message?.params?.arguments);
        if (unknown.length > 0) {
          // A tool result with isError, not a protocol error — the same choice wrap() makes, and
          // the same wording http.mjs sends. The caller can read the right name and retry.
          transport.send({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              isError: true,
              content: [{ type: "text", text: unknownArgumentMessage(tool, unknown) }],
            },
          });
          return;
        }
      }
    }
    downstream?.(message, extra);
  };

  return transport;
}

export function build(context, list, onCall) {
  // Instructions are read by every Claude client before the first message, which makes them the one
  // place conversational behaviour can live without anyone configuring anything. See instructions.mjs.
  const server = new McpServer({ name: NAME, version: VERSION }, { instructions: INSTRUCTIONS });

  for (const tool of assertUniqueNames(list)) {
    // Annotations are attached HERE rather than written into each tool's config, so they are
    // derived from one list instead of hand-maintained in 24 places. A client uses them to decide
    // what to auto-approve; getting one wrong means something that writes to the bank stops asking.
    server.registerTool(
      tool.name,
      { ...tool.config, annotations: { ...annotationsFor(tool.name), ...tool.config.annotations } },
      wrap(tool, context, onCall),
    );
  }

  /*
   * Prompts and resources are registered HERE, inside build(), and that placement is load-bearing.
   *
   * registerPrompt and registerResource call registerCapabilities, which throws outright after
   * connect(): "Cannot register capabilities after connecting to transport". Both callers already
   * connect after build() returns, so this is safe — but moving either registration out of this
   * function would break the server at runtime rather than at import.
   */
  for (const p of promptsFor(context)) {
    server.registerPrompt(p.name, p.config, p.cb);
  }

  for (const r of resourcesFor(context)) {
    server.registerResource(r.name, r.uri, r.config, r.read);
  }

  return server;
}
