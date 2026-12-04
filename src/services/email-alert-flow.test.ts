import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { notifyNewPreCrisisEmail, persistThenNotifyPreCrisisEmail } from "./email-alert-flow.ts";
import type { PreCrisisEmailFlowDependencies } from "./email-alert-flow.ts";
import type { PreCrisisEmailAlert } from "./email-provider.ts";
import { createGmailEmailProvider } from "./email-provider.ts";
import { emailSimulator } from "./email-simulator.ts";
import { runDemoSimulatedSms } from "./sms-demo.ts";

const alert: PreCrisisEmailAlert = {
  eventKey: "precrisis:assam:2026-10-22T10:20",
  highestRiskState: "Assam",
  projectedProbabilityPercent: 24.5,
  thresholdPercent: 20,
  evaluatedAt: "2026-10-22T10:20:00.000Z",
  forecastHazardScore: 62,
};
const configured = { status: "configured" as const, missing: [] };
const originalFetch = globalThis.fetch;

function dependencies(
  overrides: Partial<PreCrisisEmailFlowDependencies> = {},
): PreCrisisEmailFlowDependencies & { readonly sent: PreCrisisEmailAlert[] } {
  const sent: PreCrisisEmailAlert[] = [];
  return {
    sent,
    provider: {
      name: "resend",
      send: async (value) => {
        sent.push(value);
        return { provider: "resend", messageId: "message-123", acceptedAt: alert.evaluatedAt };
      },
    },
    ...overrides,
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("only a newly persisted threshold-crossing alert can send email", async () => {
  const deps = dependencies();
  const result = await notifyNewPreCrisisEmail(alert, true, "inserted", configured, deps);

  assert.equal(result.status, "accepted");
  assert.match(result.notice, /inbox delivery is not confirmed/);
  assert.deepEqual(deps.sent, [alert]);
});

test("threshold-crossing integration persists first then sends exactly one email", async () => {
  assert.ok(alert.projectedProbabilityPercent > alert.thresholdPercent);
  const names = [
    "PRECRISIS_EMAIL_ENABLED",
    "PRECRISIS_EMAIL_PROVIDER",
    "GMAIL_SMTP_USER",
    "GMAIL_SMTP_APP_PASSWORD",
    "PRECRISIS_EMAIL_FROM",
    "PRECRISIS_EMAIL_TO",
  ] as const;
  const originalEnvironment = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env.PRECRISIS_EMAIL_ENABLED = "true";
  process.env.PRECRISIS_EMAIL_PROVIDER = "gmail";
  process.env.GMAIL_SMTP_USER = "alerts@gmail.com";
  process.env.GMAIL_SMTP_APP_PASSWORD = "fake-test-app-password";
  process.env.PRECRISIS_EMAIL_FROM = "alerts@gmail.com";
  process.env.PRECRISIS_EMAIL_TO = "operator@example.test";

  const sequence: string[] = [];
  let sendCount = 0;
  const provider = createGmailEmailProvider(() => ({
    sendMail: async (message) => {
      sequence.push("email-submit");
      sendCount += 1;
      assert.equal(message.to, "operator@example.test");
      assert.match(message.subject, /Assam/);
      return { messageId: "fake-smtp-id", accepted: [message.to] };
    },
  }));
  try {
    const result = await persistThenNotifyPreCrisisEmail(alert, true, {
      persistAlert: async () => {
        sequence.push("persisted");
        return "inserted";
      },
      getConfiguration: () => {
        sequence.push("configuration-read");
        return configured;
      },
      provider,
    });

    assert.equal(result.triggered, true);
    assert.equal(result.saveOutcome, "inserted");
    assert.equal(result.notification.status, "accepted");
    assert.equal(sendCount, 1);
    assert.deepEqual(sequence, ["persisted", "configuration-read", "email-submit"]);
  } finally {
    for (const name of names) {
      const value = originalEnvironment[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("below-threshold check does not persist or send email", async () => {
  let persistCount = 0;
  let sendCount = 0;
  const result = await persistThenNotifyPreCrisisEmail(alert, false, {
    persistAlert: async () => {
      persistCount += 1;
      return "inserted";
    },
    getConfiguration: () => configured,
    provider: {
      name: "gmail",
      send: async () => {
        sendCount += 1;
        return { provider: "gmail", messageId: "unexpected", acceptedAt: alert.evaluatedAt };
      },
    },
  });

  assert.equal(result.triggered, false);
  assert.equal(result.notification.status, "not_triggered");
  assert.equal(persistCount, 0);
  assert.equal(sendCount, 0);
});

test("persistence failure prevents all email submissions", async () => {
  let sendCount = 0;
  await assert.rejects(
    persistThenNotifyPreCrisisEmail(alert, true, {
      persistAlert: async () => {
        throw new Error("mock persistence failure");
      },
      getConfiguration: () => configured,
      provider: {
        name: "gmail",
        send: async () => {
          sendCount += 1;
          return { provider: "gmail", messageId: "unexpected", acceptedAt: alert.evaluatedAt };
        },
      },
    }),
    /mock persistence failure/,
  );
  assert.equal(sendCount, 0);
});

test("already-persisted duplicate prevents email submission", async () => {
  let sendCount = 0;
  const result = await persistThenNotifyPreCrisisEmail(alert, true, {
    persistAlert: async () => "already-existed",
    getConfiguration: () => configured,
    provider: {
      name: "gmail",
      send: async () => {
        sendCount += 1;
        return { provider: "gmail", messageId: "unexpected", acceptedAt: alert.evaluatedAt };
      },
    },
  });

  assert.equal(result.notification.status, "not_sent");
  assert.equal(sendCount, 0);
});

test("Gmail SMTP acceptance is not described as confirmed inbox delivery", async () => {
  const result = await notifyNewPreCrisisEmail(alert, true, "inserted", configured, {
    provider: {
      name: "gmail",
      send: async () => ({
        provider: "gmail",
        messageId: "smtp-message-123",
        acceptedAt: alert.evaluatedAt,
      }),
    },
  });

  assert.equal(result.status, "accepted");
  assert.match(result.notice, /Gmail SMTP accepted/);
  assert.match(result.notice, /inbox delivery is not confirmed/);
});

test("below-threshold checks and duplicate alerts do not send email", async () => {
  const belowThresholdDeps = dependencies();
  const belowThreshold = await notifyNewPreCrisisEmail(
    alert,
    false,
    "unavailable",
    configured,
    belowThresholdDeps,
  );
  assert.equal(belowThreshold.status, "not_triggered");
  assert.equal(belowThresholdDeps.sent.length, 0);

  const duplicateDeps = dependencies();
  const duplicate = await notifyNewPreCrisisEmail(
    alert,
    true,
    "already-existed",
    configured,
    duplicateDeps,
  );
  assert.equal(duplicate.status, "not_sent");
  assert.match(duplicate.notice, /not sent again/);
  assert.equal(duplicateDeps.sent.length, 0);
});

test("disabled or unpersisted alerts do not send email", async () => {
  const deps = dependencies();
  const disabled = await notifyNewPreCrisisEmail(
    alert,
    true,
    "inserted",
    { status: "disabled", missing: [] },
    deps,
  );
  assert.equal(disabled.status, "not_sent");

  const unpersisted = await notifyNewPreCrisisEmail(alert, true, "unavailable", configured, deps);
  assert.equal(unpersisted.status, "not_sent");
  assert.equal(deps.sent.length, 0);
});

test("test-only email simulator returns local acceptance without fetch", async () => {
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error("email simulator must not fetch");
  };
  const result = await notifyNewPreCrisisEmail(alert, true, "inserted", configured, {
    provider: emailSimulator,
  });

  assert.equal(result.status, "simulated");
  assert.match(result.notice, /no email was sent/);
  assert.equal(fetchCount, 0);
});

test("provider failures are surfaced without retry", async () => {
  for (const outcome of ["failed", "unknown"] as const) {
    const result = await notifyNewPreCrisisEmail(alert, true, "inserted", configured, {
      provider: {
        name: "resend",
        send: async () => {
          throw Object.assign(new Error(`provider ${outcome}`), { outcome });
        },
      },
    });
    assert.equal(result.status, outcome);
    assert.equal(result.notice, `provider ${outcome}`);
  }
});

test("the demo-SMS action cannot trigger email, even with email enabled", async () => {
  const emailEnvironment = [
    "PRECRISIS_EMAIL_ENABLED",
    "RESEND_API_KEY",
    "PRECRISIS_EMAIL_FROM",
    "PRECRISIS_EMAIL_TO",
  ] as const;
  const originalEmailEnvironment = Object.fromEntries(
    emailEnvironment.map((name) => [name, process.env[name]]),
  );
  process.env.PRECRISIS_EMAIL_ENABLED = "true";
  process.env.RESEND_API_KEY = "test-resend-key";
  process.env.PRECRISIS_EMAIL_FROM = "alerts@example.test";
  process.env.PRECRISIS_EMAIL_TO = "operator@example.test";
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error("SMS demo must not call email provider");
  };

  try {
    const result = await runDemoSimulatedSms(
      { isDevelopment: true, smsMode: "simulate", accessToken: "operator-token" },
      { authorize: async () => {}, now: () => new Date("2026-10-22T10:00:00.000Z") },
    );
    assert.equal(result.notification.status, "simulated");
    assert.equal(fetchCount, 0);
  } finally {
    for (const name of emailEnvironment) {
      const value = originalEmailEnvironment[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
