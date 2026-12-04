export interface SmsAlert {
  readonly event_key: string;
  readonly highest_risk_state: string;
  readonly projected_probability_percent: number;
  readonly horizon_hours: number;
}

export interface SmsConfigurationStatus {
  readonly status: "disabled" | "simulated" | "unconfigured" | "configured" | "schema_unavailable";
  readonly missing: readonly string[];
}

export type SmsProviderName = "fast2sms" | "simulator";

export interface SmsProviderResult {
  readonly provider: SmsProviderName;
  readonly requestId: string;
  readonly acceptedAt: string;
}

export type SmsOutcomeStatus = "accepted" | "failed" | "unknown";

export interface SmsProvider {
  readonly name: SmsProviderName;
  readonly send: (alert: SmsAlert) => Promise<SmsProviderResult>;
}

interface Fast2SmsConfig {
  readonly apiKey: string;
  readonly senderId: string;
  readonly templateId: number;
  readonly recipients: readonly string[];
}

interface Fast2SmsResponse {
  readonly return?: unknown;
  readonly request_id?: unknown;
}

const FAST2SMS_BULK_API = "https://www.fast2sms.com/dev/bulkV2";
const REQUEST_TIMEOUT_MS = 8_000;
const INDIA_MOBILE = /^(?:\+?91)?([6-9]\d{9})$/;

export class SmsProviderError extends Error {
  readonly outcome: Exclude<SmsOutcomeStatus, "accepted">;

  constructor(message: string, outcome: Exclude<SmsOutcomeStatus, "accepted">) {
    super(message);
    this.name = "SmsProviderError";
    this.outcome = outcome;
  }
}

function readConfig(): { readonly config?: Fast2SmsConfig; readonly missing: readonly string[] } {
  const apiKey = process.env.FAST2SMS_API_KEY?.trim() ?? "";
  const senderId = process.env.FAST2SMS_SENDER_ID?.trim() ?? "";
  const rawTemplateId = process.env.FAST2SMS_DLT_TEMPLATE_ID?.trim() ?? "";
  const rawRecipients = process.env.PRECRISIS_SMS_RECIPIENTS?.trim() ?? "";
  const missing: string[] = [];

  if (!apiKey) missing.push("FAST2SMS_API_KEY");
  if (!senderId) missing.push("FAST2SMS_SENDER_ID");
  if (!rawTemplateId) missing.push("FAST2SMS_DLT_TEMPLATE_ID");
  if (!rawRecipients) missing.push("PRECRISIS_SMS_RECIPIENTS");

  if (missing.length) return { missing };
  if (!/^[A-Z]{3,6}$/.test(senderId)) {
    return { missing: ["FAST2SMS_SENDER_ID (must be a DLT-approved 3–6 letter header)"] };
  }
  if (!/^\d+$/.test(rawTemplateId) || !Number.isSafeInteger(Number(rawTemplateId))) {
    return { missing: ["FAST2SMS_DLT_TEMPLATE_ID (must be the numeric approved DLT template ID)"] };
  }

  const recipients: string[] = [];
  for (const rawRecipient of rawRecipients.split(",")) {
    const match = INDIA_MOBILE.exec(rawRecipient.trim());
    if (!match) {
      return {
        missing: ["PRECRISIS_SMS_RECIPIENTS (use comma-separated Indian mobile numbers)"],
      };
    }
    recipients.push(match[1]);
  }
  if (recipients.length === 0 || new Set(recipients).size !== recipients.length) {
    return {
      missing: ["PRECRISIS_SMS_RECIPIENTS (must contain unique, valid Indian mobile numbers)"],
    };
  }

  return {
    config: {
      apiKey,
      senderId,
      templateId: Number(rawTemplateId),
      recipients,
    },
    missing: [],
  };
}

export function getSmsConfigurationStatus(): SmsConfigurationStatus {
  const mode = process.env.PRECRISIS_SMS_MODE;
  if (mode === "simulate") return { status: "simulated", missing: [] };
  if (mode && mode !== "fast2sms") {
    return {
      status: "unconfigured",
      missing: ["PRECRISIS_SMS_MODE (must be simulate or fast2sms)"],
    };
  }
  if (process.env.PRECRISIS_SMS_SEND_ENABLED !== "true") {
    return { status: "disabled", missing: [] };
  }
  const { config, missing } = readConfig();
  return config ? { status: "configured", missing: [] } : { status: "unconfigured", missing };
}

function templateVariable(value: string): string {
  const normalized = value.trim().replace(/[|\r\n]/g, " ");
  if (!normalized || normalized.length > 100) {
    throw new SmsProviderError(
      "The alert contains a value that cannot be used in the approved SMS template.",
      "failed",
    );
  }
  return normalized;
}

function readProviderResponse(value: unknown): Fast2SmsResponse | undefined {
  if (!value || typeof value !== "object") return undefined;
  return value as Fast2SmsResponse;
}

export async function sendPreCrisisSms(alert: SmsAlert): Promise<SmsProviderResult> {
  if (
    process.env.PRECRISIS_SMS_MODE === "simulate" ||
    process.env.PRECRISIS_SMS_SEND_ENABLED !== "true"
  ) {
    throw new SmsProviderError("SMS sending is disabled.", "failed");
  }
  const { config, missing } = readConfig();
  if (!config) {
    throw new SmsProviderError(
      `Fast2SMS is not configured. Set valid server-side values for ${missing.join(", ")}.`,
      "failed",
    );
  }
  if (
    typeof alert.event_key !== "string" ||
    alert.event_key.length === 0 ||
    alert.event_key.length > 100 ||
    typeof alert.highest_risk_state !== "string" ||
    !Number.isFinite(alert.projected_probability_percent) ||
    alert.projected_probability_percent < 0 ||
    alert.projected_probability_percent > 100 ||
    !Number.isInteger(alert.horizon_hours) ||
    alert.horizon_hours <= 0 ||
    alert.horizon_hours > 168
  ) {
    throw new SmsProviderError("Alert values are invalid; SMS was not submitted.", "failed");
  }

  const variables = [
    templateVariable(alert.highest_risk_state),
    templateVariable(String(alert.projected_probability_percent)),
    templateVariable(String(alert.horizon_hours)),
  ].join("|");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(FAST2SMS_BULK_API, {
      method: "POST",
      headers: {
        Authorization: config.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sender_id: config.senderId,
        message: config.templateId,
        variables_values: variables,
        route: "dlt",
        numbers: config.recipients.join(","),
        udf1: alert.event_key.slice(0, 100),
      }),
      signal: controller.signal,
    });
    const responseBody = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(responseBody);
    } catch {
      throw new SmsProviderError(
        "Fast2SMS returned an unreadable response; submission status is unknown. Do not retry this alert.",
        "unknown",
      );
    }

    if (!response.ok) {
      const outcome =
        response.status >= 500 || response.status === 408 || response.status === 429
          ? "unknown"
          : "failed";
      throw new SmsProviderError(
        outcome === "unknown"
          ? `Fast2SMS returned HTTP ${response.status}; submission status is unknown. Do not retry this alert.`
          : `Fast2SMS rejected the request (HTTP ${response.status}). Check the server-side provider and DLT configuration.`,
        outcome,
      );
    }

    const providerResponse = readProviderResponse(parsed);
    if (providerResponse?.return === false) {
      throw new SmsProviderError(
        "Fast2SMS rejected the alert request. Check the sender, DLT template, account balance, and provider logs.",
        "failed",
      );
    }
    if (
      providerResponse?.return !== true ||
      typeof providerResponse.request_id !== "string" ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(providerResponse.request_id)
    ) {
      throw new SmsProviderError(
        "Fast2SMS response did not confirm a request ID; submission status is unknown. Do not retry this alert.",
        "unknown",
      );
    }

    return {
      provider: "fast2sms",
      requestId: providerResponse.request_id,
      acceptedAt: new Date().toISOString(),
    };
  } catch (error) {
    if (error instanceof SmsProviderError) throw error;
    if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw new SmsProviderError(
        "Fast2SMS timed out; the provider may have accepted the request. Status is unknown and this alert will not be retried automatically.",
        "unknown",
      );
    }
    throw new SmsProviderError(
      "Fast2SMS could not be reached; submission status is unknown. This alert will not be retried automatically.",
      "unknown",
    );
  } finally {
    clearTimeout(timeout);
  }
}

export const fast2SmsProvider: SmsProvider = {
  name: "fast2sms",
  send: sendPreCrisisSms,
};
