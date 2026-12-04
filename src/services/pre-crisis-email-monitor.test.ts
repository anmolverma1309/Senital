import assert from "node:assert/strict";
import { test } from "node:test";
import type { ForecastRiskAssessment } from "./forecast-risk.ts";
import type { EmailProvider } from "./email-provider.ts";
import { emailSimulator } from "./email-simulator.ts";
import {
  isForecastThresholdCrossed,
  runPreCrisisEmailMonitor,
  type EmailDeliveryMode,
  type EmailMonitorStore,
  type EmailOutboxClaim,
  type EmailOutboxOutcome,
} from "./pre-crisis-email-monitor.ts";

function risk(value: number): ForecastRiskAssessment {
  return {
    generatedAt: "2026-10-24T10:00:00.000Z",
    horizonHours: 24,
    thresholdPercent: 20,
    weatherFetchedAt: "2026-10-24T09:55:00.000Z",
    weatherLocationCount: 28,
    staleWeatherLocationCount: 0,
    projectedShortfallProbabilityPercent: value,
    baselineMonteCarloProbabilityPercent: 10,
    highestRiskState: "Odisha",
    forecastHazardScore: 48,
    trigger: value >= 20,
    modelNotice: "Heuristic test estimate; not calibrated or live telemetry.",
  };
}

function fakeStore() {
  let above = false;
  let currentKey = "";
  let status = "";
  let savedMode: EmailDeliveryMode = "disabled";
  let attempts = 0;
  let retryAt = 0;
  let clock = 0;
  let sequence = 0;
  let sendsClaimed = 0;
  const store: EmailMonitorStore = {
    async recordEvaluation(current, mode: EmailDeliveryMode) {
      if (current.projectedShortfallProbabilityPercent < current.thresholdPercent) {
        above = false;
        currentKey = "";
        return { outcome: "below_threshold" };
      }
      if (above) return { outcome: "already_above", eventKey: currentKey };
      above = true;
      currentKey = `event-${++sequence}`;
      status =
        mode === "disabled" ? "disabled" : mode === "unconfigured" ? "not_configured" : "pending";
      savedMode = mode;
      attempts = 0;
      retryAt = 0;
      return { outcome: "inserted", eventKey: currentKey };
    },
    async claim(eventKey) {
      if (
        eventKey !== currentKey ||
        (status !== "pending" && status !== "failed") ||
        retryAt > clock ||
        attempts >= 3
      ) {
        return { claimed: false, status: status || "not_found" };
      }
      status = "sending";
      attempts += 1;
      sendsClaimed += 1;
      const claim: EmailOutboxClaim = {
        claimToken: `claim-${attempts}`,
        deliveryMode: savedMode === "simulated" ? "simulated" : "real",
        alert: {
          eventKey,
          highestRiskState: "Odisha",
          projectedProbabilityPercent: 25,
          thresholdPercent: 20,
          evaluatedAt: "2026-10-24T10:00:00.000Z",
          forecastHazardScore: 48,
          horizonHours: 24,
          forecastSource: "Open-Meteo forecast + model estimate",
          forecastRetrievedAt: "2026-10-24T09:55:00.000Z",
          staleWeatherLocationCount: 0,
          crossingReason: "Estimate is at or above threshold.",
          recommendedAction: "Review forecast and verify with operator telemetry.",
          modelNotice: "Heuristic; not calibrated.",
        },
      };
      return { claimed: true, claim };
    },
    async finish(input: { eventKey: string; claimToken: string; outcome: EmailOutboxOutcome }) {
      if (input.eventKey !== currentKey || status !== "sending") return false;
      status = input.outcome;
      if (input.outcome === "failed") retryAt = clock + 5;
      return true;
    },
  };
  return {
    store,
    advance: (amount: number) => {
      clock += amount;
    },
    get status() {
      return status;
    },
    get sendsClaimed() {
      return sendsClaimed;
    },
  };
}

function provider(send: EmailProvider["send"]): EmailProvider {
  return { name: "resend", send };
}

function run(
  value: number,
  store: EmailMonitorStore,
  mode: EmailDeliveryMode,
  send: EmailProvider["send"] = async () => ({
    provider: "resend",
    messageId: "mock-accepted-id",
    acceptedAt: "2026-10-24T10:00:00.000Z",
  }),
) {
  return runPreCrisisEmailMonitor("verified-test-session", {
    authorize: async () => {},
    evaluate: async () => risk(value),
    getDeliveryMode: () => mode,
    store,
    realProvider: provider(send),
    simulator: {
      name: "simulator",
      send: async () => ({
        provider: "simulator",
        messageId: "simulated",
        acceptedAt: "2026-10-24T10:00:00.000Z",
      }),
    },
  });
}

test("threshold rule is inclusive at 20 percent and rejects below it", () => {
  assert.equal(
    isForecastThresholdCrossed({
      projectedShortfallProbabilityPercent: 19.9,
      thresholdPercent: 20,
    }),
    false,
  );
  assert.equal(
    isForecastThresholdCrossed({ projectedShortfallProbabilityPercent: 20, thresholdPercent: 20 }),
    true,
  );
});

test("below threshold resets state and creates no alert or email", async () => {
  const fake = fakeStore();
  const result = await run(19.9, fake.store, "real");
  assert.equal(result.persistenceStatus, "below-threshold");
  assert.equal(result.emailNotification.status, "not_triggered");
  assert.equal(fake.sendsClaimed, 0);
});

test("first crossing persists and makes one provider attempt", async () => {
  const fake = fakeStore();
  const result = await run(20, fake.store, "real");
  assert.equal(result.persistenceStatus, "inserted");
  assert.equal(result.emailNotification.status, "accepted");
  assert.equal(fake.sendsClaimed, 1);
});

test("risk remaining above threshold does not create or send a duplicate", async () => {
  const fake = fakeStore();
  await run(25, fake.store, "real");
  const repeated = await run(33, fake.store, "real");
  assert.equal(repeated.persistenceStatus, "already-existed");
  assert.equal(fake.sendsClaimed, 1);
});

test("a below-threshold observation resets the episode and a later crossing can alert again", async () => {
  const fake = fakeStore();
  const first = await run(25, fake.store, "real");
  await run(19, fake.store, "real");
  const second = await run(21, fake.store, "real");
  assert.notEqual(first.eventKey, second.eventKey);
  assert.equal(second.persistenceStatus, "inserted");
  assert.equal(fake.sendsClaimed, 2);
});

test("disabled and unconfigured email persist alerts but make no provider attempt", async () => {
  for (const mode of ["disabled", "unconfigured"] as const) {
    const fake = fakeStore();
    const result = await run(26, fake.store, mode);
    assert.equal(result.persistenceStatus, "inserted");
    assert.equal(result.emailNotification.status, "not_sent");
    assert.equal(fake.sendsClaimed, 0);
    assert.match(
      result.emailNotification.notice,
      mode === "disabled" ? /disabled/ : /not configured/,
    );
  }
});

test("definite provider rejection is retried only after cooldown; unknown is not retried", async () => {
  const fake = fakeStore();
  let calls = 0;
  const failing = provider(async () => {
    calls += 1;
    throw Object.assign(new Error("mock rejection"), { outcome: "failed" });
  });
  const first = await runPreCrisisEmailMonitor("session", {
    authorize: async () => {},
    evaluate: async () => risk(30),
    getDeliveryMode: () => "real",
    store: fake.store,
    realProvider: failing,
    simulator: {
      name: "simulator",
      send: async () => ({
        provider: "simulator",
        messageId: "sim",
        acceptedAt: "2026-10-24T10:00:00.000Z",
      }),
    },
  });
  assert.equal(first.emailNotification.status, "failed");
  await run(30, fake.store, "real", async () => {
    calls += 1;
    return { provider: "resend", messageId: "too-early", acceptedAt: "2026-10-24T10:00:00.000Z" };
  });
  assert.equal(calls, 1);
  fake.advance(5);
  const retried = await run(30, fake.store, "real", async () => {
    calls += 1;
    return {
      provider: "resend",
      messageId: "retry-accepted",
      acceptedAt: "2026-10-24T10:00:00.000Z",
    };
  });
  assert.equal(retried.emailNotification.status, "accepted");
  assert.equal(calls, 2);

  const unknownStore = fakeStore();
  const unknown = await run(29, unknownStore.store, "real", async () => {
    throw Object.assign(new Error("ambiguous"), { outcome: "unknown" });
  });
  assert.equal(unknown.emailNotification.status, "unknown");
  const suppressed = await run(31, unknownStore.store, "real");
  assert.equal(suppressed.emailNotification.status, "unknown");
  assert.equal(unknownStore.sendsClaimed, 1);
});

test("unauthorized requests stop before forecast, database, or provider access", async () => {
  const fake = fakeStore();
  let evaluated = 0;
  await assert.rejects(
    runPreCrisisEmailMonitor("bad-session", {
      authorize: async () => {
        throw new Error("unauthorized");
      },
      evaluate: async () => {
        evaluated += 1;
        return risk(50);
      },
      getDeliveryMode: () => "real",
      store: fake.store,
      realProvider: provider(async () => {
        throw new Error("must not send");
      }),
      simulator: {
        name: "simulator",
        send: async () => {
          throw new Error("must not simulate");
        },
      },
    }),
    /unauthorized/,
  );
  assert.equal(evaluated, 0);
  assert.equal(fake.sendsClaimed, 0);
});

test("concurrent duplicate checks claim the event for only one sender", async () => {
  const fake = fakeStore();
  let sendCalls = 0;
  const real = provider(async () => {
    sendCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return {
      provider: "resend",
      messageId: "concurrent-id",
      acceptedAt: "2026-10-24T10:00:00.000Z",
    };
  });
  const deps = {
    authorize: async () => {},
    evaluate: async () => risk(28),
    getDeliveryMode: () => "real" as const,
    store: fake.store,
    realProvider: real,
    simulator: {
      name: "simulator" as const,
      send: async () => ({
        provider: "simulator" as const,
        messageId: "sim",
        acceptedAt: "2026-10-24T10:00:00.000Z",
      }),
    },
  };
  await Promise.all([
    runPreCrisisEmailMonitor("session", deps),
    runPreCrisisEmailMonitor("session", deps),
  ]);
  assert.equal(sendCalls, 1);
  assert.equal(fake.sendsClaimed, 1);
});

test("simulation delivery calls only the local simulator, regardless of real provider availability", async () => {
  const fake = fakeStore();
  let realCalls = 0;
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("simulation must not fetch");
  };
  try {
    const result = await runPreCrisisEmailMonitor("session", {
      authorize: async () => {},
      evaluate: async () => risk(23),
      getDeliveryMode: () => "simulated",
      store: fake.store,
      realProvider: provider(async () => {
        realCalls += 1;
        throw new Error("real provider must not be used");
      }),
      simulator: emailSimulator,
    });
    assert.equal(result.emailNotification.status, "simulated");
    assert.match(result.emailNotification.notice, /no email was sent/);
    assert.equal(realCalls, 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
