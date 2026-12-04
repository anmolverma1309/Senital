import type {
  SmsConfigurationStatus,
  SmsAlert,
  SmsProvider,
  SmsOutcomeStatus,
} from "./sms-provider.ts";
import { fast2SmsProvider } from "./sms-provider.ts";
import { smsSimulator } from "./sms-simulator.ts";

export interface SmsAlertFlowResult {
  readonly status: "not_sent" | "simulated" | "accepted" | "failed" | "unknown";
  readonly notice: string;
  readonly requestId?: string;
}

export interface SmsAlertFlowDependencies {
  readonly provider: SmsProvider;
  readonly simulator: SmsProvider;
  readonly persist: (input: {
    readonly eventKey: string;
    readonly status: Exclude<SmsOutcomeStatus, "accepted"> | "accepted";
    readonly providerMessageId?: string | null;
    readonly error?: string | null;
    readonly updatedAt: string;
  }) => Promise<void>;
  readonly now: () => string;
}

const productionDependencies: SmsAlertFlowDependencies = {
  provider: fast2SmsProvider,
  simulator: smsSimulator,
  persist: async (input) => {
    const { updatePreCrisisSmsStatus } = await import("./alert-store");
    await updatePreCrisisSmsStatus(input.eventKey, {
      status: input.status,
      providerMessageId: input.providerMessageId,
      error: input.error,
      updatedAt: input.updatedAt,
    });
  },
  now: () => new Date().toISOString(),
};

export async function notifyNewPreCrisisAlert(
  alert: SmsAlert,
  saveOutcome: "inserted" | "already-existed",
  configuration: SmsConfigurationStatus,
  dependencies: SmsAlertFlowDependencies = productionDependencies,
): Promise<SmsAlertFlowResult> {
  if (saveOutcome === "already-existed") {
    return {
      status: "not_sent",
      notice: "This alert already exists; SMS was not submitted again.",
    };
  }
  if (configuration.status === "disabled") {
    return {
      status: "not_sent",
      notice: "SMS sending is disabled; no SMS was submitted.",
    };
  }
  if (configuration.status === "unconfigured") {
    return {
      status: "not_sent",
      notice: `SMS is enabled but Fast2SMS setup is incomplete (${configuration.missing.join(", ")}); no SMS was submitted.`,
    };
  }
  if (configuration.status === "schema_unavailable") {
    return {
      status: "not_sent",
      notice: `SMS status storage could not be reached (${configuration.missing.join(", ")}); no SMS was submitted.`,
    };
  }

  if (configuration.status === "simulated") {
    const result = await dependencies.simulator.send(alert);
    return {
      status: "simulated",
      notice: `SMS simulation accepted locally (${result.requestId}); no message was sent and no provider was contacted.`,
      requestId: result.requestId,
    };
  }

  let status: SmsAlertFlowResult["status"] = "unknown";
  let notice = "SMS submission status is unknown. Do not retry this alert.";
  let requestId: string | undefined;
  let error: string | undefined;

  try {
    const result = await dependencies.provider.send(alert);
    status = "accepted";
    requestId = result.requestId;
    notice = `${result.provider} accepted the request (${result.requestId}); delivery to a handset is not confirmed.`;
  } catch (caught) {
    const providerError =
      caught && typeof caught === "object" && "outcome" in caught
        ? (caught as { readonly outcome?: unknown; readonly message?: unknown })
        : undefined;
    const outcome =
      providerError?.outcome === "failed" || providerError?.outcome === "unknown"
        ? providerError.outcome
        : "unknown";
    status = outcome;
    error =
      typeof providerError?.message === "string"
        ? providerError.message
        : "SMS provider outcome could not be determined; do not retry this alert.";
    notice = error;
  }

  try {
    await dependencies.persist({
      eventKey: alert.event_key,
      status,
      providerMessageId: requestId ?? null,
      error: error ?? null,
      updatedAt: dependencies.now(),
    });
  } catch {
    notice +=
      " The provider outcome could not be saved to alert history; this event will not be submitted again automatically.";
  }

  return {
    status,
    notice,
    ...(requestId ? { requestId } : {}),
  };
}
