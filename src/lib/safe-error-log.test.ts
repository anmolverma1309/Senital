import assert from "node:assert/strict";
import test from "node:test";
import { logSafeError } from "./safe-error-log.ts";

test("safe error logging records only the validated error class", () => {
  const calls: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => calls.push(args);
  try {
    logSafeError("server_request_failed", new Error("SMTP password: private-value"));
    logSafeError("server_request_failed", {
      name: "Bad\nvalue",
      message: "database response with sensitive details",
    });
  } finally {
    console.error = original;
  }

  assert.deepEqual(calls, [
    ["server_request_failed", { errorType: "Error" }],
    ["server_request_failed", { errorType: "UnknownError" }],
  ]);
});
