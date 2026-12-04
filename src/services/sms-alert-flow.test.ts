import assert from "node:assert/strict";
import test from "node:test";
import { notifyNewPreCrisisAlert } from "./sms-alert-flow.ts";
import type { SmsAlertFlowDependencies } from "./sms-alert-flow.ts";
import type { SmsAlert } from "./sms-provider.ts";
import { smsSimulator } from "./sms-simulator.ts";

const alert: SmsAlert = {
  event_key: "precrisis:assam:2026-10-20T14",
  highest_risk_state: "Assam",
  projected_probability_percent: 24.5,
  horizon_hours: 24,
};
const configured = { status: "configured" as const, missing: [] };

function dependencies(
  overrides: Partial<SmsAlertFlowDependencies> = {},
): SmsAlertFlowDependencies & { readonly sent: SmsAlert[]; readonly persisted: unknown[] } {
  const sent: SmsAlert[] = [];
  const persisted: unknown[] = [];
  return {
    sent,
    persisted,
    provider: {
      name: "fast2sms",
      send: async (value) => {
        sent.push(value);
        return {
          provider: "fast2sms",
          requestId: "request-1",
          acceptedAt: "2026-10-20T10:00:00Z",
        };
      },
    },
    simulator: smsSimulator,
    persist: async (value) => {
      persisted.push(value);
    },
    now: () => "2026-10-20T10:00:00Z",
    ...overrides,
  };
}

test("duplicate alerts never create another provider submission", async () => {
  const deps = dependencies();
  const result = await notifyNewPreCrisisAlert(alert, "already-existed", configured, deps);

  assert.equal(result.status, "not_sent");
  assert.match(result.notice, /not submitted again/);
  assert.equal(deps.sent.length, 0);
  assert.equal(deps.persisted.length, 0);
});

test("disabled and unconfigured states do not attempt submission", async () => {
  const disabledDeps = dependencies();
  const disabled = await notifyNewPreCrisisAlert(
    alert,
    "inserted",
    { status: "disabled", missing: [] },
    disabledDeps,
  );
  assert.equal(disabled.status, "not_sent");
  assert.equal(disabledDeps.sent.length, 0);

  const unconfiguredDeps = dependencies();
  const unconfigured = await notifyNewPreCrisisAlert(
    alert,
    "inserted",
    { status: "unconfigured", missing: ["FAST2SMS_API_KEY"] },
    unconfiguredDeps,
  );
  assert.equal(unconfigured.status, "not_sent");
  assert.match(unconfigured.notice, /FAST2SMS_API_KEY/);
  assert.equal(unconfiguredDeps.sent.length, 0);
});

test("a newly persisted alert submits once and records provider acceptance, not delivery", async () => {
  const deps = dependencies();
  const result = await notifyNewPreCrisisAlert(alert, "inserted", configured, deps);

  assert.equal(deps.sent.length, 1);
  assert.equal(result.status, "accepted");
  assert.match(result.notice, /delivery to a handset is not confirmed/);
  assert.equal(deps.persisted.length, 1);
  assert.deepEqual(deps.persisted[0], {
    eventKey: alert.event_key,
    status: "accepted",
    providerMessageId: "request-1",
    error: null,
    updatedAt: "2026-10-20T10:00:00Z",
  });
});

test("provider rejection and ambiguous outcomes are persisted distinctly", async () => {
  for (const outcome of ["failed", "unknown"] as const) {
    const deps = dependencies({
      provider: {
        name: "fast2sms",
        send: async () => {
          throw Object.assign(new Error(`provider ${outcome}`), { outcome });
        },
      },
    });
    const result = await notifyNewPreCrisisAlert(alert, "inserted", configured, deps);

    assert.equal(result.status, outcome);
    assert.deepEqual(deps.persisted[0], {
      eventKey: alert.event_key,
      status: outcome,
      providerMessageId: null,
      error: `provider ${outcome}`,
      updatedAt: "2026-10-20T10:00:00Z",
    });
  }
});

test("a status persistence failure does not trigger another provider attempt", async () => {
  const deps = dependencies({
    persist: async () => {
      throw new Error("database failure");
    },
  });

  const result = await notifyNewPreCrisisAlert(alert, "inserted", configured, deps);

  assert.equal(deps.sent.length, 1);
  assert.equal(result.status, "accepted");
  assert.match(result.notice, /will not be submitted again automatically/);
});

test("explicit simulation returns a simulated result without provider calls or persistence", async () => {
  const deps = dependencies({
    simulator: {
      name: "simulator",
      send: async () => ({
        provider: "simulator",
        requestId: "simulation-local",
        acceptedAt: "2026-10-20T10:00:00Z",
      }),
    },
  });
  const result = await notifyNewPreCrisisAlert(
    alert,
    "inserted",
    { status: "simulated", missing: [] },
    deps,
  );

  assert.equal(result.status, "simulated");
  assert.match(result.notice, /no message was sent and no provider was contacted/);
  assert.equal(result.requestId, "simulation-local");
  assert.equal(deps.sent.length, 0);
  assert.equal(deps.persisted.length, 0);
});

test("production simulation mode never invokes fetch or the real SMS provider", async () => {
  const previousMode = process.env.PRECRISIS_SMS_MODE;
  const previousEnabled = process.env.PRECRISIS_SMS_SEND_ENABLED;
  const previousApiKey = process.env.FAST2SMS_API_KEY;
  const previousSenderId = process.env.FAST2SMS_SENDER_ID;
  const previousTemplateId = process.env.FAST2SMS_DLT_TEMPLATE_ID;
  const previousRecipients = process.env.PRECRISIS_SMS_RECIPIENTS;
  const previousFetch = globalThis.fetch;
  let fetchCount = 0;
  process.env.PRECRISIS_SMS_MODE = "simulate";
  process.env.PRECRISIS_SMS_SEND_ENABLED = "true";
  process.env.FAST2SMS_API_KEY = "test-api-key";
  process.env.FAST2SMS_SENDER_ID = "GRIDAI";
  process.env.FAST2SMS_DLT_TEMPLATE_ID = "123456";
  process.env.PRECRISIS_SMS_RECIPIENTS = "+919876543210";
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error("simulation must not call fetch");
  };

  try {
    const { getSmsConfigurationStatus } = await import("./sms-provider.ts");
    const result = await notifyNewPreCrisisAlert(alert, "inserted", getSmsConfigurationStatus());
    assert.equal(result.status, "simulated");
    assert.equal(fetchCount, 0);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousMode === undefined) delete process.env.PRECRISIS_SMS_MODE;
    else process.env.PRECRISIS_SMS_MODE = previousMode;
    if (previousEnabled === undefined) delete process.env.PRECRISIS_SMS_SEND_ENABLED;
    else process.env.PRECRISIS_SMS_SEND_ENABLED = previousEnabled;
    if (previousApiKey === undefined) delete process.env.FAST2SMS_API_KEY;
    else process.env.FAST2SMS_API_KEY = previousApiKey;
    if (previousSenderId === undefined) delete process.env.FAST2SMS_SENDER_ID;
    else process.env.FAST2SMS_SENDER_ID = previousSenderId;
    if (previousTemplateId === undefined) delete process.env.FAST2SMS_DLT_TEMPLATE_ID;
    else process.env.FAST2SMS_DLT_TEMPLATE_ID = previousTemplateId;
    if (previousRecipients === undefined) delete process.env.PRECRISIS_SMS_RECIPIENTS;
    else process.env.PRECRISIS_SMS_RECIPIENTS = previousRecipients;
  }
});
