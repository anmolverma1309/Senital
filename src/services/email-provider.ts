import nodemailer from "nodemailer";
import { randomUUID } from "node:crypto";
import { formatTimestampIST } from "../lib/time-format.ts";

export interface PreCrisisEmailAlert {
  readonly eventKey: string;
  readonly highestRiskState: string;
  readonly projectedProbabilityPercent: number;
  readonly thresholdPercent: number;
  readonly evaluatedAt: string;
  readonly forecastHazardScore: number;
  readonly horizonHours?: number;
  readonly forecastSource?: string;
  readonly forecastRetrievedAt?: string;
  readonly staleWeatherLocationCount?: number;
  readonly crossingReason?: string;
  readonly recommendedAction?: string;
  readonly modelNotice?: string;
}

export interface PreCrisisEmailDemo extends PreCrisisEmailAlert {
  readonly scenarioId: string;
  readonly severity: string;
  readonly indicators: readonly string[];
  readonly whyAttention: string;
  readonly recommendedAction: string;
}

export interface EmailConfigurationStatus {
  readonly status: "disabled" | "unconfigured" | "configured";
  readonly missing: readonly string[];
}

export type PreCrisisEmailDeliveryMode = "disabled" | "unconfigured" | "real" | "simulated";

export type EmailOutcomeStatus = "accepted" | "failed" | "unknown";
export type ConfiguredEmailProviderName = "resend" | "gmail";

export interface EmailProviderResult {
  readonly provider: ConfiguredEmailProviderName | "simulator";
  readonly messageId: string;
  readonly acceptedAt: string;
}

export interface EmailProvider {
  readonly name: ConfiguredEmailProviderName | "simulator";
  readonly send: (alert: PreCrisisEmailAlert) => Promise<EmailProviderResult>;
}

export interface GmailTestEmailProvider extends EmailProvider {
  readonly name: "gmail";
  readonly sendTestEmail: () => Promise<EmailProviderResult>;
  readonly sendDemoEmail: (demo: PreCrisisEmailDemo) => Promise<EmailProviderResult>;
}

interface ResendConfiguration {
  readonly apiKey: string;
  readonly sender: string;
  readonly recipient: string;
}

interface GmailConfiguration {
  readonly user: string;
  readonly appPassword: string;
  readonly sender: string;
  readonly recipient: string;
}

export interface SmtpTransport {
  sendMail: (message: {
    readonly from: string;
    readonly to: string;
    readonly subject: string;
    readonly text: string;
  }) => Promise<{
    readonly messageId?: string;
    readonly accepted?: readonly unknown[];
    readonly rejected?: readonly unknown[];
  }>;
}

export type SmtpTransportFactory = (options: {
  readonly host: "smtp.gmail.com";
  readonly port: 465;
  readonly secure: true;
  readonly auth: { readonly user: string; readonly pass: string };
}) => SmtpTransport;

interface ResendResponse {
  readonly id?: unknown;
}

const RESEND_EMAIL_API = "https://api.resend.com/emails";
const REQUEST_TIMEOUT_MS = 8_000;
const SIMPLE_EMAIL = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/;

export class EmailProviderError extends Error {
  readonly outcome: Exclude<EmailOutcomeStatus, "accepted">;
  readonly diagnostic?: GmailSmtpDiagnostic;

  constructor(
    message: string,
    outcome: Exclude<EmailOutcomeStatus, "accepted">,
    diagnostic?: GmailSmtpDiagnostic,
  ) {
    super(message);
    this.name = "EmailProviderError";
    this.outcome = outcome;
    this.diagnostic = diagnostic;
  }
}

export type GmailSmtpDiagnostic =
  | "configuration_missing"
  | "configuration_invalid"
  | "provider_mismatch"
  | "smtp_auth_rejected"
  | "smtp_envelope_rejected"
  | "smtp_request_rejected"
  | "smtp_transport_unconfirmed"
  | "smtp_recipient_rejected"
  | "smtp_acceptance_unconfirmed";

function validAddress(value: string): boolean {
  return value.length <= 254 && SIMPLE_EMAIL.test(value);
}

function selectedProvider(): ConfiguredEmailProviderName | undefined {
  const configured = process.env.PRECRISIS_EMAIL_PROVIDER?.trim().toLowerCase();
  if (configured === undefined || configured === "") return undefined;
  if (configured === "resend" || configured === "gmail") return configured;
  return undefined;
}

function readResendConfiguration(): {
  readonly configuration?: ResendConfiguration;
  readonly missing: readonly string[];
} {
  const apiKey = process.env.RESEND_API_KEY?.trim() ?? "";
  const sender = process.env.PRECRISIS_EMAIL_FROM?.trim() ?? "";
  const recipient = process.env.PRECRISIS_EMAIL_TO?.trim() ?? "";
  const missing: string[] = [];

  if (!apiKey) missing.push("RESEND_API_KEY");
  if (!sender || !validAddress(sender))
    missing.push("PRECRISIS_EMAIL_FROM (valid sender email required)");
  if (!recipient || !validAddress(recipient)) {
    missing.push("PRECRISIS_EMAIL_TO (valid operator email required)");
  }
  if (missing.length > 0) return { missing };

  return { configuration: { apiKey, sender, recipient }, missing: [] };
}

function readGmailConfiguration(): {
  readonly configuration?: GmailConfiguration;
  readonly missing: readonly string[];
  readonly diagnostic?: "configuration_missing" | "configuration_invalid";
} {
  const user = process.env.GMAIL_SMTP_USER?.trim() ?? "";
  const appPassword = process.env.GMAIL_SMTP_APP_PASSWORD?.trim() ?? "";
  const sender = process.env.PRECRISIS_EMAIL_FROM?.trim() ?? "";
  const recipient = process.env.PRECRISIS_EMAIL_TO?.trim() ?? "";
  const missing: string[] = [];
  let missingValue = false;

  if (!user) {
    missing.push("GMAIL_SMTP_USER (valid Gmail address required)");
    missingValue = true;
  } else if (!validAddress(user)) {
    missing.push("GMAIL_SMTP_USER (valid Gmail address required)");
  }
  if (!appPassword) {
    missing.push("GMAIL_SMTP_APP_PASSWORD");
    missingValue = true;
  }
  if (!sender) {
    missing.push("PRECRISIS_EMAIL_FROM (valid sender email required)");
    missingValue = true;
  } else if (!validAddress(sender)) {
    missing.push("PRECRISIS_EMAIL_FROM (valid sender email required)");
  } else if (user && validAddress(user) && sender.toLowerCase() !== user.toLowerCase()) {
    missing.push("PRECRISIS_EMAIL_FROM must match GMAIL_SMTP_USER");
  }
  if (!recipient) {
    missing.push("PRECRISIS_EMAIL_TO (valid operator email required)");
    missingValue = true;
  } else if (!validAddress(recipient)) {
    missing.push("PRECRISIS_EMAIL_TO (valid operator email required)");
  }
  if (missing.length > 0) {
    return {
      missing,
      diagnostic: missingValue ? "configuration_missing" : "configuration_invalid",
    };
  }
  return { configuration: { user, appPassword, sender, recipient }, missing: [] };
}

function readProviderConfiguration(): {
  readonly provider?: ConfiguredEmailProviderName;
  readonly configuration?: ResendConfiguration | GmailConfiguration;
  readonly missing: readonly string[];
} {
  const provider = selectedProvider();
  if (!provider) return { missing: ["PRECRISIS_EMAIL_PROVIDER (must be resend or gmail)"] };
  const result = provider === "gmail" ? readGmailConfiguration() : readResendConfiguration();
  return { provider, ...result };
}

export function getPreCrisisEmailConfigurationStatus(): EmailConfigurationStatus {
  if (process.env.PRECRISIS_EMAIL_ENABLED !== "true") {
    return { status: "disabled", missing: [] };
  }
  const { configuration, missing } = readProviderConfiguration();
  return configuration
    ? { status: "configured", missing: [] }
    : { status: "unconfigured", missing };
}

/** Server-only mode selector. Simulation takes precedence and never invokes a real provider. */
export function getPreCrisisEmailDeliveryMode(): PreCrisisEmailDeliveryMode {
  if (process.env.PRECRISIS_EMAIL_MODE === "simulate") return "simulated";
  if (process.env.PRECRISIS_EMAIL_ENABLED !== "true") return "disabled";
  return getPreCrisisEmailConfigurationStatus().status === "configured" ? "real" : "unconfigured";
}

export function isPreCrisisEmailSimulationEnabled(): boolean {
  return process.env.PRECRISIS_EMAIL_MODE === "simulate";
}

async function simulatedEmailAcceptance(): Promise<EmailProviderResult> {
  return {
    provider: "simulator",
    messageId: `email-simulation-${randomUUID()}`,
    acceptedAt: new Date().toISOString(),
  };
}

function normalizedState(value: string): string {
  const normalized = value.trim().replace(/[\r\n]+/g, " ");
  if (!normalized || normalized.length > 100) {
    throw new EmailProviderError("The alert state is invalid; email was not submitted.", "failed");
  }
  return normalized;
}

function validateAlert(alert: PreCrisisEmailAlert): void {
  if (
    typeof alert.eventKey !== "string" ||
    alert.eventKey.length === 0 ||
    alert.eventKey.length > 100 ||
    typeof alert.highestRiskState !== "string" ||
    !Number.isFinite(alert.projectedProbabilityPercent) ||
    alert.projectedProbabilityPercent < 0 ||
    alert.projectedProbabilityPercent > 100 ||
    !Number.isFinite(alert.thresholdPercent) ||
    alert.thresholdPercent < 0 ||
    alert.thresholdPercent > 100 ||
    !Number.isFinite(Date.parse(alert.evaluatedAt)) ||
    !Number.isFinite(alert.forecastHazardScore) ||
    alert.forecastHazardScore < 0 ||
    alert.forecastHazardScore > 100
  ) {
    throw new EmailProviderError("Alert values are invalid; email was not submitted.", "failed");
  }
}

function readResendResponse(value: unknown): ResendResponse | undefined {
  if (!value || typeof value !== "object") return undefined;
  return value as ResendResponse;
}

async function sendResendEmail(
  alert: PreCrisisEmailAlert,
  configuration: ResendConfiguration,
): Promise<EmailProviderResult> {
  validateAlert(alert);

  const state = normalizedState(alert.highestRiskState);
  const subject = `[URGENT] Grid Sentinel pre-crisis alert — ${state} (${alert.projectedProbabilityPercent}%)`;
  const text = buildEmailText(alert, state);

  return sendResendMessage(configuration, subject, text, `pre-crisis-alert/${alert.eventKey}`);
}

async function sendResendMessage(
  configuration: ResendConfiguration,
  subject: string,
  text: string,
  idempotencyKey: string,
): Promise<EmailProviderResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(RESEND_EMAIL_API, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${configuration.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: configuration.sender,
        to: [configuration.recipient],
        subject,
        text,
      }),
      signal: controller.signal,
    });

    const responseText = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(responseText);
    } catch {
      throw new EmailProviderError(
        "Resend returned an unreadable response; email submission status is unknown. Do not retry this alert.",
        "unknown",
      );
    }
    if (!response.ok) {
      const outcome =
        response.status >= 500 || response.status === 408 || response.status === 429
          ? "unknown"
          : "failed";
      throw new EmailProviderError(
        outcome === "unknown"
          ? `Resend returned HTTP ${response.status}; submission status is unknown. Do not retry this alert.`
          : `Resend rejected the email request (HTTP ${response.status}). Check server-side sender and domain configuration.`,
        outcome,
      );
    }

    const resendResponse = readResendResponse(parsed);
    if (typeof resendResponse?.id !== "string" || resendResponse.id.length === 0) {
      throw new EmailProviderError(
        "Resend did not confirm an email ID; submission status is unknown. Do not retry this alert.",
        "unknown",
      );
    }
    return {
      provider: "resend",
      messageId: resendResponse.id,
      acceptedAt: new Date().toISOString(),
    };
  } catch (error) {
    if (error instanceof EmailProviderError) throw error;
    if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw new EmailProviderError(
        "Resend timed out; it may have accepted the email. Status is unknown. Do not retry this alert.",
        "unknown",
      );
    }
    throw new EmailProviderError(
      "Resend could not be reached; email submission status is unknown. Do not retry this alert.",
      "unknown",
    );
  } finally {
    clearTimeout(timeout);
  }
}

function buildDemoEmailText(demo: PreCrisisEmailDemo): string {
  return [
    "DEMO / SIMULATED SCENARIO — NOT A LIVE GRID CRISIS",
    "",
    `Scenario: ${demo.scenarioId}`,
    `Severity: ${demo.severity} (manual demonstration using simulated scenario inputs)`,
    `Event timestamp: ${formatTimestampIST(new Date(demo.evaluatedAt))}`,
    `Risk estimate: ${demo.projectedProbabilityPercent}%`,
    `Automatic alert threshold: ${demo.thresholdPercent}%`,
    `Relevant forecast hazard score: ${demo.forecastHazardScore}/100 (scenario-derived indicator)`,
    "",
    "Synthetic scenario parameters and indicators (not measured observations):",
    ...demo.indicators.map((indicator) => `- ${indicator}`),
    "",
    `Why this scenario warrants attention: ${demo.whyAttention}`,
    `Recommended preventive action: ${demo.recommendedAction}`,
    `Scenario identifier: ${demo.eventKey}`,
    "",
    "This email was explicitly requested as a demonstration. Inputs and outputs are simulated model scenarios, not verified live grid telemetry, a calibrated blackout probability, or dispatch instructions.",
  ].join("\n");
}

async function sendResendDemoEmail(
  demo: PreCrisisEmailDemo,
  configuration: ResendConfiguration,
): Promise<EmailProviderResult> {
  validateAlert(demo);
  const state = normalizedState(demo.highestRiskState);
  return sendResendMessage(
    configuration,
    `[DEMO / SIMULATED SCENARIO] ${demo.severity} — ${state}`,
    buildDemoEmailText(demo),
    `pre-crisis-demo/${demo.eventKey}`,
  );
}

function buildEmailText(alert: PreCrisisEmailAlert, state: string): string {
  const evaluatedAt = new Date(alert.evaluatedAt);
  const eventTime = Number.isFinite(evaluatedAt.getTime())
    ? `${formatTimestampIST(evaluatedAt)} (${evaluatedAt.toISOString()} UTC)`
    : `${alert.evaluatedAt} UTC`;
  return [
    "URGENT — Grid Sentinel AI pre-crisis forecast alert",
    "",
    "Severity: Pre-crisis threshold crossing (model estimate; not a verified incident)",
    `Forecast scenario / affected area: ${state} state forecast, next ${alert.horizonHours ?? "unspecified"} hours`,
    `Event identifier: ${alert.eventKey}`,
    `Projected grid shortfall-risk estimate: ${alert.projectedProbabilityPercent}%`,
    `Configured threshold: ${alert.thresholdPercent}% (inclusive crossing: risk >= threshold)`,
    `Forecast horizon: ${alert.horizonHours ?? "Not supplied"} hours`,
    `Event/evaluation timestamp: ${eventTime}`,
    `Forecast hazard indicator: ${alert.forecastHazardScore}/100`,
    `Forecast source: ${alert.forecastSource ?? "Open-Meteo forecast inputs and seeded Monte Carlo heuristic"}`,
    ...(alert.forecastRetrievedAt ? [`Forecast data retrieved: ${alert.forecastRetrievedAt} (UTC)`] : []),
    ...(typeof alert.staleWeatherLocationCount === "number"
      ? [`Stale forecast locations: ${alert.staleWeatherLocationCount}`]
      : []),
    `Why this crossed: ${alert.crossingReason ?? `The estimate met or exceeded ${alert.thresholdPercent}%.`}`,
    `Recommended preparedness action: ${alert.recommendedAction ?? "Review the forecast and verify conditions with operator telemetry before taking action."}`,
    ...(alert.modelNotice ? [`Model limitation: ${alert.modelNotice}`] : []),
    "",
    "These are heuristic model estimates based on forecast inputs, not calibrated probabilities, verified live grid telemetry, or dispatch instructions. Confirm with authorized operational sources before acting.",
  ].join("\n");
}

async function sendGmailMessage(
  configuration: GmailConfiguration,
  message: { readonly subject: string; readonly text: string },
  createTransport: SmtpTransportFactory,
): Promise<EmailProviderResult> {
  try {
    const transport = createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: configuration.user, pass: configuration.appPassword },
    });
    const info = await transport.sendMail({
      from: configuration.sender,
      to: configuration.recipient,
      subject: message.subject,
      text: message.text,
    });
    const acceptedRecipient = info.accepted?.some((value) =>
      smtpAddressMatches(value, configuration.recipient),
    );
    const rejectedRecipient = info.rejected?.some((value) =>
      smtpAddressMatches(value, configuration.recipient),
    );
    if (rejectedRecipient) {
      throw new EmailProviderError(
        "Gmail SMTP rejected the configured recipient; the test email was not accepted.",
        "failed",
        "smtp_recipient_rejected",
      );
    }
    if (!info.messageId || !acceptedRecipient) {
      throw new EmailProviderError(
        "Gmail SMTP did not confirm acceptance; submission status is unknown. Do not retry this alert.",
        "unknown",
        "smtp_acceptance_unconfirmed",
      );
    }
    return {
      provider: "gmail",
      messageId: info.messageId,
      acceptedAt: new Date().toISOString(),
    };
  } catch (error) {
    if (error instanceof EmailProviderError) throw error;
    const classification = classifySmtpError(error);
    throw new EmailProviderError(
      classification.outcome === "failed"
        ? "Gmail SMTP rejected the email submission. Check server-side Gmail configuration."
        : "Gmail SMTP could not confirm email acceptance; status is unknown. Do not retry this email.",
      classification.outcome,
      classification.diagnostic,
    );
  }
}

function smtpAddressMatches(value: unknown, recipient: string): boolean {
  const address =
    typeof value === "string"
      ? value
      : value && typeof value === "object" && "address" in value
        ? (value as { readonly address?: unknown }).address
        : undefined;
  return typeof address === "string" && address.trim().toLowerCase() === recipient.toLowerCase();
}

function classifySmtpError(error: unknown): {
  readonly outcome: "failed" | "unknown";
  readonly diagnostic: GmailSmtpDiagnostic;
} {
  const details =
    error && typeof error === "object"
      ? (error as {
          readonly code?: unknown;
          readonly responseCode?: unknown;
        })
      : {};
  if (details.code === "EAUTH") {
    return { outcome: "failed", diagnostic: "smtp_auth_rejected" };
  }
  if (details.code === "EENVELOPE") {
    return { outcome: "failed", diagnostic: "smtp_envelope_rejected" };
  }
  const responseCode = Number(details.responseCode);
  if (Number.isInteger(responseCode) && responseCode >= 400 && responseCode <= 599) {
    return { outcome: "failed", diagnostic: "smtp_request_rejected" };
  }
  return { outcome: "unknown", diagnostic: "smtp_transport_unconfirmed" };
}

export function createGmailEmailProvider(
  createTransport: SmtpTransportFactory = (options) => nodemailer.createTransport(options),
): GmailTestEmailProvider {
  return {
    name: "gmail",
    async send(alert) {
      if (process.env.PRECRISIS_EMAIL_ENABLED !== "true") {
        throw new EmailProviderError("Email notifications are disabled.", "failed");
      }
      const { configuration, missing, diagnostic } = readGmailConfiguration();
      if (!configuration) {
        throw new EmailProviderError(
          `Gmail email is not configured. Set valid server-side values for ${missing.join(", ")}.`,
          "failed",
          diagnostic ?? "configuration_invalid",
        );
      }
      validateAlert(alert);
      const state = normalizedState(alert.highestRiskState);
      const subject = `[URGENT] Grid Sentinel pre-crisis alert — ${state} (${alert.projectedProbabilityPercent}%)`;
      return sendGmailMessage(
        configuration,
        { subject, text: buildEmailText(alert, state) },
        createTransport,
      );
    },
    async sendTestEmail() {
      if (selectedProvider() !== "gmail") {
        throw new EmailProviderError(
          "Gmail test email requires Gmail to be selected as the provider.",
          "failed",
          "provider_mismatch",
        );
      }
      const { configuration, missing, diagnostic } = readGmailConfiguration();
      if (!configuration) {
        throw new EmailProviderError(
          `Gmail email is not configured. Set valid server-side values for ${missing.join(", ")}.`,
          "failed",
          diagnostic ?? "configuration_invalid",
        );
      }
      return sendGmailMessage(
        configuration,
        {
          subject: "[Grid Sentinel] Manual email connectivity test",
          text: [
            "Grid Sentinel AI manual email connectivity test.",
            "",
            "This harmless message was explicitly requested by an authorized operator.",
            "No pre-crisis alert was created or evaluated.",
            "Provider acceptance does not confirm inbox delivery.",
          ].join("\n"),
        },
        createTransport,
      );
    },
    async sendDemoEmail(demo) {
      const { configuration, missing, diagnostic } = readGmailConfiguration();
      if (!configuration) {
        throw new EmailProviderError(
          `Gmail email is not configured. Set valid server-side values for ${missing.join(", ")}.`,
          "failed",
          diagnostic ?? "configuration_invalid",
        );
      }
      validateAlert(demo);
      const state = normalizedState(demo.highestRiskState);
      return sendGmailMessage(
        configuration,
        {
          subject: `[DEMO / SIMULATED SCENARIO] ${demo.severity} — ${state}`,
          text: buildDemoEmailText(demo),
        },
        createTransport,
      );
    },
  };
}

const gmailEmailProvider = createGmailEmailProvider();

export function sendGmailTestEmail(): Promise<EmailProviderResult> {
  return gmailEmailProvider.sendTestEmail();
}

export async function sendConfiguredEmailTest(
  dependencies: { readonly gmailProvider?: GmailTestEmailProvider } = {},
): Promise<EmailProviderResult> {
  if (isPreCrisisEmailSimulationEnabled()) return simulatedEmailAcceptance();
  const { provider, configuration, missing } = readProviderConfiguration();
  if (!provider || !configuration) {
    throw new EmailProviderError(
      `Email test is not configured. Set valid server-side values for ${missing.join(", ")}.`,
      "failed",
      "configuration_missing",
    );
  }
  if (provider === "gmail") {
    return (dependencies.gmailProvider ?? gmailEmailProvider).sendTestEmail();
  }

  return sendResendMessage(
    configuration as ResendConfiguration,
    "[Grid Sentinel] Manual email connectivity test",
    [
      "Grid Sentinel AI manual email connectivity test.",
      "",
      "This harmless message was explicitly requested by an authorized operator.",
      "No pre-crisis alert was created or evaluated.",
      "Provider acceptance does not confirm inbox delivery.",
    ].join("\n"),
    `manual-email-test/${randomUUID()}`,
  );
}

export async function sendPreCrisisEmail(alert: PreCrisisEmailAlert): Promise<EmailProviderResult> {
  if (isPreCrisisEmailSimulationEnabled()) return simulatedEmailAcceptance();
  if (process.env.PRECRISIS_EMAIL_ENABLED !== "true") {
    throw new EmailProviderError("Email notifications are disabled.", "failed");
  }
  const { provider, configuration, missing } = readProviderConfiguration();
  if (!provider || !configuration) {
    throw new EmailProviderError(
      `Email is not configured. Set valid server-side values for ${missing.join(", ")}.`,
      "failed",
    );
  }
  if (provider === "gmail") return gmailEmailProvider.send(alert);
  return sendResendEmail(alert, configuration as ResendConfiguration);
}

/** Explicitly invoked demo path. The caller must enforce development and operator authorization. */
export async function sendPreCrisisDemoEmail(
  demo: PreCrisisEmailDemo,
): Promise<EmailProviderResult> {
  if (isPreCrisisEmailSimulationEnabled()) return simulatedEmailAcceptance();
  const { provider, configuration, missing } = readProviderConfiguration();
  if (!provider || !configuration) {
    throw new EmailProviderError(
      `Email demo is not configured. Set valid server-side values for ${missing.join(", ")}.`,
      "failed",
      "configuration_missing",
    );
  }
  if (provider === "gmail") return gmailEmailProvider.sendDemoEmail(demo);
  validateAlert(demo);
  return sendResendDemoEmail(demo, configuration as ResendConfiguration);
}

export const resendEmailProvider: EmailProvider = {
  name: "resend",
  send: sendPreCrisisEmail,
};
