/**
 * A busy provider must cost seconds, not a person's afternoon.
 *
 * Josh's interview questions took an average of 5.6 attempts and up to 23 minutes 39 seconds on
 * 22 September, every one of them a gemini 503 that was over within a second. These cover the two
 * decisions behind the fix, imported from the module that makes them rather than restated here.
 */

import { assertEquals } from "jsr:@std/assert@1";
import {
  clampCompletion,
  COMPAT,
  isTransient,
  retryableStatus,
  shouldHandOver,
} from "./llm.ts";
import { assertThrows } from "jsr:@std/assert@1";

Deno.test("a busy or rate-limited provider is retried; a refused request is not", () => {
  assertEquals(retryableStatus(503), true, "gemini's overloaded response, the one Josh hit");
  assertEquals(retryableStatus(429), true, "rate limited");
  assertEquals(retryableStatus(500), true);
  assertEquals(retryableStatus(502), true);

  assertEquals(retryableStatus(400), false, "a malformed request fails the same however long we wait");
  assertEquals(retryableStatus(404), false);
  assertEquals(retryableStatus(200), false);
});

Deno.test("another provider is tried only when this one FAILED", () => {
  assertEquals(shouldHandOver("TRANSIENT gemini 503: overloaded"), true);
  assertEquals(shouldHandOver("TRANSIENT gemini 429 (tried 4 keys): rate limited"), true);
  assertEquals(shouldHandOver("TRANSIENT openrouter 402: insufficient credits"), true);

  // These come back identically from every provider, so handing over would turn one clear failure
  // into three slow ones.
  assertEquals(shouldHandOver("gemini 400: json_schema is invalid"), false);
  assertEquals(shouldHandOver("gemini returned no content"), false);
  assertEquals(shouldHandOver("could not create moment: null value in column"), false);
});

/*
 * JOSH, 8 DECEMBER 2026: "Some are failing. The requests are too big for Groq's free plan limit, so
 * [two] posts from 4 and 5 December got no comments at all."
 *
 * Two separate defects produced that, and these cover both. They are written against the REAL Groq
 * entry in COMPAT rather than a fixture, because the whole failure was arithmetic between a real
 * prompt size and a real budget — a fixture with made-up numbers would pass whatever the code did.
 */

Deno.test("a request refused for its SIZE hands over; the next provider has another ceiling", () => {
  // This is the exact status Groq answered with, and it used to stop the chain dead.
  assertEquals(isTransient(413, "Request too large for model `openai/gpt-oss-120b`"), true);
  assertEquals(
    shouldHandOver("TRANSIENT groq 413: Request too large ... tokens per minute (TPM): Limit 8000"),
    true,
    "OpenRouter and Hugging Face were never reached because this was false",
  );

  // And it must NOT be retried in place: the identical request meets the identical ceiling.
  assertEquals(retryableStatus(413), false, "an over-size request is over-size on the second try too");
});

Deno.test("a prompt over the provider's whole budget is refused BEFORE it is sent", () => {
  // The commenting library view inline, which is what the comment worker actually sends. Measured
  // at 30,139 characters on 8 December; the exact figure does not matter, only that it is over.
  const oversize = "x".repeat(30_139);

  const err = assertThrows(
    () => clampCompletion(COMPAT.groq, oversize, [{ role: "user", content: "a post" }], 1200),
    Error,
  );

  // Marked for handover, or refusing early would be worse than sending: the run would die here.
  assertEquals(shouldHandOver(err.message), true, "a refusal that kills the run is not an improvement");
  assertEquals(
    err.message.includes("413"),
    true,
    "it should name the status Groq would have answered, so the log reads the same either way",
  );

  // THE REGRESSION THIS PINS: it used to return 256 here and post the request anyway.
  assertEquals(
    typeof clampCompletion(COMPAT.groq, "a short prompt", [], 1200),
    "number",
    "a prompt that fits must still be served",
  );
});

Deno.test("a provider with no per-minute budget is never refused for size", () => {
  // Gemini caps REQUESTS per day, not tokens per minute, so the same prompt must sail through. This
  // is what makes the handover above worth anything.
  const oversize = "x".repeat(30_139);
  const got = clampCompletion(COMPAT.gemini, oversize, [{ role: "user", content: "a post" }], 1200);
  assertEquals(got >= 1200, true, `gemini has no tpmBudget, so nothing should be clamped: got ${got}`);
});
