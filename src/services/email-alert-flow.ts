import type {
  EmailConfigurationStatus,
  EmailOutcomeStatus,
  EmailProvider,
  PreCrisisEmailAlert,
} from "./email-provider.ts";
import { resendEmailProvider } from "./email-provider.ts";

export interface PreCrisisEmailFlowResult {
  readonly status: "not_triggered" | "not_sent" | "simulated" | "accepted" | "failed" | "unknown";
  readonly notice: string;
  readonly messageId?: string;
}

export interface PreCrisisEmailFlowDependencies {
  readonly provider: EmailProvider;
}

export type PreCrisisAlertSaveOutcome = "inserted" | "already-existed";

export interface PersistAndNotifyPreCrisisEmailDependencies extends PreCrisisEmailFlowDependencies {
  readonly persistAlert: () => Promise<PreCrisisAlertSaveOutcome>;
  readonly getConfiguration: () => EmailConfigurationStatus;
}

export type PersistAndNotifyPreCrisisEmailResult =
  | {
      readonly triggered: false;
      readonly saveOutcome: null;
      readonly notification: PreCrisisEmailFlowResult;
    }
  | {
      readonly triggered: true;
      readonly saveOutcome: PreCrisisAlertSaveOutcome;
      readonly notification: PreCrisisEmailFlowResult;
    };

const productionDependencies: PreCrisisEmailFlowDependencies = {
  provider: resendEmailProvider,
};

export async function notifyNewPreCrisisEmail(
  alert: PreCrisisEmailAlert,
  thresholdCrossed: boolean,
  saveOutcome: PreCrisisAlertSaveOutcome | "unavailable",
  configuration: EmailConfigurationStatus,
  dependencies: PreCrisisEmailFlowDependencies = productionDependencies,
): Promise<PreCrisisEmailFlowResult> {
  if (!thresholdCrossed) {
    return { status: "not_triggered", notice: "Risk is below threshold; no email was sent." };
  }
  if (saveOutcome === "unavailable") {
    return {
      status: "not_sent",
      notice: "Alert persistence was not confirmed; no email was sent.",
    };
  }
  if (saveOutcome === "already-existed") {
    return { status: "not_sent", notice: "This alert already exists; email was not sent again." };
  }
  if (configuration.status === "disabled") {
    return { status: "not_sent", notice: "Email notifications are disabled; no email was sent." };
  }
  if (configuration.status === "unconfigured") {
    return {
      status: "not_sent",
      notice: `Email is enabled but provider setup is incomplete (${configuration.missing.join(", ")}); no email was sent.`,
    };
  }

  try {
    const result = await dependencies.provider.send(alert);
    return {
      status: result.provider === "simulator" ? "simulated" : "accepted",
      notice:
        result.provider === "simulator"
          ? `Email simulation accepted locally (${result.messageId}); no email was sent.`
          : `${result.provider === "gmail" ? "Gmail SMTP" : "Resend"} accepted the email request (${result.messageId}); inbox delivery is not confirmed.`,
      messageId: result.messageId,
    };
  } catch (caught) {
    const providerError =
      caught && typeof caught === "object" && "outcome" in caught
        ? (caught as { readonly outcome?: unknown; readonly message?: unknown })
        : undefined;
    const outcome: EmailOutcomeStatus =
      providerError?.outcome === "failed" || providerError?.outcome === "unknown"
        ? providerError.outcome
        : "unknown";
    return {
      status: outcome,
      notice:
        typeof providerError?.message === "string"
          ? providerError.message
          : "Email provider outcome could not be determined; do not retry this alert.",
    };
  }
}

export async function persistThenNotifyPreCrisisEmail(
  alert: PreCrisisEmailAlert,
  thresholdCrossed: boolean,
  dependencies: PersistAndNotifyPreCrisisEmailDependencies,
): Promise<PersistAndNotifyPreCrisisEmailResult> {
  if (!thresholdCrossed) {
    return {
      triggered: false,
      saveOutcome: null,
      notification: {
        status: "not_triggered",
        notice: "Risk is below threshold; no email was sent.",
      },
    };
  }
  const saveOutcome = await dependencies.persistAlert();
  const notification = await notifyNewPreCrisisEmail(
    alert,
    true,
    saveOutcome,
    dependencies.getConfiguration(),
    { provider: dependencies.provider },
  );
  return { triggered: true, saveOutcome, notification };
}
