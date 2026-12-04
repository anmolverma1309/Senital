import { buildDeterministicGridInterpretation } from "./grid-interpretation.ts";
import { evaluateForecastRiskFromWeather } from "./forecast-risk.ts";
import { INDIAN_STATE_CAPITALS, type CapitalWeatherData } from "./weather-service.ts";
import type { PreCrisisEmailDemo } from "./email-provider.ts";

const DEMO_SCENARIO_ID = "synthetic-storm-v1";
const ONE_HOUR_MS = 60 * 60 * 1000;
const HOURS_IN_SCENARIO = 24;

export interface PreCrisisEmailDemoRecord {
  readonly event_key: string;
  readonly generated_at: string;
  readonly projected_probability_percent: number;
  readonly threshold_percent: number;
  readonly horizon_hours: number;
  readonly highest_risk_state: string;
  readonly forecast_hazard_score: number;
  readonly model_notice: string;
  readonly notification_status: "not_sent";
  readonly provider_message_id: null;
}

export interface PreCrisisEmailDemoScenario {
  readonly demo: PreCrisisEmailDemo;
  readonly record: PreCrisisEmailDemoRecord;
  readonly indicators: readonly string[];
  readonly recommendedAction: string;
  readonly modelNotice: string;
}

export function buildPreCrisisEmailDemoScenario(generatedAt: string): PreCrisisEmailDemoScenario {
  const generatedTime = Date.parse(generatedAt);
  if (!Number.isFinite(generatedTime)) throw new Error("Demo timestamp is invalid.");
  const weather = buildSyntheticStormForecast(new Date(generatedTime));
  const risk = evaluateForecastRiskFromWeather(weather, new Date(generatedTime).toISOString());
  const eventDate = new Date(generatedTime).toISOString().slice(0, 10);
  const eventKey = `precrisis-demo:${DEMO_SCENARIO_ID}:${eventDate}`;
  const indicators = [
    "Synthetic 24-hour Assam storm forecast scenario; no live weather or telemetry is used.",
    "Synthetic scenario parameters (not measured observations): 45°C temperature, 100% precipitation probability, 100 km/h wind gusts, and WMO code 95.",
    `Existing seeded baseline: ${risk.baselineMonteCarloProbabilityPercent}% model estimate across its deterministic simulation run.`,
    `Forecast-adjusted heuristic: ${risk.projectedShortfallProbabilityPercent}% against the unchanged ${risk.thresholdPercent}% threshold.`,
    `Combined forecast hazard score: ${risk.forecastHazardScore}/100 from the existing risk calculation.`,
  ];
  const interpretation = buildDeterministicGridInterpretation({
    provenance: ["Predefined synthetic storm inputs", "Existing forecast-risk and grid models"],
    generatedAt: risk.generatedAt,
    weatherFetchedAt: risk.weatherFetchedAt,
    staleWeatherLocationCount: 0,
    forecastRisk: {
      projectedRiskPercent: risk.projectedShortfallProbabilityPercent,
      thresholdPercent: risk.thresholdPercent,
      horizonHours: risk.horizonHours,
      baselineMonteCarloPercent: risk.baselineMonteCarloProbabilityPercent,
      hazardScore: risk.forecastHazardScore,
      highestRiskState: risk.highestRiskState,
    },
    unavailableEvidence: ["Live grid telemetry", "Live weather forecast"],
  });
  const recommendedAction =
    interpretation.content.match(/Recommended action: ([\s\S]*?)(?:\n\n|$)/)?.[1] ??
    "Review the model inputs and verify operating conditions through authoritative operator systems.";
  const modelNotice =
    "DEMO / SIMULATED SCENARIO. Synthetic forecast inputs evaluated by the existing heuristic; not live weather, verified grid telemetry, or a calibrated blackout probability.";

  const demo: PreCrisisEmailDemo = {
    eventKey,
    highestRiskState: risk.highestRiskState,
    projectedProbabilityPercent: risk.projectedShortfallProbabilityPercent,
    thresholdPercent: risk.thresholdPercent,
    evaluatedAt: risk.generatedAt,
    forecastHazardScore: risk.forecastHazardScore,
    scenarioId: DEMO_SCENARIO_ID,
    severity: risk.trigger ? "High modeled risk" : "Elevated modeled advisory",
    indicators,
    whyAttention: `The predefined synthetic inputs produce a ${risk.projectedShortfallProbabilityPercent}% forecast-adjusted heuristic, ${risk.trigger ? "at or above" : "below"} the unchanged ${risk.thresholdPercent}% review threshold. This is a demonstration result only.`,
    recommendedAction,
  };
  const record: PreCrisisEmailDemoRecord = {
    event_key: eventKey,
    generated_at: risk.generatedAt,
    projected_probability_percent: risk.projectedShortfallProbabilityPercent,
    threshold_percent: risk.thresholdPercent,
    horizon_hours: HOURS_IN_SCENARIO,
    highest_risk_state: risk.highestRiskState,
    forecast_hazard_score: risk.forecastHazardScore,
    model_notice: modelNotice,
    notification_status: "not_sent",
    provider_message_id: null,
  };

  return { demo, record, indicators, recommendedAction, modelNotice };
}

function buildSyntheticStormForecast(now: Date): readonly CapitalWeatherData[] {
  const location = INDIAN_STATE_CAPITALS.find((candidate) => candidate.state === "Assam");
  if (!location) throw new Error("The predefined demo location is missing.");
  const at = (hour: number) => new Date(now.getTime() + hour * ONE_HOUR_MS).toISOString();
  const hourly = Array.from({ length: HOURS_IN_SCENARIO }, (_, hour) => ({
    time: at(hour),
    temperatureCelsius: 45,
    apparentTemperatureCelsius: 48,
    relativeHumidityPercent: 90,
    precipitationProbabilityPercent: 100,
    precipitationMm: 25,
    cloudCoverPercent: 100,
    windSpeedKmh: 80,
    windGustsKmh: 100,
    weatherCode: 95,
    weatherDescription: "Synthetic severe thunderstorm scenario",
  }));

  return [
    {
      location,
      timezone: "Asia/Kolkata",
      fetchedAt: now.toISOString(),
      isStale: false,
      current: {
        observedAt: now.toISOString(),
        temperatureCelsius: 45,
        apparentTemperatureCelsius: 48,
        relativeHumidityPercent: 90,
        precipitationMm: 25,
        rainMm: 25,
        showersMm: 0,
        cloudCoverPercent: 100,
        windSpeedKmh: 80,
        windDirectionDegrees: 180,
        windGustsKmh: 100,
        weatherCode: 95,
        weatherDescription: "Synthetic severe thunderstorm scenario",
        isDay: false,
      },
      hourly,
    },
  ];
}

export type PreCrisisEmailDemoStatus = "accepted" | "simulated" | "failed" | "unknown" | "not_sent";

export interface PreCrisisEmailDemoResult {
  readonly status: PreCrisisEmailDemoStatus;
  readonly notice: string;
  readonly eventKey: string;
  readonly scenarioId: string;
  readonly riskEstimatePercent: number;
  readonly thresholdPercent: number;
  readonly generatedAt: string;
  readonly indicators: readonly string[];
  readonly recommendedAction: string;
  readonly modelNotice: string;
}

export interface RunPreCrisisEmailDemoContext {
  readonly isDevelopment: boolean;
  readonly accessToken: string;
}

export interface RunPreCrisisEmailDemoDependencies {
  readonly authorize: (accessToken: string) => Promise<void>;
  readonly persistAlert: (
    record: PreCrisisEmailDemoRecord,
  ) => Promise<"inserted" | "already-existed">;
  readonly sendDemoEmail: (demo: PreCrisisEmailDemo) => Promise<{ readonly provider: string }>;
  readonly now: () => Date;
}

let demoRequestInFlight = false;

export async function runPreCrisisEmailDemo(
  context: RunPreCrisisEmailDemoContext,
  dependencies: RunPreCrisisEmailDemoDependencies,
): Promise<PreCrisisEmailDemoResult> {
  if (!context.isDevelopment) {
    throw new Error("The pre-crisis email demo is available only in development.");
  }
  await dependencies.authorize(context.accessToken);
  const scenario = buildPreCrisisEmailDemoScenario(dependencies.now().toISOString());
  const resultBase = {
    eventKey: scenario.demo.eventKey,
    scenarioId: scenario.demo.scenarioId,
    riskEstimatePercent: scenario.demo.projectedProbabilityPercent,
    thresholdPercent: scenario.demo.thresholdPercent,
    generatedAt: scenario.demo.evaluatedAt,
    indicators: scenario.indicators,
    recommendedAction: scenario.recommendedAction,
    modelNotice: scenario.modelNotice,
  };
  if (demoRequestInFlight) {
    return {
      status: "not_sent",
      notice: "A pre-crisis email demo is already running; no second email was submitted.",
      ...resultBase,
    };
  }

  demoRequestInFlight = true;
  try {
    let saveOutcome: "inserted" | "already-existed";
    try {
      saveOutcome = await dependencies.persistAlert(scenario.record);
    } catch {
      return {
        ...resultBase,
        status: "failed",
        notice: "The demo scenario was not saved; no email was submitted.",
      };
    }
    if (saveOutcome === "already-existed") {
      return {
        ...resultBase,
        status: "not_sent",
        notice: "This demo scenario was already processed today; no duplicate email was submitted.",
      };
    }

    try {
      const sent = await dependencies.sendDemoEmail(scenario.demo);
      if (sent.provider === "simulator") {
        return {
          ...resultBase,
          status: "simulated",
          notice: "Local email simulation accepted; no email was sent.",
        };
      }
      if (sent.provider !== "gmail" && sent.provider !== "resend") {
        return {
          ...resultBase,
          status: "unknown",
          notice:
            "The provider did not confirm email acceptance. The saved demo will not be retried today.",
        };
      }
      return {
        ...resultBase,
        status: "accepted",
        notice: `${sent.provider === "gmail" ? "Gmail SMTP" : "Resend"} accepted the demo email; inbox delivery is not confirmed.`,
      };
    } catch (error) {
      const outcome =
        error && typeof error === "object" && "outcome" in error
          ? (error as { readonly outcome?: unknown }).outcome
          : undefined;
      return {
        ...resultBase,
        status: outcome === "failed" ? "failed" : "unknown",
        notice:
          outcome === "failed"
            ? "The provider rejected the demo email. The saved scenario will not be retried today."
            : "Email acceptance could not be confirmed. The saved scenario will not be retried today.",
      };
    }
  } finally {
    demoRequestInFlight = false;
  }
}
