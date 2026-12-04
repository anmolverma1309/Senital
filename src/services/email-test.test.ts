import assert from "node:assert/strict";
import { test } from "node:test";
import { isManualEmailTestEnabled, runManualEmailTest } from "./email-test.ts";
import { EmailProviderError } from "./email-provider.ts";

test("manual email test is disabled after authorization and before sending unless server-enabled", async () => {
  let authorizeCount = 0;
  let sendCount = 0;

  await assert.rejects(
    runManualEmailTest(
      { isEnabled: false, accessToken: "operator-token" },
      {
        authorize: async () => {
          authorizeCount += 1;
        },
        sendTestEmail: async () => {
          sendCount += 1;
          return { provider: "gmail", messageId: "fake-id", acceptedAt: "2026-10-22T10:00:00Z" };
        },
      },
    ),
    /disabled by server configuration/,
  );

  assert.equal(authorizeCount, 1);
  assert.equal(sendCount, 0);
});

test("manual test feature flag is enabled only by the exact server value true", () => {
  const previous = process.env.PRECRISIS_EMAIL_TEST_ENABLED;
  try {
    delete process.env.PRECRISIS_EMAIL_TEST_ENABLED;
    assert.equal(isManualEmailTestEnabled(), false);
    process.env.PRECRISIS_EMAIL_TEST_ENABLED = "false";
    assert.equal(isManualEmailTestEnabled(), false);
    process.env.PRECRISIS_EMAIL_TEST_ENABLED = "true";
    assert.equal(isManualEmailTestEnabled(), true);
  } finally {
    if (previous === undefined) delete process.env.PRECRISIS_EMAIL_TEST_ENABLED;
    else process.env.PRECRISIS_EMAIL_TEST_ENABLED = previous;
  }
});

test("manual email test requires operator authorization before sending", async () => {
  let sendCount = 0;

  await assert.rejects(
    runManualEmailTest(
      { isEnabled: true, accessToken: "invalid-token" },
      {
        authorize: async () => {
          throw new Error("Operator authorization failed.");
        },
        sendTestEmail: async () => {
          sendCount += 1;
          return { provider: "gmail", messageId: "fake-id", acceptedAt: "2026-10-22T10:00:00Z" };
        },
      },
    ),
    /Operator authorization failed/,
  );

  assert.equal(sendCount, 0);
});

test("successful Gmail test reports SMTP acceptance without exposing message details", async () => {
  let authorizedToken = "";
  const result = await runManualEmailTest(
    { isEnabled: true, accessToken: "operator-token" },
    {
      authorize: async (accessToken) => {
        authorizedToken = accessToken;
      },
      sendTestEmail: async () => ({
        provider: "gmail",
        messageId: "smtp-private-id",
        acceptedAt: "2026-10-22T10:00:00Z",
      }),
    },
  );

  assert.equal(authorizedToken, "operator-token");
  assert.deepEqual(result, {
    status: "accepted",
    notice: "Gmail SMTP accepted the test email; inbox delivery is not confirmed.",
  });
  assert.doesNotMatch(JSON.stringify(result), /smtp-private-id|@/);
});

test("successful Resend test reports provider acceptance without exposing message details", async () => {
  const result = await runManualEmailTest(
    { isEnabled: true, accessToken: "operator-token" },
    {
      authorize: async () => {},
      sendTestEmail: async () => ({
        provider: "resend",
        messageId: "resend-private-id",
        acceptedAt: "2026-10-22T10:00:00Z",
      }),
    },
  );

  assert.equal(result.status, "accepted");
  assert.equal(result.notice, "Resend accepted the test email; inbox delivery is not confirmed.");
  assert.doesNotMatch(JSON.stringify(result), /resend-private-id|@/);
});

test("manual test distinguishes local simulation from provider acceptance", async () => {
  const result = await runManualEmailTest(
    { isEnabled: true, accessToken: "operator-token" },
    {
      authorize: async () => {},
      sendTestEmail: async () => ({
        provider: "simulator",
        messageId: "local-simulation-id",
        acceptedAt: "2026-10-24T10:00:00Z",
      }),
    },
  );
  assert.deepEqual(result, {
    status: "simulated",
    notice: "Local email simulation accepted; no email was sent.",
  });
});

test("provider failure returns safe status without exposing SMTP errors", async () => {
  const result = await runManualEmailTest(
    { isEnabled: true, accessToken: "operator-token" },
    {
      authorize: async () => {},
      sendTestEmail: async () => {
        throw Object.assign(
          new Error("Authentication failed for sender@example.test hidden-app-password"),
          { outcome: "unknown" },
        );
      },
    },
  );

  assert.equal(result.status, "unknown");
  assert.equal(result.failureCategory, "unknown");
  assert.doesNotMatch(
    result.notice,
    /Authentication failed|sender@example.test|hidden-app-password/,
  );
});

test("classified SMTP failure is logged with only allowlisted outcome metadata", async () => {
  const originalWarn = console.warn;
  const logged: unknown[] = [];
  console.warn = (...values: unknown[]) => {
    logged.push(values);
  };
  try {
    const result = await runManualEmailTest(
      { isEnabled: true, accessToken: "operator-token" },
      {
        authorize: async () => {},
        sendTestEmail: async () => {
          throw new EmailProviderError(
            "Gmail SMTP rejected the email submission. Check server-side Gmail configuration.",
            "failed",
            "smtp_auth_rejected",
          );
        },
      },
    );

    assert.equal(result.status, "failed");
    assert.equal(result.failureCategory, "authentication_rejected");
    assert.equal(logged.length, 1);
    assert.deepEqual(logged[0], [
      "[pre-crisis-email-test] provider outcome classification",
      { outcome: "failed", diagnostic: "smtp_auth_rejected" },
    ]);
    assert.doesNotMatch(JSON.stringify(logged), /operator-token|@|password|response/i);
  } finally {
    console.warn = originalWarn;
  }
});

test("missing server configuration is reported as a safe UI category", async () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const result = await runManualEmailTest(
      { isEnabled: true, accessToken: "operator-token" },
      {
        authorize: async () => {},
        sendTestEmail: async () => {
          throw new EmailProviderError(
            "Gmail email is not configured. Server-side values are missing.",
            "failed",
            "configuration_missing",
          );
        },
      },
    );

    assert.deepEqual(result, {
      status: "failed",
      failureCategory: "configuration_missing",
      notice:
        "The test email was rejected. Check server-side provider configuration; details are withheld.",
    });
    assert.doesNotMatch(JSON.stringify(result), /operator-token|@|password/i);
  } finally {
    console.warn = originalWarn;
  }
});
