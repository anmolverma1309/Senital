import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { runDemoSimulatedSms } from "./sms-demo.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("demo action requires development mode and does not authorize in production", async () => {
  let authorizationCount = 0;
  await assert.rejects(
    runDemoSimulatedSms(
      { isDevelopment: false, smsMode: "simulate", accessToken: "operator-token" },
      { authorize: async () => void authorizationCount++ },
    ),
    /only in development/,
  );
  assert.equal(authorizationCount, 0);
});

test("demo action requires an authorized operator", async () => {
  let simulationReached = false;
  globalThis.fetch = async () => {
    simulationReached = true;
    throw new Error("demo action must not fetch");
  };

  await assert.rejects(
    runDemoSimulatedSms(
      { isDevelopment: true, smsMode: "simulate", accessToken: "invalid-token" },
      {
        authorize: async () => {
          throw new Error("operator access denied");
        },
      },
    ),
    /operator access denied/,
  );
  assert.equal(simulationReached, false);
});

test("demo action requires explicit simulation mode", async () => {
  await assert.rejects(
    runDemoSimulatedSms(
      { isDevelopment: true, smsMode: "fast2sms", accessToken: "operator-token" },
      { authorize: async () => {} },
    ),
    /PRECRISIS_SMS_MODE=simulate/,
  );
});

test("authorized demo uses local simulation only with no provider, persistence, or fetch calls", async () => {
  const envNames = [
    "PRECRISIS_SMS_SEND_ENABLED",
    "PRECRISIS_SMS_MODE",
    "FAST2SMS_API_KEY",
    "FAST2SMS_SENDER_ID",
    "FAST2SMS_DLT_TEMPLATE_ID",
    "PRECRISIS_SMS_RECIPIENTS",
  ] as const;
  const originalEnvironment = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  let fetchCount = 0;
  process.env.PRECRISIS_SMS_SEND_ENABLED = "true";
  process.env.PRECRISIS_SMS_MODE = "simulate";
  process.env.FAST2SMS_API_KEY = "test-api-key";
  process.env.FAST2SMS_SENDER_ID = "GRIDAI";
  process.env.FAST2SMS_DLT_TEMPLATE_ID = "123456";
  process.env.PRECRISIS_SMS_RECIPIENTS = "+919876543210";
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error("SMS demo must not make a network request");
  };

  try {
    const result = await runDemoSimulatedSms(
      { isDevelopment: true, smsMode: "simulate", accessToken: "operator-token" },
      {
        authorize: async (accessToken) => {
          assert.equal(accessToken, "operator-token");
        },
        now: () => new Date("2026-10-22T10:00:00.000Z"),
      },
    );

    assert.equal(result.label, "DEMO — simulated only; no real SMS sent.");
    assert.equal(result.alert.highest_risk_state, "DEMO — synthetic alert; no crisis detected");
    assert.equal(result.notification.status, "simulated");
    assert.match(result.notification.notice, /no message was sent and no provider was contacted/);
    assert.equal(fetchCount, 0);
  } finally {
    for (const name of envNames) {
      const value = originalEnvironment[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
