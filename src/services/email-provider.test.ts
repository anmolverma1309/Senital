import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  createGmailEmailProvider,
  getPreCrisisEmailConfigurationStatus,
  getPreCrisisEmailDeliveryMode,
  sendPreCrisisDemoEmail,
  sendPreCrisisEmail,
  sendConfiguredEmailTest,
} from "./email-provider.ts";

const originalFetch = globalThis.fetch;
const envNames = [
  "PRECRISIS_EMAIL_ENABLED",
  "PRECRISIS_EMAIL_MODE",
  "PRECRISIS_EMAIL_PROVIDER",
  "RESEND_API_KEY",
  "PRECRISIS_EMAIL_TO",
  "PRECRISIS_EMAIL_FROM",
  "GMAIL_SMTP_USER",
  "GMAIL_SMTP_APP_PASSWORD",
] as const;
const originalEnvironment = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));

const alert = {
  eventKey: "precrisis:assam:2026-10-22T10:20",
  highestRiskState: "Assam",
  projectedProbabilityPercent: 24.5,
  thresholdPercent: 20,
  evaluatedAt: "2026-10-22T10:20:00.000Z",
  forecastHazardScore: 62,
};

function configureResend(): void {
  process.env.PRECRISIS_EMAIL_ENABLED = "true";
  process.env.PRECRISIS_EMAIL_PROVIDER = "resend";
  process.env.RESEND_API_KEY = "test-resend-key";
  process.env.PRECRISIS_EMAIL_FROM = "alerts@example.test";
  process.env.PRECRISIS_EMAIL_TO = "operator@example.test";
}

function configureGmail(): void {
  process.env.PRECRISIS_EMAIL_ENABLED = "true";
  process.env.PRECRISIS_EMAIL_PROVIDER = "gmail";
  process.env.GMAIL_SMTP_USER = "alerts@gmail.com";
  process.env.GMAIL_SMTP_APP_PASSWORD = "secret-app-password";
  process.env.PRECRISIS_EMAIL_FROM = "alerts@gmail.com";
  process.env.PRECRISIS_EMAIL_TO = "operator@example.test";
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const name of envNames) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("email is disabled by default and makes no provider request", async () => {
  delete process.env.PRECRISIS_EMAIL_ENABLED;
  delete process.env.PRECRISIS_EMAIL_MODE;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({ id: "unexpected" });
  };

  assert.deepEqual(getPreCrisisEmailConfigurationStatus(), { status: "disabled", missing: [] });
  await assert.rejects(sendPreCrisisEmail(alert), /Email notifications are disabled/);
  assert.equal(fetchCount, 0);
});

test("server simulation mode takes precedence over disabled real delivery", () => {
  process.env.PRECRISIS_EMAIL_ENABLED = "false";
  process.env.PRECRISIS_EMAIL_MODE = "simulate";
  assert.equal(getPreCrisisEmailConfigurationStatus().status, "disabled");
  assert.equal(getPreCrisisEmailDeliveryMode(), "simulated");
});

test("simulation mode overrides automatic, manual-test, and demo transport paths", async () => {
  configureResend();
  process.env.PRECRISIS_EMAIL_ENABLED = "false";
  process.env.PRECRISIS_EMAIL_MODE = "simulate";
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({ id: "unexpected" });
  };
  const demo = {
    ...alert,
    eventKey: "precrisis-demo:fixture",
    scenarioId: "synthetic-test",
    severity: "Modeled threshold example",
    indicators: ["Synthetic only"],
    whyAttention: "Test fixture only",
    recommendedAction: "Review evidence",
  };

  assert.equal((await sendPreCrisisEmail(alert)).provider, "simulator");
  assert.equal((await sendConfiguredEmailTest()).provider, "simulator");
  assert.equal((await sendPreCrisisDemoEmail(demo)).provider, "simulator");
  assert.equal(fetchCount, 0);
});

test("Resend receives only server-configured addresses and the idempotency key", async () => {
  configureResend();
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return Response.json({ id: "resend-id-123" });
  };

  assert.deepEqual(getPreCrisisEmailConfigurationStatus(), { status: "configured", missing: [] });
  const result = await sendPreCrisisEmail(alert);

  assert.equal(requestUrl, "https://api.resend.com/emails");
  assert.equal(requestInit?.method, "POST");
  const headers = new Headers(requestInit?.headers);
  assert.equal(headers.get("Authorization"), "Bearer test-resend-key");
  assert.equal(headers.get("Idempotency-Key"), `pre-crisis-alert/${alert.eventKey}`);
  const body = JSON.parse(String(requestInit?.body)) as Record<string, unknown>;
  assert.equal(body.from, "alerts@example.test");
  assert.deepEqual(body.to, ["operator@example.test"]);
  assert.match(String(body.subject), /Assam/);
  assert.match(String(body.text), /Severity: Pre-crisis threshold crossing/);
  assert.match(String(body.text), /24\.5%/);
  assert.match(String(body.text), /20%/);
  assert.match(String(body.text), /2026-10-22T10:20:00.000Z/);
  assert.match(String(body.text), /forecast hazard indicator: 62\/100/i);
  assert.match(String(body.text), /not calibrated probabilities, verified live grid telemetry, or dispatch instructions/);
  assert.equal(result.provider, "resend");
  assert.equal(result.messageId, "resend-id-123");
  assert.doesNotMatch(JSON.stringify(result), /test-resend-key/);
});

test("manual Resend email test uses server configuration even when automatic alerts are disabled", async () => {
  configureResend();
  process.env.PRECRISIS_EMAIL_ENABLED = "false";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = async (_input, init) => {
    requestInit = init;
    return Response.json({ id: "resend-test-id" });
  };

  const result = await sendConfiguredEmailTest();
  const headers = new Headers(requestInit?.headers);
  const body = JSON.parse(String(requestInit?.body)) as Record<string, unknown>;
  assert.equal(result.provider, "resend");
  assert.equal(headers.get("Authorization"), "Bearer test-resend-key");
  assert.match(headers.get("Idempotency-Key") ?? "", /^manual-email-test\//);
  assert.deepEqual(body.to, ["operator@example.test"]);
  assert.match(String(body.subject), /Manual email connectivity test/);
  assert.match(String(body.text), /No pre-crisis alert was created or evaluated/);
  assert.equal(process.env.PRECRISIS_EMAIL_ENABLED, "false");
});

test("manual Gmail email test uses fake SMTP and remains independent of automatic sending", async () => {
  configureGmail();
  process.env.PRECRISIS_EMAIL_ENABLED = "false";
  let message: { readonly to: string; readonly subject: string } | undefined;
  const gmailProvider = createGmailEmailProvider(() => ({
    sendMail: async (value) => {
      message = value;
      return { messageId: "fake-smtp-id", accepted: ["operator@example.test"] };
    },
  }));

  const result = await sendConfiguredEmailTest({ gmailProvider });
  assert.equal(result.provider, "gmail");
  assert.equal(message?.to, "operator@example.test");
  assert.match(message?.subject ?? "", /manual email connectivity test/i);
  assert.equal(process.env.PRECRISIS_EMAIL_ENABLED, "false");
  assert.doesNotMatch(JSON.stringify(result), /alerts@gmail.com|operator@example.test/);
});

test("invalid server email configuration fails closed without a provider request", async () => {
  configureResend();
  process.env.PRECRISIS_EMAIL_ENABLED = "true";
  process.env.PRECRISIS_EMAIL_TO = "browser-injected@invalid";
  delete process.env.RESEND_API_KEY;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({ id: "unexpected" });
  };

  assert.equal(getPreCrisisEmailConfigurationStatus().status, "unconfigured");
  await assert.rejects(sendPreCrisisEmail(alert), /RESEND_API_KEY/);
  assert.equal(fetchCount, 0);
});

test("Resend demo uses mocked fetch, server configuration, a demo label, and a stable idempotency key", async () => {
  configureResend();
  process.env.PRECRISIS_EMAIL_ENABLED = "false";
  const demo = {
    ...alert,
    eventKey: "precrisis-demo:synthetic-storm-v1:2026-10-22",
    scenarioId: "synthetic-storm-v1",
    severity: "High modeled risk",
    indicators: ["Synthetic scenario input; not a measurement."],
    whyAttention: "The synthetic scenario crosses the heuristic review threshold.",
    recommendedAction: "Verify operating conditions through authoritative systems.",
  };
  let captured: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://api.resend.com/emails");
    captured = init;
    return Response.json({ id: "mocked-resend-demo-id" });
  };

  const result = await sendPreCrisisDemoEmail(demo);
  const body = JSON.parse(String(captured?.body)) as { subject: string; text: string };
  assert.equal(
    new Headers(captured?.headers).get("Idempotency-Key"),
    `pre-crisis-demo/${demo.eventKey}`,
  );
  assert.match(body.subject, /DEMO \/ SIMULATED SCENARIO/);
  assert.match(body.text, /not measured observations/i);
  assert.match(body.text, /22 Oct 2026, 15:50:00 IST/);
  assert.match(body.text, /not verified live grid telemetry/);
  assert.equal(result.provider, "resend");
  assert.equal(process.env.PRECRISIS_EMAIL_ENABLED, "false");
});

test("Gmail demo sends through fake SMTP with automatic alerts disabled", async () => {
  configureGmail();
  process.env.PRECRISIS_EMAIL_ENABLED = "false";
  const demo = {
    ...alert,
    eventKey: "precrisis-demo:synthetic-storm-v1:2026-10-22",
    scenarioId: "synthetic-storm-v1",
    severity: "High modeled risk",
    indicators: ["Synthetic scenario input; not a measurement."],
    whyAttention: "The synthetic scenario crosses the heuristic review threshold.",
    recommendedAction: "Verify operating conditions through authoritative systems.",
  };
  let captured: { subject: string; text: string } | undefined;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error("No API request is permitted from this fake SMTP test.");
  };
  const provider = createGmailEmailProvider(() => ({
    sendMail: async (message) => {
      captured = message;
      return { messageId: "fake-smtp-demo-id", accepted: [message.to] };
    },
  }));

  const result = await provider.sendDemoEmail(demo);
  assert.match(captured?.subject ?? "", /DEMO \/ SIMULATED SCENARIO/);
  assert.match(captured?.text ?? "", /simulated scenario inputs/i);
  assert.match(captured?.text ?? "", /not verified live grid telemetry/);
  assert.equal(result.provider, "gmail");
  assert.equal(fetchCount, 0);
  assert.equal(process.env.PRECRISIS_EMAIL_ENABLED, "false");
});

test("provider failures preserve definite and ambiguous outcomes", async () => {
  configureResend();
  for (const [statusCode, outcome] of [
    [400, "failed"],
    [503, "unknown"],
  ] as const) {
    globalThis.fetch = async () =>
      Response.json({ error: "provider detail" }, { status: statusCode });
    await assert.rejects(sendPreCrisisEmail(alert), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal("outcome" in error && error.outcome, outcome);
      assert.doesNotMatch(error.message, /provider detail|test-resend-key/);
      return true;
    });
  }
});

test("Gmail SMTP sends through the fake TLS transport with server-side configuration", async () => {
  configureGmail();
  let transportOptions:
    | {
        readonly host: "smtp.gmail.com";
        readonly port: 465;
        readonly secure: true;
        readonly auth: { readonly user: string; readonly pass: string };
      }
    | undefined;
  let message:
    | {
        readonly from: string;
        readonly to: string;
        readonly subject: string;
        readonly text: string;
      }
    | undefined;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error("Gmail SMTP test must not use fetch");
  };
  const provider = createGmailEmailProvider((options) => {
    transportOptions = options;
    return {
      sendMail: async (value) => {
        message = value;
        return { messageId: "smtp-message-123", accepted: ["operator@example.test"] };
      },
    };
  });

  assert.deepEqual(getPreCrisisEmailConfigurationStatus(), { status: "configured", missing: [] });
  const result = await provider.send(alert);

  assert.deepEqual(transportOptions, {
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: "alerts@gmail.com", pass: "secret-app-password" },
  });
  assert.equal(message?.from, "alerts@gmail.com");
  assert.equal(message?.to, "operator@example.test");
  assert.match(message?.subject ?? "", /Assam/);
  assert.match(message?.text ?? "", /not calibrated probabilities, verified live grid telemetry, or dispatch instructions/);
  assert.equal(result.provider, "gmail");
  assert.equal(result.messageId, "smtp-message-123");
  assert.equal(fetchCount, 0);
  assert.doesNotMatch(JSON.stringify(result), /secret-app-password|alerts@gmail.com/);
});

test("Gmail is disabled by default and invalid sender configuration fails without transport creation", async () => {
  configureGmail();
  delete process.env.PRECRISIS_EMAIL_ENABLED;
  let transportCount = 0;
  const provider = createGmailEmailProvider(() => {
    transportCount += 1;
    return { sendMail: async () => ({ messageId: "unexpected" }) };
  });

  assert.deepEqual(getPreCrisisEmailConfigurationStatus(), { status: "disabled", missing: [] });
  await assert.rejects(provider.send(alert), /Email notifications are disabled/);
  assert.equal(transportCount, 0);

  process.env.PRECRISIS_EMAIL_ENABLED = "true";
  process.env.PRECRISIS_EMAIL_FROM = "spoofed@example.test";
  assert.equal(getPreCrisisEmailConfigurationStatus().status, "unconfigured");
  await assert.rejects(provider.send(alert), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /PRECRISIS_EMAIL_FROM must match GMAIL_SMTP_USER/);
    assert.equal("diagnostic" in error && error.diagnostic, "configuration_invalid");
    assert.doesNotMatch(error.message, /secret-app-password|alerts@gmail.com|spoofed@example.test/);
    return true;
  });
  assert.equal(transportCount, 0);
});

test("Gmail test configuration reports missing values with a safe category and no transport", async () => {
  configureGmail();
  delete process.env.GMAIL_SMTP_APP_PASSWORD;
  let transportCount = 0;
  const provider = createGmailEmailProvider(() => {
    transportCount += 1;
    return { sendMail: async () => ({}) };
  });

  await assert.rejects(provider.sendTestEmail(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal("outcome" in error && error.outcome, "failed");
    assert.equal("diagnostic" in error && error.diagnostic, "configuration_missing");
    assert.doesNotMatch(
      error.message,
      /secret-app-password|alerts@gmail.com|operator@example.test/,
    );
    return true;
  });
  assert.equal(transportCount, 0);
});

test("Gmail SMTP failures do not expose credential details", async () => {
  configureGmail();
  const provider = createGmailEmailProvider(() => ({
    sendMail: async () => {
      throw new Error("Authentication failed for alerts@gmail.com secret-app-password");
    },
  }));

  await assert.rejects(provider.send(alert), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal("outcome" in error && error.outcome, "unknown");
    assert.equal("diagnostic" in error && error.diagnostic, "smtp_transport_unconfirmed");
    assert.doesNotMatch(error.message, /alerts@gmail.com|secret-app-password/);
    return true;
  });
});

test("Gmail classifies explicit SMTP rejection as failed without exposing response details", async () => {
  configureGmail();
  const provider = createGmailEmailProvider(() => ({
    sendMail: async () => {
      throw Object.assign(new Error("535 5.7.8 private SMTP response"), { code: "EAUTH" });
    },
  }));

  await assert.rejects(provider.sendTestEmail(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal("outcome" in error && error.outcome, "failed");
    assert.equal("diagnostic" in error && error.diagnostic, "smtp_auth_rejected");
    assert.doesNotMatch(error.message, /535|5\.7\.8|private SMTP response|alerts@gmail.com/);
    return true;
  });
});

test("Gmail only reports accepted when the configured recipient is confirmed", async () => {
  configureGmail();
  const provider = createGmailEmailProvider(() => ({
    sendMail: async () => ({ messageId: "private-id", accepted: ["other@example.test"] }),
  }));

  await assert.rejects(provider.sendTestEmail(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal("outcome" in error && error.outcome, "unknown");
    assert.equal("diagnostic" in error && error.diagnostic, "smtp_acceptance_unconfirmed");
    return true;
  });
});

test("Gmail test email uses only configured recipient and works while automatic email is disabled", async () => {
  configureGmail();
  process.env.PRECRISIS_EMAIL_ENABLED = "false";
  let captured:
    | {
        readonly from: string;
        readonly to: string;
        readonly subject: string;
        readonly text: string;
      }
    | undefined;
  const provider = createGmailEmailProvider(() => ({
    sendMail: async (message) => {
      captured = message;
      return { messageId: "fake-smtp-test-id", accepted: [message.to] };
    },
  }));

  const result = await provider.sendTestEmail();

  assert.equal(process.env.PRECRISIS_EMAIL_ENABLED, "false");
  assert.equal(captured?.from, "alerts@gmail.com");
  assert.equal(captured?.to, "operator@example.test");
  assert.match(captured?.subject ?? "", /manual email connectivity test/i);
  assert.match(captured?.text ?? "", /No pre-crisis alert was created or evaluated/);
  assert.match(captured?.text ?? "", /Provider acceptance does not confirm inbox delivery/);
  assert.equal(result.provider, "gmail");
  assert.equal(result.messageId, "fake-smtp-test-id");
});

test("Gmail test email does not construct transport for a non-Gmail provider", async () => {
  configureGmail();
  process.env.PRECRISIS_EMAIL_PROVIDER = "resend";
  let transportCount = 0;
  const provider = createGmailEmailProvider(() => {
    transportCount += 1;
    return { sendMail: async () => ({ messageId: "unexpected", accepted: ["nobody"] }) };
  });

  await assert.rejects(provider.sendTestEmail(), /Gmail to be selected as the provider/);
  assert.equal(transportCount, 0);
});

test("unknown provider selection fails closed without contacting a provider", async () => {
  process.env.PRECRISIS_EMAIL_ENABLED = "true";
  process.env.PRECRISIS_EMAIL_PROVIDER = "unknown-provider";
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({ id: "unexpected" });
  };

  assert.equal(getPreCrisisEmailConfigurationStatus().status, "unconfigured");
  await assert.rejects(sendPreCrisisEmail(alert), /PRECRISIS_EMAIL_PROVIDER/);
  assert.equal(fetchCount, 0);
});
