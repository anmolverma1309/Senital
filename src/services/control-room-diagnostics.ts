export type ControlRoomDiagnosticEvent =
  | "request_received"
  | "intent_classified"
  | "deterministic_intent_response"
  | "provider_attempt_started"
  | "provider_attempt_completed"
  | "provider_response_accepted"
  | "provider_final_status"
  | "provider_retries_exhausted"
  | "deterministic_fallback"
  | "request_timed_out"
  | "request_failed";

export interface ControlRoomDiagnosticFields {
  readonly intent?: string;
  readonly mode?: "ai" | "deterministic";
  readonly sourceCategory?: string;
  readonly reasonCategory?: string;
  readonly status?: string;
  readonly attempt?: number;
  readonly httpStatus?: number;
  readonly providerCode?: number;
  readonly providerStatus?: string;
  readonly model?: string;
}

const SAFE_PROVIDER_STATUS = /^[A-Z][A-Z0-9_]{0,63}$/;
const SAFE_INTENTS = new Set([
  "greeting",
  "weather",
  "grid_status",
  "optimizer",
  "historical",
  "clarification",
]);
const SAFE_SOURCE_CATEGORIES = new Set([
  "weather",
  "optimizer",
  "historical",
  "evidence_fallback",
  "intent_routed",
]);
const SAFE_REASON_CATEGORIES = new Set([
  "configuration",
  "http_error",
  "network_failure",
  "timeout",
  "invalid_response",
  "empty_response",
  "unknown_failure",
  "model_not_found",
  "endpoint_or_api_version_not_found",
  "resource_not_found",
  "api_access_or_auth",
  "quota_or_rate_limit",
  "invalid_request",
  "request_timeout",
  "transient_server_error",
  "other_http_error",
  "retry_limit",
  "timeout_budget",
  "request_error",
]);
const SAFE_STATUSES = new Set([
  "success",
  "not_configured",
  "provider_error",
  "timeout",
  "network_error",
  "http_success",
  "http_error",
  "request_timeout",
  "invalid_response",
  "empty_response",
]);

export function logControlRoomDiagnostic(
  requestId: string,
  event: ControlRoomDiagnosticEvent,
  fields: ControlRoomDiagnosticFields = {},
): void {
  const safeFields: ControlRoomDiagnosticFields = {
    ...(fields.intent && SAFE_INTENTS.has(fields.intent) ? { intent: fields.intent } : {}),
    ...(fields.mode === "ai" || fields.mode === "deterministic" ? { mode: fields.mode } : {}),
    ...(fields.sourceCategory && SAFE_SOURCE_CATEGORIES.has(fields.sourceCategory)
      ? { sourceCategory: fields.sourceCategory }
      : {}),
    ...(fields.reasonCategory && SAFE_REASON_CATEGORIES.has(fields.reasonCategory)
      ? { reasonCategory: fields.reasonCategory }
      : {}),
    ...(fields.status && SAFE_STATUSES.has(fields.status) ? { status: fields.status } : {}),
    ...(isSafeNumber(fields.attempt) ? { attempt: fields.attempt } : {}),
    ...(isSafeNumber(fields.httpStatus) ? { httpStatus: fields.httpStatus } : {}),
    ...(isSafeNumber(fields.providerCode) ? { providerCode: fields.providerCode } : {}),
    ...(typeof fields.providerStatus === "string" &&
    SAFE_PROVIDER_STATUS.test(fields.providerStatus)
      ? { providerStatus: fields.providerStatus }
      : {}),
    ...(typeof fields.model === "string" && /^gemini-[0-9.]+-[a-z0-9-]+$/.test(fields.model)
      ? { model: fields.model }
      : {}),
  };
  const details = { event, requestId, ...safeFields };

  if (
    event === "deterministic_fallback" ||
    event === "provider_retries_exhausted" ||
    event === "request_timed_out" ||
    event === "request_failed"
  ) {
    console.warn("Control Room request lifecycle", details);
    return;
  }
  console.info("Control Room request lifecycle", details);
}

export function logControlRoomRequestStart(requestId: string, intent: string): void {
  logControlRoomDiagnostic(requestId, "request_received");
  logControlRoomDiagnostic(requestId, "intent_classified", { intent });
}

function isSafeNumber(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}
