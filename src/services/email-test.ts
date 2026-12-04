import { EmailProviderError, type EmailProviderResult } from "./email-provider.ts";

export type ManualEmailTestStatus = "accepted" | "simulated" | "failed" | "unknown";
export type ManualEmailTestFailureCategory =
  | "configuration_missing"
  | "configuration_invalid"
  | "provider_mismatch"
  | "authentication_rejected"
  | "smtp_rejected"
  | "transport_unconfirmed"
  | "acceptance_unconfirmed"
  | "unknown";

export interface ManualEmailTestResult {
  readonly status: ManualEmailTestStatus;
  readonly notice: string;
  readonly failureCategory?: ManualEmailTestFailureCategory;
}

export interface ManualEmailTestContext {
  readonly isEnabled: boolean;
  readonly accessToken: string;
}

export interface ManualEmailTestDependencies {
  readonly authorize: (accessToken: string) => Promise<void>;
  readonly sendTestEmail: () => Promise<EmailProviderResult>;
}

export function isManualEmailTestEnabled(): boolean {
  return process.env.PRECRISIS_EMAIL_TEST_ENABLED === "true";
}

export async function runManualEmailTest(
  context: ManualEmailTestContext,
  dependencies: ManualEmailTestDependencies,
): Promise<ManualEmailTestResult> {
  await dependencies.authorize(context.accessToken);
  if (!context.isEnabled) {
    throw new Error("Manual email testing is disabled by server configuration.");
  }

  try {
    const result = await dependencies.sendTestEmail();
    if (result.provider === "simulator") {
      return {
        status: "simulated",
        notice: "Local email simulation accepted; no email was sent.",
      };
    }
    const providerName = result.provider === "gmail" ? "Gmail SMTP" : "Resend";
    return {
      status: "accepted",
      notice: `${providerName} accepted the test email; inbox delivery is not confirmed.`,
    };
  } catch (error) {
    const outcome =
      error && typeof error === "object" && "outcome" in error
        ? (error as { readonly outcome?: unknown }).outcome
        : undefined;
    if (error instanceof EmailProviderError && error.diagnostic) {
      console.warn("[pre-crisis-email-test] provider outcome classification", {
        outcome: error.outcome,
        diagnostic: error.diagnostic,
      });
    }
    const failureCategory = getFailureCategory(error);
    return {
      status: outcome === "failed" ? "failed" : "unknown",
      failureCategory,
      notice:
        outcome === "failed"
          ? "The test email was rejected. Check server-side provider configuration; details are withheld."
          : "The provider outcome could not be confirmed. Do not retry immediately; details are withheld.",
    };
  }
}

function getFailureCategory(error: unknown): ManualEmailTestFailureCategory {
  if (!(error instanceof EmailProviderError) || !error.diagnostic) return "unknown";
  switch (error.diagnostic) {
    case "configuration_missing":
    case "configuration_invalid":
    case "provider_mismatch":
      return error.diagnostic;
    case "smtp_auth_rejected":
      return "authentication_rejected";
    case "smtp_envelope_rejected":
    case "smtp_request_rejected":
    case "smtp_recipient_rejected":
      return "smtp_rejected";
    case "smtp_transport_unconfirmed":
      return "transport_unconfirmed";
    case "smtp_acceptance_unconfirmed":
      return "acceptance_unconfirmed";
  }
}
