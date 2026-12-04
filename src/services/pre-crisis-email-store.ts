import type { ForecastRiskAssessment } from "./forecast-risk.ts";
import type {
  EmailDeliveryMode,
  EmailMonitorStore,
  EmailMonitorRecordResult,
  EmailOutboxClaimResult,
  EmailOutboxClaim,
  EmailOutboxOutcome,
} from "./pre-crisis-email-monitor.ts";

const REQUEST_TIMEOUT_MS = 8_000;

function getConfig(): { readonly url: string; readonly key: string } {
  const rawUrl = process.env.SUPABASE_URL?.trim() ?? "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  if (!rawUrl || !key) {
    throw new Error(
      "Pre-crisis email state could not be loaded: server database configuration is missing.",
    );
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Pre-crisis email state could not be loaded: server database URL is invalid.");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
  ) {
    throw new Error("Pre-crisis email state could not be loaded: server database URL is invalid.");
  }
  return { url: url.toString().replace(/\/$/, ""), key };
}

async function request(path: string, body: unknown): Promise<unknown> {
  const { url, key } = getConfig();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${url}/rest/v1/rpc/${path}`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      // Do not return PostgREST/SQL bodies to the client or logs.
      throw new Error(`Pre-crisis email database operation failed (HTTP ${response.status}).`);
    }
    return await response.json();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Pre-crisis email database operation")) {
      throw error;
    }
    throw new Error(
      controller.signal.aborted
        ? "Pre-crisis email database operation timed out. The saved state may need to be refreshed."
        : "Pre-crisis email database could not be reached. No email outcome is confirmed.",
    );
  } finally {
    clearTimeout(timeout);
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Pre-crisis email database returned an invalid response.");
  }
  return value as Record<string, unknown>;
}

function requiredString(object: Record<string, unknown>, key: string): string {
  const value = object[key];
  if (typeof value !== "string" || !value) {
    throw new Error("Pre-crisis email database returned an invalid response.");
  }
  return value;
}

function mapClaim(value: unknown): EmailOutboxClaimResult {
  const row = asObject(value);
  if (row.claimed === false) {
    return {
      claimed: false,
      status: typeof row.status === "string" ? row.status : "unknown",
    };
  }
  if (row.claimed !== true)
    throw new Error("Pre-crisis email database returned an invalid response.");
  const deliveryMode = row.delivery_mode;
  if (deliveryMode !== "real" && deliveryMode !== "simulated") {
    throw new Error("Pre-crisis email database returned an invalid response.");
  }
  const number = (key: string) => {
    const value = Number(row[key]);
    if (!Number.isFinite(value))
      throw new Error("Pre-crisis email database returned an invalid response.");
    return value;
  };
  return {
    claimed: true,
    claim: {
      claimToken: requiredString(row, "claim_token"),
      deliveryMode,
      alert: {
        eventKey: requiredString(row, "event_key"),
        highestRiskState: requiredString(row, "highest_risk_state"),
        projectedProbabilityPercent: number("projected_probability_percent"),
        thresholdPercent: number("threshold_percent"),
        horizonHours: number("horizon_hours"),
        forecastHazardScore: number("forecast_hazard_score"),
        evaluatedAt: requiredString(row, "evaluated_at"),
        forecastSource: requiredString(row, "forecast_source"),
        forecastRetrievedAt: requiredString(row, "forecast_retrieved_at"),
        staleWeatherLocationCount: number("stale_weather_location_count"),
        crossingReason: requiredString(row, "crossing_reason"),
        recommendedAction: requiredString(row, "recommended_action"),
        modelNotice: requiredString(row, "model_notice"),
      },
    },
  };
}

export function createPreCrisisEmailStore(): EmailMonitorStore {
  return {
    async recordEvaluation(risk: ForecastRiskAssessment, deliveryMode: EmailDeliveryMode) {
      const value = await request("record_pre_crisis_email_evaluation", {
        p_projected_risk: risk.projectedShortfallProbabilityPercent,
        p_threshold: risk.thresholdPercent,
        p_horizon_hours: risk.horizonHours,
        p_highest_risk_state: risk.highestRiskState,
        p_forecast_hazard_score: risk.forecastHazardScore,
        p_evaluated_at: risk.generatedAt,
        p_forecast_retrieved_at: risk.weatherFetchedAt,
        p_stale_weather_location_count: risk.staleWeatherLocationCount,
        p_model_notice: risk.modelNotice,
        p_delivery_mode: deliveryMode,
      });
      const row = asObject(value);
      const outcome = row.outcome;
      if (outcome === "below_threshold") return { outcome } satisfies EmailMonitorRecordResult;
      if (outcome !== "inserted" && outcome !== "already_above") {
        throw new Error("Pre-crisis email database returned an invalid response.");
      }
      return {
        outcome,
        eventKey: requiredString(row, "event_key"),
        ...(typeof row.alert_id === "string" ? { alertId: row.alert_id } : {}),
      } satisfies EmailMonitorRecordResult;
    },
    async claim(eventKey: string) {
      return mapClaim(await request("claim_pre_crisis_email", { p_event_key: eventKey }));
    },
    async finish(input: {
      readonly eventKey: string;
      readonly claimToken: string;
      readonly outcome: EmailOutboxOutcome;
      readonly provider: string;
      readonly messageId?: string;
      readonly safeError?: string;
    }) {
      const row = asObject(
        await request("finish_pre_crisis_email", {
          p_event_key: input.eventKey,
          p_claim_token: input.claimToken,
          p_outcome: input.outcome,
          p_provider_name: input.provider,
          p_provider_message_id: input.messageId ?? null,
          p_safe_error: input.safeError ?? null,
        }),
      );
      return row.confirmed === true;
    },
  };
}

export type { EmailOutboxClaim, EmailOutboxOutcome };
