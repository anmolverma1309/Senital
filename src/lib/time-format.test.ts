import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDashboardClock, formatTimestampIST } from "./time-format.ts";

test("dashboard clock formats a fixed UTC instant in India Standard Time", () => {
  const instant = new Date("2026-10-22T11:20:21.000Z");

  assert.equal(formatDashboardClock(instant), "16:50:21");
});

test("dashboard clock keeps UTC input instants unchanged", () => {
  const instant = new Date("2026-10-22T00:00:00.000Z");
  const before = instant.toISOString();

  formatDashboardClock(instant);

  assert.equal(instant.toISOString(), before);
  assert.equal(formatDashboardClock(instant), "05:30:00");
});

test("event timestamp formatter labels the fixed UTC instant in IST with the +05:30 offset", () => {
  const instant = new Date("2026-10-22T00:00:00.000Z");
  const before = instant.toISOString();

  assert.equal(formatTimestampIST(instant), "22 Oct 2026, 05:30:00 IST");
  assert.equal(instant.toISOString(), before);
});
