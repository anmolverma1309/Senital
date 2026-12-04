import type { getNationalGridSnapshot } from "./grid-snapshot";
import type { optimizeGridDispatch } from "./grid-optimizer";
import type { runMonteCarloSimulation } from "./monte-carlo";
import type { ForecastRiskAssessment } from "./forecast-risk";
import {
  buildDeterministicGridInterpretation,
  addSourceAttribution,
  GridInterpretationFallbackError,
  classifyControlRoomIntent,
  interpretControlRoomQuestion,
  type ControlRoomIntent,
  type GridInterpretationEvidence,
  type GridInterpretation,
  type GridInterpretationFallbackDiagnostic,
  type GridInterpretationFallbackReason,
} from "./grid-interpretation.ts";
import { logControlRoomDiagnostic } from "./control-room-diagnostics.ts";

declare const process: { env: Record<string, string | undefined> };

type NationalGridSnapshot = Awaited<ReturnType<typeof getNationalGridSnapshot>>;
type MonteCarloResult = ReturnType<typeof runMonteCarloSimulation>;
type GridOptimizerResult = ReturnType<typeof optimizeGridDispatch>;

const GEMINI_MODEL = "gemini-3.1-flash-lite";
const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const GEMINI_TIMEOUT_MS = 20_000;
const GEMINI_MAX_RETRIES = 2;
const GEMINI_RETRY_BASE_DELAY_MS = 300;
const GEMINI_RETRY_MAX_DELAY_MS = 2_000;
const GEMINI_MAX_OUTPUT_TOKENS = 900;

const SYSTEM_PROMPT = `
You are Grid Sentinel AI, an expert National Power Grid Operations Engineer.

Rules:
- Never invent numerical values.
- Never fabricate measurements, telemetry, forecasts, probabilities, or recommendations.
- Use only the supplied backend data.
- If a source does not contain information, say it is not present in the available evidence.
- Explain why recommendations are made.
- Be concise but technically accurate.
- Answer only questions related to power grids, renewable energy, weather impact, Monte Carlo simulation, grid optimization, blackout prevention, or electrical infrastructure.
- If asked an unrelated question, politely refuse and explain that you are limited to Grid Sentinel analysis.
- Describe Texas Replay only as a historical replay and the national snapshot as weather-informed model estimates, not verified live grid telemetry.
- When comparing Texas Replay and the national snapshot, explain similarities and differences from the supplied data without claiming either system is safer.
- If a Texas Replay field is not present in the loaded dataset, say that explicitly.
`.trim();

interface GeminiGridAssistantInput {
  readonly question: string;
  readonly snapshot: NationalGridSnapshot;
  readonly monteCarlo: MonteCarloResult;
  readonly optimizer: GridOptimizerResult;
  readonly forecastRisk?: ForecastRiskAssessment;
  readonly forecastRiskUnavailable?: string;
  readonly texasReplay?: TexasReplayPromptContext;
}

export interface GeminiGridAssistantResponse {
  readonly content: string;
  readonly sources: readonly string[];
  readonly mode: "deterministic" | "ai";
  readonly requestId: string;
}

export interface TexasReplayPromptContext {
  readonly requested: boolean;
  readonly dataAvailable: boolean;
  readonly status: string;
  readonly unavailableFields: readonly string[];
  readonly replayStart?: string;
  readonly replayEnd?: string;
  readonly peakDemandMw?: number | string;
  readonly peakRenewableGenerationMw?: number | string;
  readonly minimumReserveMarginPercent?: number | string;
  readonly maximumBlackoutProbability?: number | string;
  readonly maximumBlackoutProbabilityHour?: unknown;
  readonly majorTimelineEvents?: readonly unknown[];
  readonly summaryStatistics?: unknown;
}

interface GeminiResponse {
  readonly candidates?: readonly {
    readonly content?: {
      readonly parts?: readonly {
        readonly text?: string;
      }[];
    };
  }[];
  readonly error?: {
    readonly message?: string;
  };
}

type GeminiProviderErrorClassification =
  | "model_not_found"
  | "endpoint_or_api_version_not_found"
  | "resource_not_found"
  | "api_access_or_auth"
  | "quota_or_rate_limit"
  | "invalid_request"
  | "request_timeout"
  | "transient_server_error"
  | "other_http_error";

interface GeminiProviderHttpDiagnostic {
  readonly httpStatus: number;
  readonly providerCode?: number;
  readonly providerStatus?: string;
  readonly classification: GeminiProviderErrorClassification;
}

export class GeminiServiceError extends GridInterpretationFallbackError {}

export function addGeminiSourceAttribution(
  result: GridInterpretation,
): Omit<GeminiGridAssistantResponse, "requestId"> {
  return addSourceAttribution(result, "Gemini 3.1 Flash-Lite");
}

export async function askGeminiGridAssistant(
  input: GeminiGridAssistantInput & { readonly requestId: string },
): Promise<GeminiGridAssistantResponse> {
  const evidence = buildInterpretationEvidence(input);
  const intent = classifyControlRoomIntent(input.question);
  const result = await interpretControlRoomQuestion(input.question, evidence, async () => {
    return requestGeminiText(
      buildRequestBody(input, evidence, buildDeterministicContext(evidence), intent),
      GEMINI_TIMEOUT_MS,
      input.requestId,
    );
  });
  if (result.mode === "deterministic") {
    if (result.fallbackReason) {
      logGeminiFallback(
        result.fallbackReason,
        result.fallbackDiagnostic ?? { category: "unknown_failure" },
        input.requestId,
      );
    } else {
      logControlRoomDiagnostic(input.requestId, "deterministic_intent_response", {
        intent,
        mode: result.mode,
        sourceCategory: getSourceCategory(result.sources),
      });
    }
  }
  return { ...addGeminiSourceAttribution(result), requestId: input.requestId };
}

function buildRequestBody(
  input: GeminiGridAssistantInput,
  evidence: GridInterpretationEvidence,
  deterministicContext: string,
  intent: ControlRoomIntent,
) {
  const userPrompt = buildUserPrompt(input, evidence, deterministicContext, intent);
  return {
    systemInstruction: {
      parts: [{ text: SYSTEM_PROMPT }],
    },
    contents: [
      {
        role: "user",
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      topP: 0.9,
      maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
    },
  };
}

function buildUserPrompt(
  input: GeminiGridAssistantInput,
  evidence: GridInterpretationEvidence,
  deterministicContext: string,
  intent: ControlRoomIntent,
): string {
  return [
    `The operator intent is "${intent}". Answer the actual question using only the supplied backend context.`,
    "Do not calculate new grid values. Do not add measurements that are not present.",
    intent === "historical"
      ? "Answer about the supplied historical replay or simulation only; distinguish recorded historical values from simulated estimates."
      : "For grid status questions, structure the answer as: What happened, What it means, Why, Recommended action, Uncertainty, Data provenance.",
    "Do not force unrelated questions into a national grid analysis.",
    "Clearly label model estimates and simulations; never describe a heuristic or simulated risk as validated or calibrated probability.",
    "Treat recommendations as suggestions, not predictions or dispatch instructions.",
    "",
    `Operator question: ${input.question}`,
    "",
    "Deterministic interpretation of the supplied evidence:",
    deterministicContext,
    "",
    "Backend context JSON:",
    JSON.stringify(buildGridContext(input, evidence), null, 2),
  ].join("\n");
}

function buildGridContext(input: GeminiGridAssistantInput, evidence: GridInterpretationEvidence) {
  return {
    dataProvenance: evidence.provenance,
    deterministicInterpretation: buildDeterministicContext(evidence),
    nationalGridSnapshot: buildNationalSummary(input.snapshot),
    stateRiskSummary: input.snapshot.states.map(buildStateSummary),
    monteCarloResult: input.monteCarlo,
    gridOptimizerResult: buildOptimizerSummary(input.optimizer),
    ...(input.forecastRisk ? { forecastRiskAssessment: input.forecastRisk } : {}),
    ...(input.forecastRiskUnavailable
      ? { forecastRiskUnavailable: input.forecastRiskUnavailable }
      : {}),
    ...(input.texasReplay ? { TexasReplaySummary: input.texasReplay } : {}),
  };
}

function buildInterpretationEvidence(input: GeminiGridAssistantInput): GridInterpretationEvidence {
  const { snapshot, monteCarlo, optimizer, texasReplay } = input;
  const provenance = [
    "Open-Meteo weather observations and 24-hour forecast inputs; fetched timestamp and stale-cache count are included",
    "Grid-engine demand, generation, reserve, stress, and health are model estimates, not verified live grid telemetry",
    `Seeded Monte Carlo simulation (${monteCarlo.simulations.toLocaleString()} runs); simulated estimates are not calibrated probabilities`,
    "Deterministic grid optimizer recommendations; not dispatch instructions",
  ];
  if (texasReplay?.dataAvailable) {
    provenance.push("Texas 2021 historical replay dataset");
  }

  return {
    provenance,
    unavailableEvidence: input.forecastRiskUnavailable
      ? [input.forecastRiskUnavailable]
      : undefined,
    generatedAt: snapshot.timestamp,
    weatherFetchedAt: snapshot.weatherFetchedAt,
    staleWeatherLocationCount: snapshot.staleWeatherLocationCount,
    weatherLocations: snapshot.states.map((state) => ({
      state: state.state,
      capital: state.capital,
      observedAt: state.observedAt,
      temperatureCelsius: state.grid.weather.temperatureCelsius,
      precipitationMm: state.grid.weather.precipitationMm,
      windSpeedKmh: state.grid.weather.windSpeedKmh,
      cloudCoverPercent: state.grid.weather.cloudCoverPercent,
    })),
    grid: {
      stressIndex: snapshot.nationalGridStressIndex,
      reserveMarginPercent: snapshot.nationalReserveMarginPercent,
      systemHealthScore: snapshot.systemHealthScore,
      highestRiskState: snapshot.highestRiskState.state,
    },
    forecastRisk: input.forecastRisk
      ? {
          projectedRiskPercent: input.forecastRisk.projectedShortfallProbabilityPercent,
          thresholdPercent: input.forecastRisk.thresholdPercent,
          horizonHours: input.forecastRisk.horizonHours,
          baselineMonteCarloPercent: input.forecastRisk.baselineMonteCarloProbabilityPercent,
          hazardScore: input.forecastRisk.forecastHazardScore,
          highestRiskState: input.forecastRisk.highestRiskState,
        }
      : undefined,
    monteCarlo: {
      simulations: monteCarlo.simulations,
      blackoutEstimatePercent: monteCarlo.blackoutProbability,
      meanReserveMarginPercent: monteCarlo.meanReserveMargin,
      expectedUnservedEnergyMwh: monteCarlo.expectedUnservedEnergyMwh,
    },
    optimizer: {
      systemPriority: optimizer.systemPriority,
      projectedReserveMarginPercent: optimizer.projectedReserveMarginPercent,
      residualRiskScore: optimizer.residualRiskScore,
      recommendedActions: optimizer.recommendedActions.map(
        ({ state, action, targetMw, reason }) => ({
          state,
          action,
          targetMw,
          reason,
        }),
      ),
    },
    historicalReplay: input.texasReplay
      ? {
          dataAvailable: input.texasReplay.dataAvailable,
          replayStart: input.texasReplay.replayStart,
          replayEnd: input.texasReplay.replayEnd,
          peakDemandMw: input.texasReplay.peakDemandMw,
          peakRenewableGenerationMw: input.texasReplay.peakRenewableGenerationMw,
          minimumReserveMarginPercent: input.texasReplay.minimumReserveMarginPercent,
          maximumBlackoutProbability: input.texasReplay.maximumBlackoutProbability,
        }
      : undefined,
  };
}

function buildDeterministicContext(evidence: GridInterpretationEvidence): string {
  return buildDeterministicGridInterpretation(evidence).content;
}

function buildNationalSummary(snapshot: NationalGridSnapshot) {
  return {
    timestamp: snapshot.timestamp,
    nationalDemandMw: snapshot.nationalDemandMw,
    nationalRenewableGenerationMw: snapshot.nationalRenewableGenerationMw,
    nationalReserveMarginPercent: snapshot.nationalReserveMarginPercent,
    nationalRenewablePenetrationPercent: snapshot.nationalRenewablePenetrationPercent,
    nationalGridStressIndex: snapshot.nationalGridStressIndex,
    averageDemandConfidence: snapshot.averageDemandConfidence,
    highestRiskState: snapshot.highestRiskState,
    lowestRiskState: snapshot.lowestRiskState,
    systemHealthScore: snapshot.systemHealthScore,
  };
}

function buildStateSummary(state: NationalGridSnapshot["states"][number]) {
  return {
    state: state.state,
    capital: state.capital,
    observedAt: state.observedAt,
    demandMw: state.demand.estimatedLoadMw,
    peakLoadMw: state.demand.peakLoadMw,
    renewableGenerationMw: state.energy.netRenewableGenerationMw,
    batteryAvailableMwh: state.energy.batteryAvailableMwh,
    supplyDemandGapMw: state.energy.supplyDemandGapMw,
    reserveMarginPercent: state.energy.reserveMarginPercent,
    gridStressIndex: state.energy.gridStressIndex,
    demandConfidenceScore: state.demand.demandConfidenceScore,
  };
}

function buildOptimizerSummary(optimizer: GridOptimizerResult) {
  return {
    generatedAt: optimizer.generatedAt,
    systemPriority: optimizer.systemPriority,
    projectedReserveMarginPercent: optimizer.projectedReserveMarginPercent,
    residualRiskScore: optimizer.residualRiskScore,
    totalBatteryDispatchMw: optimizer.totalBatteryDispatchMw,
    totalDemandResponseMw: optimizer.totalDemandResponseMw,
    totalReserveProcurementMw: optimizer.totalReserveProcurementMw,
    totalRenewableCurtailmentMw: optimizer.totalRenewableCurtailmentMw,
    recommendedActions: optimizer.recommendedActions,
  };
}

export async function requestGeminiText(
  body: unknown,
  timeoutMs = GEMINI_TIMEOUT_MS,
  requestId?: string,
): Promise<string> {
  try {
    const text = extractText(await requestGemini(body, timeoutMs, requestId));
    if (requestId) {
      logControlRoomDiagnostic(requestId, "provider_response_accepted", {
        mode: "ai",
        status: "success",
        model: GEMINI_MODEL,
      });
      logControlRoomDiagnostic(requestId, "provider_final_status", {
        mode: "ai",
        status: "success",
        model: GEMINI_MODEL,
      });
    }
    return text;
  } catch (error) {
    if (requestId) {
      const classified = error instanceof GeminiServiceError ? error : undefined;
      const reasonCategory = classified?.diagnostic.category ?? "unknown_failure";
      if (classified?.reason === "timeout") {
        logControlRoomDiagnostic(requestId, "request_timed_out", {
          reasonCategory,
          model: GEMINI_MODEL,
        });
      }
      logControlRoomDiagnostic(requestId, "provider_final_status", {
        mode: "deterministic",
        status: classified?.reason ?? "provider_error",
        reasonCategory,
        httpStatus:
          classified?.diagnostic.category === "http_error"
            ? classified.diagnostic.httpStatus
            : undefined,
        model: GEMINI_MODEL,
      });
    }
    throw error;
  }
}

async function requestGemini(
  body: unknown,
  timeoutMs: number,
  requestId?: string,
): Promise<GeminiResponse> {
  const apiKey = readApiKey();
  const controller = new AbortController();
  const deadline = Date.now() + timeoutMs;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const requestBody = JSON.stringify(body);

  try {
    for (let attempt = 0; ; attempt += 1) {
      if (requestId) {
        logControlRoomDiagnostic(requestId, "provider_attempt_started", {
          attempt: attempt + 1,
          model: GEMINI_MODEL,
        });
      }
      let response: Response;
      try {
        response = await fetch(buildGeminiUrl(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: requestBody,
          signal: controller.signal,
        });
      } catch (error) {
        if (requestId) {
          logControlRoomDiagnostic(requestId, "provider_attempt_completed", {
            attempt: attempt + 1,
            status: controller.signal.aborted ? "timeout" : "network_error",
            model: GEMINI_MODEL,
          });
        }
        throw error;
      }
      if (controller.signal.aborted) throw createAbortError();

      const responseBody = await response.text();
      if (controller.signal.aborted) throw createAbortError();
      if (response.ok) {
        if (requestId) {
          logControlRoomDiagnostic(requestId, "provider_attempt_completed", {
            attempt: attempt + 1,
            status: "http_success",
            httpStatus: response.status,
            model: GEMINI_MODEL,
          });
        }
        return parseGeminiResponse(responseBody);
      }

      const providerDiagnostic = readGeminiError(responseBody, response.status);
      logGeminiProviderHttpError(providerDiagnostic, requestId, attempt + 1);

      if (attempt >= GEMINI_MAX_RETRIES || !isRetryableStatus(response.status)) {
        if (attempt >= GEMINI_MAX_RETRIES && isRetryableStatus(response.status) && requestId) {
          logControlRoomDiagnostic(requestId, "provider_retries_exhausted", {
            attempt: attempt + 1,
            httpStatus: response.status,
            reasonCategory: "retry_limit",
            model: GEMINI_MODEL,
          });
        }
        throw new GeminiServiceError("provider_error", "Gemini request failed.", {
          category: "http_error",
          httpStatus: response.status,
        });
      }

      const retryDelay = getRetryDelayMs(
        response.headers,
        attempt,
        deadline - Date.now(),
        controller,
      );
      if (retryDelay === undefined) {
        if (requestId) {
          logControlRoomDiagnostic(requestId, "provider_retries_exhausted", {
            attempt: attempt + 1,
            httpStatus: response.status,
            reasonCategory: "timeout_budget",
            model: GEMINI_MODEL,
          });
        }
        throw new GeminiServiceError("provider_error", "Gemini request failed.", {
          category: "http_error",
          httpStatus: response.status,
        });
      }
      await delayWithSignal(retryDelay, controller.signal);
    }
  } catch (error) {
    if (controller.signal.aborted || isAbortError(error)) {
      throw new GeminiServiceError("timeout", "Gemini request timed out. Please retry.", {
        category: "timeout",
      });
    }
    if (error instanceof GeminiServiceError) throw error;
    throw new GeminiServiceError("provider_error", "Gemini could not complete the request. Please retry later.", {
      category: "network_failure",
    });
  } finally {
    clearTimeout(timeout);
  }
}

function isRetryableStatus(status: number): boolean {
  return (
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

function getRetryDelayMs(
  headers: Headers,
  retryIndex: number,
  remainingMs: number,
  controller: AbortController,
): number | undefined {
  const retryAfter = parseRetryAfterMs(headers.get("Retry-After"));
  if (retryAfter !== undefined) {
    return retryAfter < remainingMs ? retryAfter : undefined;
  }

  const exponentialDelay = Math.min(
    GEMINI_RETRY_BASE_DELAY_MS * 2 ** retryIndex,
    GEMINI_RETRY_MAX_DELAY_MS,
  );
  const jitteredDelay = Math.floor(exponentialDelay * (0.5 + Math.random()));
  if (controller.signal.aborted || jitteredDelay >= remainingMs) return undefined;
  return jitteredDelay;
}

function parseRetryAfterMs(value: string | null): number | undefined {
  if (value === null) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return seconds * 1_000;
  }

  const retryAt = Date.parse(value);
  if (!Number.isFinite(retryAt)) return undefined;
  return Math.max(0, retryAt - Date.now());
}

function delayWithSignal(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(createAbortError());

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function createAbortError(): DOMException {
  return new DOMException("Gemini request aborted.", "AbortError");
}

function readApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new GeminiServiceError("not_configured", "Gemini is not configured.", {
      category: "configuration",
    });
  }
  return apiKey;
}

function buildGeminiUrl(): string {
  return `${GEMINI_API_BASE_URL}/${GEMINI_MODEL}:generateContent`;
}

function readGeminiError(responseBody: string, httpStatus: number): GeminiProviderHttpDiagnostic {
  let providerError: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = JSON.parse(responseBody);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const error = (parsed as { error?: unknown }).error;
      if (error && typeof error === "object" && !Array.isArray(error)) {
        providerError = error as Record<string, unknown>;
      }
    }
  } catch {
    providerError = undefined;
  }

  const providerCode =
    typeof providerError?.code === "number" && Number.isSafeInteger(providerError.code)
      ? providerError.code
      : undefined;
  const providerStatus =
    typeof providerError?.status === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(providerError.status)
      ? providerError.status
      : undefined;
  const message =
    typeof providerError?.message === "string" ? providerError.message.toLowerCase() : "";

  return {
    httpStatus,
    ...(providerCode !== undefined ? { providerCode } : {}),
    ...(providerStatus ? { providerStatus } : {}),
    classification: classifyGeminiProviderError(httpStatus, providerStatus, message),
  };
}

function classifyGeminiProviderError(
  httpStatus: number,
  providerStatus: string | undefined,
  message: string,
): GeminiProviderErrorClassification {
  if (httpStatus === 404 || providerStatus === "NOT_FOUND") {
    if (/model.{0,50}not found|not found.{0,50}model/.test(message)) return "model_not_found";
    if (/api version|endpoint/.test(message)) return "endpoint_or_api_version_not_found";
    return "resource_not_found";
  }
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    providerStatus === "UNAUTHENTICATED" ||
    providerStatus === "PERMISSION_DENIED"
  ) {
    return "api_access_or_auth";
  }
  if (httpStatus === 429 || providerStatus === "RESOURCE_EXHAUSTED") {
    return "quota_or_rate_limit";
  }
  if (httpStatus === 408) return "request_timeout";
  if (httpStatus === 500 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return "transient_server_error";
  }
  if (httpStatus === 400 || providerStatus === "INVALID_ARGUMENT") {
    return "invalid_request";
  }
  return "other_http_error";
}

function logGeminiProviderHttpError(
  diagnostic: GeminiProviderHttpDiagnostic,
  requestId?: string,
  attempt?: number,
): void {
  if (!requestId) return;
  logControlRoomDiagnostic(requestId, "provider_attempt_completed", {
    attempt,
    status: "http_error",
    httpStatus: diagnostic.httpStatus,
    providerCode: diagnostic.providerCode,
    providerStatus: diagnostic.providerStatus,
    reasonCategory: diagnostic.classification,
    model: GEMINI_MODEL,
  });
}

function parseGeminiResponse(responseBody: string): GeminiResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseBody);
  } catch {
    throw new GeminiServiceError("invalid_response", "Gemini returned an unreadable response.", {
      category: "invalid_response",
    });
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GeminiServiceError("invalid_response", "Gemini returned an invalid response.", {
      category: "invalid_response",
    });
  }
  const candidates = (parsed as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) {
    throw new GeminiServiceError("invalid_response", "Gemini returned an invalid response.", {
      category: "invalid_response",
    });
  }
  if (candidates.some((candidate) => !isValidCandidate(candidate))) {
    throw new GeminiServiceError("invalid_response", "Gemini returned an invalid response.", {
      category: "invalid_response",
    });
  }
  return parsed as GeminiResponse;
}

function isValidCandidate(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
  const content = (candidate as { content?: unknown }).content;
  if (content === undefined) return true;
  if (!content || typeof content !== "object" || Array.isArray(content)) return false;

  const parts = (content as { parts?: unknown }).parts;
  return (
    parts === undefined ||
    (Array.isArray(parts) &&
      parts.every(
        (part) =>
          !!part &&
          typeof part === "object" &&
          !Array.isArray(part) &&
          ((part as { text?: unknown }).text === undefined ||
            typeof (part as { text?: unknown }).text === "string"),
      ))
  );
}

function extractText(response: GeminiResponse): string {
  const text = response.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? "")
    .join("")
    .trim();

  if (!text) {
    throw new GeminiServiceError("empty_response", "Gemini returned no response text.", {
      category: "empty_response",
    });
  }
  return text;
}

export function logGeminiFallback(
  reason: GridInterpretationFallbackReason,
  diagnostic: GridInterpretationFallbackDiagnostic,
  requestId?: string,
): void {
  if (!requestId) return;
  logControlRoomDiagnostic(requestId, "deterministic_fallback", {
    mode: "deterministic",
    reasonCategory: diagnostic.category,
    status: reason,
    ...(diagnostic.category === "http_error" ? { httpStatus: diagnostic.httpStatus } : {}),
    model: GEMINI_MODEL,
  });
}

function getSourceCategory(sources: readonly string[]): string {
  if (sources.some((source) => source.toLowerCase().includes("weather"))) return "weather";
  if (sources.some((source) => source.toLowerCase().includes("optimizer"))) return "optimizer";
  if (sources.some((source) => source.toLowerCase().includes("historical"))) return "historical";
  if (sources.some((source) => source.toLowerCase().includes("fallback"))) {
    return "evidence_fallback";
  }
  return "intent_routed";
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
