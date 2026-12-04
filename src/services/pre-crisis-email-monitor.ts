import type { ForecastRiskAssessment } from "./forecast-risk.ts";
import type { EmailProvider, EmailProviderResult, PreCrisisEmailAlert } from "./email-provider.ts";

export type EmailDeliveryMode = "disabled" | "unconfigured" | "real" | "simulated";
export type EmailOutboxOutcome = "accepted" | "simulated" | "failed" | "unknown";

export interface PersistedEmailAlert extends PreCrisisEmailAlert {
  readonly horizonHours: number;
  readonly forecastSource: string;
  readonly forecastRetrievedAt: string;
  readonly staleWeatherLocationCount: number;
  readonly crossingReason: string;
  readonly recommendedAction: string;
  readonly modelNotice: string;
}

export interface EmailOutboxClaim {
  readonly claimToken: string;
  readonly deliveryMode: "real" | "simulated";
  readonly alert: PersistedEmailAlert;
}

export type EmailOutboxClaimResult =
  | { readonly claimed: false; readonly status: string }
  | { readonly claimed: true; readonly claim: EmailOutboxClaim };

export type EmailMonitorRecordResult =
  | { readonly outcome: "below_threshold" }
  | {
      readonly outcome: "inserted" | "already_above";
      readonly eventKey: string;
      readonly alertId?: string;
    };

export interface EmailMonitorStore {
  recordEvaluation(
    risk: ForecastRiskAssessment,
    deliveryMode: EmailDeliveryMode,
  ): Promise<EmailMonitorRecordResult>;
  claim(eventKey: string): Promise<EmailOutboxClaimResult>;
  finish(input: {
    readonly eventKey: string;
    readonly claimToken: string;
    readonly outcome: EmailOutboxOutcome;
    readonly provider: string;
    readonly messageId?: string;
    readonly safeError?: string;
  }): Promise<boolean>;
}

export interface PreCrisisEmailMonitorDependencies {
  readonly authorize: (accessToken: unknown) => Promise<void>;
  readonly evaluate: () => Promise<ForecastRiskAssessment>;
  readonly getDeliveryMode: () => EmailDeliveryMode;
  readonly store: EmailMonitorStore;
  readonly realProvider: EmailProvider;
  readonly simulator: EmailProvider;
}

export interface PreCrisisEmailMonitorResult {
  readonly risk: ForecastRiskAssessment;
  readonly deliveryMode: EmailDeliveryMode;
  readonly eventKey?: string;
  readonly persistenceStatus: "below-threshold" | "inserted" | "already-existed" | "unavailable";
  readonly persistenceNotice: string;
  readonly emailNotification: {
    readonly status: "not_triggered" | "not_sent" | "simulated" | "accepted" | "failed" | "unknown";
    readonly notice: string;
    readonly messageId?: string;
  };
}

export function isForecastThresholdCrossed(
  risk: Pick<ForecastRiskAssessment, "projectedShortfallProbabilityPercent" | "thresholdPercent">,
): boolean {
  return risk.projectedShortfallProbabilityPercent >= risk.thresholdPercent;
}

function configurationNotice(mode: EmailDeliveryMode): string {
  if (mode === "disabled")
    return "Email delivery is disabled by server configuration; no email was sent.";
  if (mode === "unconfigured") return "Email delivery is not configured; no email was sent.";
  return "Email submission was not started; the saved outbox state will be checked on the next evaluation.";
}

function mapExistingStatus(status: string): PreCrisisEmailMonitorResult["emailNotification"] {
  if (status === "accepted") {
    return {
      status,
      notice: "The provider previously accepted this alert; inbox delivery is not confirmed.",
    };
  }
  if (status === "simulated") {
    return { status, notice: "This alert was simulated locally; no email was sent." };
  }
  if (status === "failed") {
    return {
      status,
      notice:
        "The provider rejected the last attempt. A bounded retry may occur after the cooldown.",
    };
  }
  if (status === "unknown" || status === "sending") {
    return {
      status: "unknown",
      notice:
        "The provider outcome is unknown; automatic resend is suppressed to avoid a duplicate.",
    };
  }
  if (status === "disabled")
    return { status: "not_sent", notice: "Email delivery is disabled; no email was sent." };
  if (status === "not_configured")
    return { status: "not_sent", notice: "Email delivery is not configured; no email was sent." };
  return { status: "not_sent", notice: "Email is pending; no provider acceptance is confirmed." };
}

function toEmailAlert(alert: PersistedEmailAlert): PreCrisisEmailAlert {
  return alert;
}

function classifyProviderError(error: unknown): {
  readonly outcome: "failed" | "unknown";
  readonly message: string;
} {
  const value =
    error && typeof error === "object" ? (error as { outcome?: unknown; message?: unknown }) : {};
  const outcome = value.outcome === "failed" ? "failed" : "unknown";
  return {
    outcome,
    message:
      typeof value.message === "string"
        ? value.message
        : "Email provider outcome could not be confirmed; no automatic resend will occur for an unknown outcome.",
  };
}

async function deliverClaim(
  claim: EmailOutboxClaim,
  store: EmailMonitorStore,
  provider: EmailProvider,
): Promise<PreCrisisEmailMonitorResult["emailNotification"]> {
  let result: EmailProviderResult | undefined;
  let outcome: EmailOutboxOutcome;
  let safeError: string | undefined;
  try {
    result = await provider.send(toEmailAlert(claim.alert));
    outcome = result.provider === "simulator" ? "simulated" : "accepted";
  } catch (error) {
    const classified = classifyProviderError(error);
    outcome = classified.outcome;
    safeError = classified.message.slice(0, 500);
  }

  let confirmed: boolean;
  try {
    confirmed = await store.finish({
      eventKey: claim.alert.eventKey,
      claimToken: claim.claimToken,
      outcome,
      provider: result?.provider ?? provider.name,
      messageId: result?.messageId,
      safeError,
    });
  } catch {
    confirmed = false;
  }
  if (!confirmed) {
    return {
      status: "unknown",
      notice: result
        ? "The provider accepted the request, but the outcome could not be durably recorded. Do not retry; inbox delivery is not confirmed."
        : "Provider outcome could not be durably recorded. Do not retry until alert history has been checked.",
    };
  }
  if (outcome === "accepted") {
    return {
      status: outcome,
      messageId: result?.messageId,
      notice: `${provider.name} accepted the email submission; inbox delivery is not confirmed.`,
    };
  }
  if (outcome === "simulated") {
    return {
      status: outcome,
      messageId: result?.messageId,
      notice: "Local email simulation accepted; no email was sent.",
    };
  }
  return {
    status: outcome,
    notice:
      safeError ??
      "Email submission failed; only bounded retries of definite failures are allowed.",
  };
}

export async function runPreCrisisEmailMonitor(
  accessToken: unknown,
  dependencies: PreCrisisEmailMonitorDependencies,
): Promise<PreCrisisEmailMonitorResult> {
  // Authentication/allowlist check is deliberately before forecast or database access.
  await dependencies.authorize(accessToken);
  const risk = await dependencies.evaluate();
  if (
    !Number.isFinite(risk.projectedShortfallProbabilityPercent) ||
    !Number.isFinite(risk.thresholdPercent) ||
    !Number.isFinite(risk.horizonHours) ||
    risk.thresholdPercent !== 20 ||
    risk.trigger !== isForecastThresholdCrossed(risk)
  ) {
    throw new Error("Forecast risk result is invalid or does not match the configured 20% policy.");
  }
  if (
    risk.projectedShortfallProbabilityPercent < 0 ||
    risk.projectedShortfallProbabilityPercent > 100
  ) {
    throw new Error("Forecast risk result is outside the supported 0–100% range.");
  }
  const deliveryMode = dependencies.getDeliveryMode();
  let record: EmailMonitorRecordResult;
  try {
    record = await dependencies.store.recordEvaluation(risk, deliveryMode);
  } catch {
    return {
      risk,
      deliveryMode,
      persistenceStatus: "unavailable",
      persistenceNotice:
        "Forecast evaluated, but durable alert/threshold state could not be confirmed. No email was sent.",
      emailNotification: {
        status:
          risk.projectedShortfallProbabilityPercent >= risk.thresholdPercent
            ? "not_sent"
            : "not_triggered",
        notice: "Email was not sent because durable threshold state could not be confirmed.",
      },
    };
  }

  if (record.outcome === "below_threshold") {
    return {
      risk,
      deliveryMode,
      persistenceStatus: "below-threshold",
      persistenceNotice: `Risk is below the ${risk.thresholdPercent}% threshold. Durable crossing state was reset; no alert was created.`,
      emailNotification: {
        status: "not_triggered",
        notice: "Risk is below threshold; no email was sent.",
      },
    };
  }

  const eventKey = record.eventKey;
  const persistenceStatus = record.outcome === "inserted" ? "inserted" : "already-existed";
  const persistenceNotice =
    record.outcome === "inserted"
      ? "Risk met or exceeded the threshold and the alert plus email outbox were saved atomically."
      : "Risk remains above threshold; the existing incident is retained and no duplicate alert was created.";
  if (deliveryMode === "disabled" || deliveryMode === "unconfigured") {
    return {
      risk,
      deliveryMode,
      eventKey,
      persistenceStatus,
      persistenceNotice,
      emailNotification: { status: "not_sent", notice: configurationNotice(deliveryMode) },
    };
  }

  try {
    const claimResult = await dependencies.store.claim(eventKey);
    if (!claimResult.claimed) {
      return {
        risk,
        deliveryMode,
        eventKey,
        persistenceStatus,
        persistenceNotice,
        emailNotification: mapExistingStatus(claimResult.status),
      };
    }
    const provider =
      claimResult.claim.deliveryMode === "simulated"
        ? dependencies.simulator
        : dependencies.realProvider;
    return {
      risk,
      deliveryMode,
      eventKey,
      persistenceStatus,
      persistenceNotice,
      emailNotification: await deliverClaim(claimResult.claim, dependencies.store, provider),
    };
  } catch {
    return {
      risk,
      deliveryMode,
      eventKey,
      persistenceStatus,
      persistenceNotice,
      emailNotification: {
        status: "unknown",
        notice:
          "Email outbox status could not be confirmed. No automatic resend will occur until durable status is checked.",
      },
    };
  }
}
