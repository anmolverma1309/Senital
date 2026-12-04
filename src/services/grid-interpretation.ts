export interface GridInterpretationEvidence {
  readonly provenance: readonly string[];
  readonly unavailableEvidence?: readonly string[];
  readonly generatedAt?: string;
  readonly weatherFetchedAt?: string;
  readonly staleWeatherLocationCount?: number;
  readonly weatherLocations?: readonly {
    readonly state: string;
    readonly capital: string;
    readonly observedAt: string;
    readonly temperatureCelsius: number;
    readonly precipitationMm: number;
    readonly windSpeedKmh: number;
    readonly cloudCoverPercent: number;
  }[];
  readonly historicalReplay?: {
    readonly dataAvailable: boolean;
    readonly replayStart?: string;
    readonly replayEnd?: string;
    readonly peakDemandMw?: number | string;
    readonly peakRenewableGenerationMw?: number | string;
    readonly minimumReserveMarginPercent?: number | string;
    readonly maximumBlackoutProbability?: number | string;
  };
  readonly grid?: {
    readonly stressIndex?: number;
    readonly reserveMarginPercent?: number;
    readonly systemHealthScore?: number;
    readonly highestRiskState?: string;
  };
  readonly forecastRisk?: {
    readonly projectedRiskPercent?: number;
    readonly thresholdPercent?: number;
    readonly horizonHours?: number;
    readonly baselineMonteCarloPercent?: number;
    readonly hazardScore?: number;
    readonly highestRiskState?: string;
  };
  readonly monteCarlo?: {
    readonly simulations?: number;
    readonly blackoutEstimatePercent?: number;
    readonly meanReserveMarginPercent?: number;
    readonly expectedUnservedEnergyMwh?: number;
  };
  readonly simulationScenario?: {
    readonly label: string;
    readonly stressIndex?: number;
    readonly reserveMarginPercent?: number;
    readonly estimatedDeficitGw?: number;
    readonly conditions?: readonly string[];
  };
  readonly optimizer?: {
    readonly systemPriority?: string;
    readonly projectedReserveMarginPercent?: number;
    readonly residualRiskScore?: number;
    readonly recommendedActions?: readonly {
      readonly state: string;
      readonly action: string;
      readonly targetMw: number;
      readonly reason: string;
    }[];
  };
}

export interface GridInterpretation {
  readonly content: string;
  readonly sources: readonly string[];
  readonly mode: "deterministic" | "ai";
  readonly fallbackReason?: GridInterpretationFallbackReason;
  readonly fallbackDiagnostic?: GridInterpretationFallbackDiagnostic;
}

export type GridInterpretationFallbackReason =
  "not_configured" | "provider_error" | "timeout" | "invalid_response" | "empty_response";

export type GridInterpretationFailureCategory =
  | "configuration"
  | "http_error"
  | "network_failure"
  | "timeout"
  | "invalid_response"
  | "empty_response"
  | "unknown_failure";

export interface GridInterpretationFallbackDiagnostic {
  readonly category: GridInterpretationFailureCategory;
  readonly httpStatus?: number;
}

export class GridInterpretationFallbackError extends Error {
  readonly reason: GridInterpretationFallbackReason;
  readonly diagnostic: GridInterpretationFallbackDiagnostic;

  constructor(
    reason: GridInterpretationFallbackReason,
    message: string,
    diagnostic?: GridInterpretationFallbackDiagnostic,
  ) {
    super(message);
    this.name = "GridInterpretationFallbackError";
    this.reason = reason;
    this.diagnostic = diagnostic ?? { category: "unknown_failure" };
  }
}

export function addSourceAttribution(
  result: GridInterpretation,
  source: string,
): GridInterpretation {
  return result.mode === "ai" ? { ...result, sources: [source, ...result.sources] } : result;
}

function finite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value);
}

function formatMetric(label: string, value: number | undefined, unit: string): string | undefined {
  return finite(value) ? `${label}: ${value}${unit}` : undefined;
}

export function buildDeterministicGridInterpretation(
  evidence: GridInterpretationEvidence,
): GridInterpretation {
  const facts = [
    formatMetric("Grid stress index", evidence.grid?.stressIndex, "/100"),
    formatMetric("National reserve margin", evidence.grid?.reserveMarginPercent, "%"),
    formatMetric("System health score", evidence.grid?.systemHealthScore, "/100"),
    formatMetric(
      "Forecast-adjusted shortfall-risk estimate",
      evidence.forecastRisk?.projectedRiskPercent,
      "%",
    ),
    formatMetric("Forecast alert threshold", evidence.forecastRisk?.thresholdPercent, "%"),
    evidence.forecastRisk?.horizonHours !== undefined
      ? `Forecast horizon: ${evidence.forecastRisk.horizonHours} hours`
      : undefined,
    formatMetric(
      "Forecast baseline seeded Monte Carlo estimate",
      evidence.forecastRisk?.baselineMonteCarloPercent,
      "%",
    ),
    formatMetric("Forecast hazard score", evidence.forecastRisk?.hazardScore, "/100"),
    formatMetric(
      "Seeded loss-of-load scenario frequency",
      evidence.monteCarlo?.blackoutEstimatePercent,
      "% of seeded cases",
    ),
    formatMetric(
      "Mean simulated reserve margin",
      evidence.monteCarlo?.meanReserveMarginPercent,
      "%",
    ),
    formatMetric(
      "Expected unserved energy estimate",
      evidence.monteCarlo?.expectedUnservedEnergyMwh,
      " MWh",
    ),
    formatMetric(
      "Interactive scenario stress index",
      evidence.simulationScenario?.stressIndex,
      "/100",
    ),
    formatMetric(
      "Interactive scenario reserve margin",
      evidence.simulationScenario?.reserveMarginPercent,
      "%",
    ),
    formatMetric(
      "Interactive scenario estimated deficit",
      evidence.simulationScenario?.estimatedDeficitGw,
      " GW",
    ),
  ].filter((fact): fact is string => Boolean(fact));

  const meanings: string[] = [];
  const actions: string[] = [];
  const conflicts: string[] = [];

  const projectedRisk = evidence.forecastRisk?.projectedRiskPercent;
  const riskThreshold = evidence.forecastRisk?.thresholdPercent;
  const reserveMargin =
    evidence.grid?.reserveMarginPercent ?? evidence.monteCarlo?.meanReserveMarginPercent;
  const stressIndex = evidence.grid?.stressIndex ?? evidence.simulationScenario?.stressIndex;

  if (finite(projectedRisk) && finite(riskThreshold)) {
    meanings.push(
      projectedRisk >= riskThreshold
        ? `The heuristic shortfall-risk estimate is at or above the configured ${riskThreshold}% threshold. This is a review trigger, not a calibrated probability.`
        : `The heuristic shortfall-risk estimate is below the configured ${riskThreshold}% threshold; this does not establish that the grid is safe.`,
    );
    if (projectedRisk >= riskThreshold) {
      actions.push(
        "Review the underlying forecast and independently verify operating reserve and grid telemetry before deciding on action.",
      );
    }
  }

  if (finite(stressIndex)) {
    meanings.push(
      stressIndex >= 70
        ? "The modelled stress index is high (70/100 or above)."
        : stressIndex < 50
          ? "The modelled stress index is below 50/100."
          : "The modelled stress index is in the intermediate 50–69/100 band.",
    );
    if (stressIndex >= 70) {
      actions.push(
        "Prioritize operator review of the modelled high-stress areas and check whether the inputs match current system conditions.",
      );
    }
  }

  if (finite(reserveMargin)) {
    meanings.push(
      reserveMargin <= 5
        ? "The supplied reserve-margin estimate is at or below 5%, indicating little modelled headroom."
        : reserveMargin >= 15
          ? "The supplied reserve-margin estimate is at least 15% in this model."
          : "The supplied reserve-margin estimate is between 5% and 15%.",
    );
    if (reserveMargin <= 5) {
      actions.push(
        "Verify available reserves and contingencies using authoritative operator systems.",
      );
    }
  }

  const monteCarloRisk = evidence.monteCarlo?.blackoutEstimatePercent;
  if (
    finite(monteCarloRisk) &&
    monteCarloRisk >= 20 &&
    finite(reserveMargin) &&
    reserveMargin >= 15
  ) {
    conflicts.push(
      "At least 20% of seeded model cases cross the code's loss-of-load rule while supplied reserve margin is at least 15%; these model signals disagree and should not be collapsed into one conclusion. This frequency is not a calibrated real-world probability.",
    );
  } else if (
    finite(monteCarloRisk) &&
    monteCarloRisk < 5 &&
    finite(reserveMargin) &&
    reserveMargin <= 5
  ) {
    conflicts.push(
      "Fewer than 5% of seeded model cases cross the code's loss-of-load rule while supplied reserve margin is at or below 5%; the indicators disagree. This frequency is not a calibrated real-world probability.",
    );
  }

  if ((evidence.staleWeatherLocationCount ?? 0) > 0) {
    actions.push(
      "Refresh the weather inputs before relying on a new forecast interpretation; some locations are using stale cached data.",
    );
  }
  if (evidence.optimizer?.recommendedActions?.length) {
    const recommendations = evidence.optimizer.recommendedActions
      .slice(0, 3)
      .map(
        (item) =>
          `${item.state}: ${describeAction(item.action)} (${item.targetMw} MW) — ${item.reason}`,
      );
    actions.push(
      `The deterministic optimizer suggests: ${recommendations.join("; ")}. These are model recommendations, not dispatch instructions.`,
    );
  }
  if (!actions.length) {
    actions.push(
      "Continue normal monitoring and verify conditions through authoritative operator telemetry; no dispatch action is inferred from missing or low-risk model values.",
    );
  }

  const happened = facts.length
    ? facts.join("; ")
    : "No numeric forecast, grid-engine, or simulation metrics were supplied; no result can be interpreted.";
  const why = [
    evidence.forecastRisk?.highestRiskState
      ? `The forecast hazard summary identifies ${evidence.forecastRisk.highestRiskState} as the highest-risk state.`
      : undefined,
    evidence.monteCarlo?.simulations
      ? `The Monte Carlo result uses ${evidence.monteCarlo.simulations.toLocaleString()} seeded runs.`
      : undefined,
    evidence.simulationScenario?.conditions?.length
      ? `Scenario inputs: ${evidence.simulationScenario.conditions.join(", ")}.`
      : undefined,
    ...(evidence.unavailableEvidence ?? []).map((item) => `Evidence not supplied: ${item}.`),
  ].filter((item): item is string => Boolean(item));

  const uncertainty = [
    "Grid-engine values are model estimates; Monte Carlo and interactive scenario outputs are simulations, not observed grid events.",
    "No verified live SCADA/PMU or transmission telemetry is supplied to this interpretation.",
    `National snapshot generated at ${evidence.generatedAt ?? "unknown time"}; weather inputs fetched at ${evidence.weatherFetchedAt ?? "unknown time"}.`,
    (evidence.staleWeatherLocationCount ?? 0) > 0
      ? `${evidence.staleWeatherLocationCount} weather location(s) are stale; the timestamp shown is ${evidence.weatherFetchedAt ?? "not recorded"}.`
      : undefined,
    evidence.staleWeatherLocationCount === 0
      ? "No stale weather locations were reported in the supplied snapshot; this does not imply live grid telemetry."
      : undefined,
    ...(evidence.unavailableEvidence ?? []).map((item) => `${item} was not supplied.`),
    ...conflicts,
  ].filter((item): item is string => Boolean(item));

  return {
    mode: "deterministic",
    sources: [...evidence.provenance, "Deterministic evidence fallback"],
    content: [
      `What happened: ${happened}`,
      `What it means: ${meanings.length ? meanings.join(" ") : "The available evidence is insufficient to assess operating significance."}`,
      `Why: ${why.length ? why.join(" ") : "No supporting inputs were supplied."}`,
      `Recommended action: ${actions.join(" ")}`,
      `Uncertainty: ${uncertainty.join(" ")}`,
      `Data provenance: ${evidence.provenance.length ? evidence.provenance.join("; ") : "Unspecified; treat all values as unverified estimates."}`,
    ].join("\n\n"),
  };
}

function describeAction(action: string): string {
  const labels: Record<string, string> = {
    dispatch_battery: "dispatch battery",
    activate_demand_response: "activate demand response",
    procure_reserve: "procure reserve",
    curtail_renewables: "curtail renewable generation",
    monitor: "monitor conditions",
  };
  return labels[action] ?? action;
}

export type ControlRoomIntent =
  "greeting" | "weather" | "grid_status" | "optimizer" | "historical" | "clarification";

export function classifyControlRoomIntent(question: string): ControlRoomIntent {
  const normalized = question
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, " ")
    .trim();
  if (
    /\b(texas|ercot|replay|historical|history|simulate|simulation|scenario|storm)\b/.test(
      normalized,
    ) ||
    /\bwhat if\b/.test(normalized)
  ) {
    return "historical";
  }
  const hasGridContext =
    /\b(grid|reserve|stress|stability|blackout|shortfall|risk|outage|vulnerab|load|demand)\b/.test(
      normalized,
    );
  if (/^(hi+|hello+|hey+|good morning|good afternoon|good evening)( there)?$/.test(normalized)) {
    return "greeting";
  }
  if (hasGridContext) return "grid_status";
  if (/\b(weather|temperature|rain|precipitation|wind|forecast|cloud)\b/.test(normalized)) {
    return "weather";
  }
  if (/\b(optimi[sz]|recommend|recommendation|dispatch|action|bess|battery)\b/.test(normalized)) {
    return "optimizer";
  }
  return "clarification";
}

export function buildImmediateIntentResponse(question: string): GridInterpretation | undefined {
  const intent = classifyControlRoomIntent(question);
  if (intent === "greeting") {
    return {
      mode: "deterministic",
      sources: ["Control Room greeting"],
      content:
        "Hello. I can help with weather, grid status, optimizer recommendations, or historical simulations. What would you like to know?",
    };
  }
  if (intent === "clarification") {
    return {
      mode: "deterministic",
      sources: ["Control Room intent routing"],
      content:
        "I can help with grid status and risk, weather, optimizer recommendations, or historical and simulation questions. Which would you like to explore?",
    };
  }
  return undefined;
}

export function buildIntentSpecificInterpretation(
  intent: ControlRoomIntent,
  question: string,
  evidence: GridInterpretationEvidence,
): GridInterpretation {
  if (intent === "greeting" || intent === "clarification") {
    return (
      buildImmediateIntentResponse(question) ?? {
        mode: "deterministic",
        sources: ["Control Room intent routing"],
        content:
          "Please clarify what grid, weather, optimizer, or historical information you need.",
      }
    );
  }

  if (intent === "weather") return buildWeatherInterpretation(question, evidence);
  if (intent === "optimizer") return buildOptimizerInterpretation(evidence);
  if (intent === "historical") return buildHistoricalInterpretation(evidence);
  return buildDeterministicGridInterpretation(evidence);
}

export async function interpretControlRoomQuestion(
  question: string,
  evidence: GridInterpretationEvidence,
  requestAi: () => Promise<string>,
): Promise<GridInterpretation> {
  const intent = classifyControlRoomIntent(question);
  if (
    intent === "greeting" ||
    intent === "weather" ||
    intent === "optimizer" ||
    intent === "clarification" ||
    (intent === "historical" && !evidence.historicalReplay?.dataAvailable)
  ) {
    return buildIntentSpecificInterpretation(intent, question, evidence);
  }

  const result = await interpretWithAiFallback(evidence, requestAi);
  if (result.mode === "deterministic" && intent === "historical") {
    const historicalFallback = buildHistoricalInterpretation(evidence);
    return {
      ...historicalFallback,
      sources: [...historicalFallback.sources, "Deterministic evidence fallback"],
      fallbackReason: result.fallbackReason,
      fallbackDiagnostic: result.fallbackDiagnostic,
    };
  }
  return result;
}

function buildWeatherInterpretation(
  question: string,
  evidence: GridInterpretationEvidence,
): GridInterpretation {
  const locations = evidence.weatherLocations ?? [];
  const requestedLocation = findRequestedWeatherLocation(question, locations);
  const requestedLocationName = findRequestedWeatherLocationName(question);
  const selectedLocations = requestedLocation
    ? [requestedLocation]
    : requestedLocationName
      ? []
      : locations;

  if (!selectedLocations.length) {
    return {
      mode: "deterministic",
      sources: ["Open-Meteo weather data not loaded"],
      content: requestedLocationName
        ? `No weather observation for ${requestedLocationName} is present in the supplied snapshot. Please specify one of the covered state capitals, or retry after weather data loads.`
        : "No suitable weather observations are present in the supplied snapshot. Please specify a state capital or retry after weather data loads.",
    };
  }

  const temperatures = selectedLocations.map((location) => location.temperatureCelsius);
  const precipitation = selectedLocations.map((location) => location.precipitationMm);
  const winds = selectedLocations.map((location) => location.windSpeedKmh);
  const cloudCover = selectedLocations.map((location) => location.cloudCoverPercent);
  const minimum = (values: readonly number[]) => Math.min(...values);
  const maximum = (values: readonly number[]) => Math.max(...values);
  const locationCoverage = requestedLocation
    ? `${requestedLocation.capital}, ${requestedLocation.state}`
    : `the Indian state-capital locations in the supplied snapshot (${selectedLocations.length} locations), not one uniform national condition`;
  const readings = requestedLocation
    ? `${requestedLocation.capital}, ${requestedLocation.state}: ${requestedLocation.temperatureCelsius}°C, ${requestedLocation.precipitationMm} mm current precipitation, ${requestedLocation.windSpeedKmh} km/h wind, and ${requestedLocation.cloudCoverPercent}% cloud cover.`
    : `Across those locations, current observed temperature ranges from ${minimum(temperatures)}°C to ${maximum(temperatures)}°C, precipitation from ${minimum(precipitation)} to ${maximum(precipitation)} mm, wind from ${minimum(winds)} to ${maximum(winds)} km/h, and cloud cover from ${minimum(cloudCover)} to ${maximum(cloudCover)}%.`;

  const locationTime = requestedLocation?.observedAt ?? evidence.weatherFetchedAt;
  return {
    mode: "deterministic",
    sources: ["Open-Meteo current weather observations"],
    content: [
      `Current weather observations cover ${locationCoverage}.`,
      readings,
      `These are observations, not a forecast${locationTime ? `; the reading/fetch time is ${locationTime}` : ""}. The supplied snapshot does not include hourly forecast periods or precipitation-probability values.`,
      (evidence.staleWeatherLocationCount ?? 0) > 0
        ? `${evidence.staleWeatherLocationCount} location(s) in the national snapshot use stale cached weather.`
        : undefined,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

function findRequestedWeatherLocation(
  question: string,
  locations: NonNullable<GridInterpretationEvidence["weatherLocations"]>,
) {
  const normalized = question.toLowerCase();
  return locations.find(
    (location) =>
      normalized.includes(location.capital.toLowerCase()) ||
      normalized.includes(location.state.toLowerCase()),
  );
}

function findRequestedWeatherLocationName(question: string): string | undefined {
  const match = question.match(
    /\b(?:in|for|at)\s+([a-z][a-z .'-]*?)(?:\s+(?:today|tomorrow|now|currently|please)|[?.!,]|$)/i,
  );
  return match?.[1]?.trim();
}

function buildOptimizerInterpretation(evidence: GridInterpretationEvidence): GridInterpretation {
  const actions = evidence.optimizer?.recommendedActions ?? [];
  return {
    mode: "deterministic",
    sources: ["Deterministic grid optimizer output"],
    content: actions.length
      ? `Model recommendations (not dispatch instructions): ${actions
          .map(
            (action) =>
              `${action.state}: ${describeAction(action.action)} (${action.targetMw} MW) — ${action.reason}`,
          )
          .join("; ")}`
      : "No optimizer recommendations were supplied for this request; no action is inferred.",
  };
}

function buildHistoricalInterpretation(evidence: GridInterpretationEvidence): GridInterpretation {
  const replay = evidence.historicalReplay;
  if (!replay?.dataAvailable) {
    return {
      mode: "deterministic",
      sources: ["Historical replay data not loaded"],
      content:
        "The requested historical or simulation data is not available in the supplied context. Please specify a supported replay or scenario.",
    };
  }

  const details = [
    replay.replayStart && replay.replayEnd
      ? `Replay period: ${replay.replayStart} to ${replay.replayEnd}.`
      : undefined,
    replay.peakDemandMw !== undefined ? `Peak demand: ${replay.peakDemandMw} MW.` : undefined,
    replay.peakRenewableGenerationMw !== undefined
      ? `Peak renewable generation: ${replay.peakRenewableGenerationMw} MW.`
      : undefined,
    replay.minimumReserveMarginPercent !== undefined
      ? `Minimum reserve margin: ${replay.minimumReserveMarginPercent}%.`
      : undefined,
    replay.maximumBlackoutProbability !== undefined
      ? `Maximum simulated blackout estimate: ${replay.maximumBlackoutProbability}%.`
      : undefined,
  ].filter(Boolean);

  return {
    mode: "deterministic",
    sources: ["Supplied historical replay data"],
    content: details.length
      ? `Available historical replay details: ${details.join(" ")} Values are limited to the supplied replay data; simulated estimates are not observations.`
      : "Historical replay data is available, but it does not contain the requested summary fields.",
  };
}

export async function interpretWithAiFallback(
  evidence: GridInterpretationEvidence,
  requestAi: () => Promise<string>,
): Promise<GridInterpretation> {
  const fallback = buildDeterministicGridInterpretation(evidence);
  try {
    const content = await requestAi();
    if (!content.trim()) {
      return { ...fallback, fallbackReason: "empty_response" };
    }
    return { content, sources: evidence.provenance, mode: "ai" };
  } catch (error) {
    const isClassifiedError = error instanceof GridInterpretationFallbackError;
    const reason = isClassifiedError ? error.reason : "provider_error";
    const fallbackDiagnostic = isClassifiedError
      ? error.diagnostic
      : { category: "unknown_failure" as const };
    return { ...fallback, fallbackReason: reason, fallbackDiagnostic };
  }
}
