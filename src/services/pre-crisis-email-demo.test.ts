import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPreCrisisEmailDemoScenario, runPreCrisisEmailDemo } from "./pre-crisis-email-demo.ts";

const fixedNow = new Date("2026-10-22T00:00:00.000Z");

function dependencies(overrides: Partial<Parameters<typeof runPreCrisisEmailDemo>[1]> = {}) {
  const order: string[] = [];
  const sent: Parameters<Parameters<typeof runPreCrisisEmailDemo>[1]["sendDemoEmail"]>[0][] = [];
  return {
    order,
    sent,
    authorize: async (token: string) => {
      order.push("authorize");
      assert.equal(token, "valid-test-token");
    },
    persistAlert: async () => {
      order.push("persist");
      return "inserted" as const;
    },
    sendDemoEmail: async (demo: (typeof sent)[number]) => {
      order.push("send");
      sent.push(demo);
      return { provider: "gmail" };
    },
    now: () => fixedNow,
    ...overrides,
  };
}

const context = { isDevelopment: true, accessToken: "valid-test-token" };

test("fixed demo scenario is deterministic, simulated, and evaluates through the unchanged threshold", () => {
  const first = buildPreCrisisEmailDemoScenario(fixedNow.toISOString());
  const second = buildPreCrisisEmailDemoScenario(fixedNow.toISOString());

  assert.equal(first.demo.eventKey, second.demo.eventKey);
  assert.equal(first.demo.projectedProbabilityPercent, second.demo.projectedProbabilityPercent);
  assert.equal(first.demo.thresholdPercent, 20);
  assert.equal(first.demo.projectedProbabilityPercent >= 20, true);
  assert.match(first.modelNotice, /DEMO \/ SIMULATED SCENARIO/);
  assert.match(first.modelNotice, /not live weather/);
  assert.ok(first.indicators.some((indicator) => /not measured observations/i.test(indicator)));
  assert.match(first.record.event_key, /^precrisis-demo:/);
});

test("manual action authorizes, persists before the existing provider abstraction, and reports acceptance honestly", async () => {
  const deps = dependencies();
  const result = await runPreCrisisEmailDemo(context, deps);

  assert.deepEqual(deps.order, ["authorize", "persist", "send"]);
  assert.equal(deps.sent.length, 1);
  assert.match(deps.sent[0]?.eventKey ?? "", /^precrisis-demo:/);
  assert.match(deps.sent[0]?.scenarioId ?? "", /synthetic/);
  assert.equal(result.status, "accepted");
  assert.match(result.notice, /inbox delivery is not confirmed/);
  assert.match(result.modelNotice, /not live weather/);
});

test("manual demo identifies simulated transport as local only", async () => {
  const deps = dependencies({ sendDemoEmail: async () => ({ provider: "simulator" }) });
  const result = await runPreCrisisEmailDemo(context, deps);
  assert.equal(result.status, "simulated");
  assert.match(result.notice, /no email was sent/i);
});

test("production and unauthorized attempts never persist or reach a provider", async () => {
  const deps = dependencies({
    authorize: async () => {
      throw new Error("not authorized");
    },
  });
  await assert.rejects(
    runPreCrisisEmailDemo({ ...context, isDevelopment: false }, deps),
    /only in development/,
  );
  await assert.rejects(runPreCrisisEmailDemo(context, deps), /not authorized/);
  assert.deepEqual(deps.order, []);
  assert.equal(deps.sent.length, 0);
});

test("persistence failure and duplicate demo keys do not send email", async () => {
  const failed = dependencies({
    persistAlert: async () => {
      failed.order.push("persist");
      throw new Error("persistence unavailable");
    },
  });
  const failedResult = await runPreCrisisEmailDemo(context, failed);
  assert.equal(failedResult.status, "failed");
  assert.match(failedResult.notice, /not saved/);
  assert.deepEqual(failed.order, ["authorize", "persist"]);

  const duplicate = dependencies({
    persistAlert: async () => {
      duplicate.order.push("persist");
      return "already-existed";
    },
  });
  const duplicateResult = await runPreCrisisEmailDemo(context, duplicate);
  assert.equal(duplicateResult.status, "not_sent");
  assert.match(duplicateResult.notice, /already processed today/);
  assert.deepEqual(duplicate.order, ["authorize", "persist"]);
  assert.equal(duplicate.sent.length, 0);
});

test("overlapping demo clicks submit at most one email", async () => {
  let releasePersistence: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    releasePersistence = resolve;
  });
  const deps = dependencies({
    persistAlert: async () => {
      await gate;
      return "inserted";
    },
  });
  const first = runPreCrisisEmailDemo(context, deps);
  await new Promise((resolve) => setImmediate(resolve));
  const second = await runPreCrisisEmailDemo(context, deps);
  releasePersistence?.();
  const firstResult = await first;

  assert.equal(firstResult.status, "accepted");
  assert.equal(second.status, "not_sent");
  assert.equal(deps.sent.length, 1);
});

test("provider rejection and unknown outcomes stay distinct and are never retried", async () => {
  for (const [outcome, expected] of [
    ["failed", "failed"],
    ["unknown", "unknown"],
  ] as const) {
    const deps = dependencies({
      sendDemoEmail: async () => {
        throw Object.assign(new Error("private provider response"), { outcome });
      },
    });
    const result = await runPreCrisisEmailDemo(context, deps);
    assert.equal(result.status, expected);
    assert.doesNotMatch(result.notice, /private provider response/);
    assert.match(result.notice, /will not be retried today/);
    assert.equal(deps.order.filter((item) => item === "send").length, 0);
  }
});
