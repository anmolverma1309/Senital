import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { getSmsConfigurationStatus, sendPreCrisisSms } from "./sms-provider.ts";

const originalFetch = globalThis.fetch;
const envNames = [
  "PRECRISIS_SMS_SEND_ENABLED",
  "PRECRISIS_SMS_MODE",
  "FAST2SMS_API_KEY",
  "FAST2SMS_SENDER_ID",
  "FAST2SMS_DLT_TEMPLATE_ID",
  "PRECRISIS_SMS_RECIPIENTS",
] as const;
const originalEnvironment = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));

const alert = {
  event_key: "precrisis:assam:2026-10-20T14:20:20",
  highest_risk_state: "Assam",
  projected_probability_percent: 24.5,
  horizon_hours: 24,
};

function configureProvider(): void {
  delete process.env.PRECRISIS_SMS_MODE;
  process.env.PRECRISIS_SMS_SEND_ENABLED = "true";
  process.env.FAST2SMS_API_KEY = "test-api-key";
  process.env.FAST2SMS_SENDER_ID = "GRIDAI";
  process.env.FAST2SMS_DLT_TEMPLATE_ID = "123456";
  process.env.PRECRISIS_SMS_RECIPIENTS = "+919876543210,9876543211";
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const name of envNames) {
    const value = originalEnvironment[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("SMS is disabled by default and does not contact the provider", async () => {
  delete process.env.PRECRISIS_SMS_SEND_ENABLED;
  delete process.env.PRECRISIS_SMS_MODE;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({});
  };

  assert.deepEqual(getSmsConfigurationStatus(), { status: "disabled", missing: [] });
  await assert.rejects(sendPreCrisisSms(alert), /SMS sending is disabled/);
  assert.equal(fetchCount, 0);
});

test("simulation mode is explicit and never enables the real provider", async () => {
  configureProvider();
  process.env.PRECRISIS_SMS_MODE = "simulate";
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({});
  };

  assert.deepEqual(getSmsConfigurationStatus(), { status: "simulated", missing: [] });
  await assert.rejects(sendPreCrisisSms(alert), /SMS sending is disabled/);
  assert.equal(fetchCount, 0);
});

test("unknown SMS mode fails closed", () => {
  process.env.PRECRISIS_SMS_MODE = "unexpected";
  process.env.PRECRISIS_SMS_SEND_ENABLED = "true";
  assert.deepEqual(getSmsConfigurationStatus(), {
    status: "unconfigured",
    missing: ["PRECRISIS_SMS_MODE (must be simulate or fast2sms)"],
  });
});

test("enabled sending reports missing configuration without contacting provider", async () => {
  process.env.PRECRISIS_SMS_SEND_ENABLED = "true";
  delete process.env.FAST2SMS_API_KEY;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({});
  };

  const status = getSmsConfigurationStatus();
  assert.equal(status.status, "unconfigured");
  assert.ok(status.missing.includes("FAST2SMS_API_KEY"));
  await assert.rejects(sendPreCrisisSms(alert), /FAST2SMS_API_KEY/);
  assert.equal(fetchCount, 0);
});

test("rejects malformed or non-Indian recipient configuration", async () => {
  configureProvider();
  process.env.PRECRISIS_SMS_RECIPIENTS = "not-a-phone";
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({});
  };

  assert.equal(getSmsConfigurationStatus().status, "unconfigured");
  await assert.rejects(sendPreCrisisSms(alert), /PRECRISIS_SMS_RECIPIENTS/);
  assert.equal(fetchCount, 0);
});

test("submits only the documented Fast2SMS DLT POST contract and records provider acceptance", async () => {
  configureProvider();
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return Response.json({
      return: true,
      request_id: "provider-request-123",
      message: ["Message sent successfully"],
    });
  };

  const result = await sendPreCrisisSms(alert);

  assert.equal(requestUrl, "https://www.fast2sms.com/dev/bulkV2");
  assert.equal(requestInit?.method, "POST");
  const headers = new Headers(requestInit?.headers);
  assert.equal(headers.get("Authorization"), "test-api-key");
  const body = JSON.parse(String(requestInit?.body)) as Record<string, unknown>;
  assert.deepEqual(body, {
    sender_id: "GRIDAI",
    message: 123456,
    variables_values: "Assam|24.5|24",
    route: "dlt",
    numbers: "9876543210,9876543211",
    udf1: alert.event_key,
  });
  assert.equal(result.provider, "fast2sms");
  assert.equal(result.requestId, "provider-request-123");
  assert.equal("providerResponse" in result, false);
  assert.equal(JSON.stringify(result).includes("test-api-key"), false);
});

test("provider rejection is a definite failure and response contents are not surfaced", async () => {
  configureProvider();
  globalThis.fetch = async () => Response.json({ return: false, message: ["sensitive detail"] });

  await assert.rejects(sendPreCrisisSms(alert), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal("outcome" in error && error.outcome, "failed");
    assert.doesNotMatch(error.message, /sensitive detail|test-api-key/);
    return true;
  });
});

test("ambiguous provider failure is marked unknown and is not retried", async () => {
  configureProvider();
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response("upstream failure", { status: 503 });
  };

  await assert.rejects(sendPreCrisisSms(alert), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal("outcome" in error && error.outcome, "unknown");
    assert.match(error.message, /Do not retry/);
    return true;
  });
  assert.equal(fetchCount, 1);
});

test("a malformed success response has unknown outcome and is never retried", async () => {
  configureProvider();
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({ return: true });
  };

  await assert.rejects(sendPreCrisisSms(alert), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal("outcome" in error && error.outcome, "unknown");
    assert.match(error.message, /request ID/);
    return true;
  });
  assert.equal(fetchCount, 1);
});

test("a transport timeout is treated as ambiguous rather than retried", async () => {
  configureProvider();
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw Object.assign(new Error("timed out"), { name: "AbortError" });
  };

  await assert.rejects(sendPreCrisisSms(alert), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal("outcome" in error && error.outcome, "unknown");
    assert.match(error.message, /will not be retried automatically/);
    return true;
  });
  assert.equal(fetchCount, 1);
});

test("invalid alert metrics are rejected before the provider call", async () => {
  configureProvider();
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return Response.json({});
  };

  await assert.rejects(
    sendPreCrisisSms({ ...alert, projected_probability_percent: 120 }),
    /Alert values are invalid/,
  );
  assert.equal(fetchCount, 0);
});
