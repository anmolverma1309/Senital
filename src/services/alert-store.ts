export interface PreCrisisAlertRecord {
  readonly id?: string;
  readonly event_key: string;
  readonly created_at?: string;
  readonly generated_at: string;
  readonly projected_probability_percent: number;
  readonly threshold_percent: number;
  readonly horizon_hours: number;
  readonly highest_risk_state: string;
  readonly forecast_hazard_score: number;
  readonly model_notice: string;
  readonly notification_status: "not_sent" | "pending" | "sent" | "accepted" | "failed" | "unknown";
  readonly provider_message_id?: string | null;
  readonly notification_updated_at?: string | null;
  readonly notification_error?: string | null;
  readonly pre_crisis_email_outbox?: {
    readonly status: string;
    readonly attempts: number;
    readonly updated_at: string;
    readonly provider_name?: string | null;
    readonly provider_message_id?: string | null;
    readonly last_error?: string | null;
  } | null;
  readonly email_status_unavailable?: boolean;
}

export class AlertStoreError extends Error {
  constructor(
    message: string,
    readonly code: "configuration" | "auth" | "schema" | "timeout" | "network" | "response",
    options: { readonly cause?: unknown } = {},
  ) {
    super(message, options);
    this.name = "AlertStoreError";
  }
}

interface SupabaseConfig {
  readonly url: string;
  readonly key: string;
}

const REQUEST_TIMEOUT_MS = 8_000;

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function getSupabaseConfig(): SupabaseConfig {
  const rawUrl = process.env.SUPABASE_URL?.trim() ?? "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  const missing = [!rawUrl && "SUPABASE_URL", !key && "SUPABASE_SERVICE_ROLE_KEY"].filter(
    (value): value is string => Boolean(value),
  );
  if (missing.length > 0) {
    throw new AlertStoreError(
      `Alert history could not be loaded: missing server environment variable${missing.length > 1 ? "s" : ""} ${missing.join(", ")}. Configure them on the server and restart the app.`,
      "configuration",
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new AlertStoreError(
      "Alert history could not be loaded: SUPABASE_URL must be an absolute Supabase project URL.",
      "configuration",
    );
  }
  if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new AlertStoreError(
      "Alert history could not be loaded: SUPABASE_URL must be an http(s) project URL without credentials, query parameters, or a fragment.",
      "configuration",
    );
  }
  if (
    parsedUrl.protocol !== "https:" &&
    !(parsedUrl.protocol === "http:" && isLoopbackHostname(parsedUrl.hostname))
  ) {
    throw new AlertStoreError(
      "Alert history could not be loaded: SUPABASE_URL must use HTTPS, except for HTTP on localhost, 127.0.0.1, or [::1] during local development.",
      "configuration",
    );
  }
  return { url: parsedUrl.toString().replace(/\/$/, ""), key };
}

async function requestSupabase(
  path: string,
  action: string,
  init: RequestInit = {},
): Promise<unknown> {
  const { url, key } = getSupabaseConfig();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${url}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        ...init.headers,
      },
    });
    if (!response.ok) {
      throw responseError(response.status, action);
    }
    try {
      return await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw new AlertStoreError(
        `Supabase ${action} returned invalid JSON; verify the project REST endpoint.`,
        "response",
        { cause: error },
      );
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new AlertStoreError(
        `Supabase did not respond within ${REQUEST_TIMEOUT_MS / 1000} seconds. Check server network access and retry.`,
        "timeout",
        { cause: error },
      );
    }
    if (error instanceof AlertStoreError) throw error;
    throw new AlertStoreError(
      "Unable to reach Supabase. Check SUPABASE_URL, server network access, and retry.",
      "network",
      { cause: error },
    );
  } finally {
    clearTimeout(timeout);
  }
}

function responseError(status: number, action: string): AlertStoreError {
  if (status === 401 || status === 403) {
    return new AlertStoreError(
      `Supabase rejected the server key (HTTP ${status}). Verify SUPABASE_SERVICE_ROLE_KEY and the project URL; the key was not logged.`,
      "auth",
    );
  }
  if (status === 404) {
    if (action === "email status history read") {
      return new AlertStoreError(
        "Pre-crisis email status history could not be loaded. Verify that the email-monitor migration is applied.",
        "schema",
      );
    }
    return new AlertStoreError(
      "Supabase could not find public.pre_crisis_alerts. Apply supabase/migrations/202610190001_pre_crisis_alerts.sql, then retry the read-only connection check.",
      "schema",
    );
  }
  if (status === 400 || status === 406 || status === 409) {
    return new AlertStoreError(
      `Supabase rejected the alert table request (HTTP ${status}). Check that the migration schema is current and event_key is unique.`,
      "schema",
    );
  }
  return new AlertStoreError(`Supabase alert store request failed (HTTP ${status}).`, "response");
}

function readRows<T>(payload: unknown, action: string): T[] {
  if (!Array.isArray(payload)) {
    throw new AlertStoreError(
      `Supabase ${action} returned an unexpected response; verify the public.pre_crisis_alerts schema.`,
      "schema",
    );
  }
  return payload as T[];
}

export async function verifyPreCrisisAlertStore(): Promise<void> {
  const params = new URLSearchParams({ select: "id", limit: "1" });
  const payload = await requestSupabase(
    `/rest/v1/pre_crisis_alerts?${params.toString()}`,
    "connection check",
  );
  readRows<{ readonly id: string }>(payload, "connection check");
}

export async function verifyPreCrisisSmsStatusSchema(): Promise<void> {
  const params = new URLSearchParams({
    select: "event_key,notification_updated_at,notification_error",
    limit: "0",
  });
  const payload = await requestSupabase(
    `/rest/v1/pre_crisis_alerts?${params.toString()}`,
    "SMS status schema check",
  );
  readRows<{ readonly event_key: string }>(payload, "SMS status schema check");
}

export async function savePreCrisisAlert(
  record: PreCrisisAlertRecord,
): Promise<"inserted" | "already-existed"> {
  const params = new URLSearchParams({ on_conflict: "event_key" });
  const payload = await requestSupabase(
    `/rest/v1/pre_crisis_alerts?${params.toString()}`,
    "alert save",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Prefer: "resolution=ignore-duplicates,return=representation",
      },
      body: JSON.stringify(record),
    },
  );
  const rows = readRows<PreCrisisAlertRecord>(payload, "alert save");
  if (rows.length > 0) return "inserted";

  const existingParams = new URLSearchParams({
    select: "event_key",
    event_key: `eq.${record.event_key}`,
    limit: "1",
  });
  const existingPayload = await requestSupabase(
    `/rest/v1/pre_crisis_alerts?${existingParams.toString()}`,
    "duplicate verification",
  );
  const existingRows = readRows<{ readonly event_key: string }>(
    existingPayload,
    "duplicate verification",
  );
  if (existingRows.some((row) => row.event_key === record.event_key)) {
    return "already-existed";
  }
  throw new AlertStoreError(
    "Supabase accepted the alert request but did not return or confirm the saved record. Refresh alert history before retrying.",
    "response",
  );
}

export async function updatePreCrisisSmsStatus(
  eventKey: string,
  update: {
    readonly status: "accepted" | "failed" | "unknown";
    readonly providerMessageId?: string | null;
    readonly error?: string | null;
    readonly updatedAt: string;
  },
): Promise<void> {
  const params = new URLSearchParams({
    event_key: `eq.${eventKey}`,
    select: "event_key",
  });
  const payload = await requestSupabase(
    `/rest/v1/pre_crisis_alerts?${params.toString()}`,
    "SMS status update",
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        notification_status: update.status,
        provider_message_id: update.providerMessageId ?? null,
        notification_error: update.error ?? null,
        notification_updated_at: update.updatedAt,
      }),
    },
  );
  const rows = readRows<{ readonly event_key: string }>(payload, "SMS status update");
  if (!rows.some((row) => row.event_key === eventKey)) {
    throw new AlertStoreError(
      "Supabase did not confirm the SMS status update; do not retry the provider request.",
      "response",
    );
  }
}

export async function listPreCrisisAlerts(limit = 20): Promise<PreCrisisAlertRecord[]> {
  const boundedLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const params = new URLSearchParams({
    select: "*",
    order: "created_at.desc",
    limit: String(boundedLimit),
  });
  const payload = await requestSupabase(
    `/rest/v1/pre_crisis_alerts?${params.toString()}`,
    "alert history read",
  );
  const alerts = readRows<PreCrisisAlertRecord>(payload, "alert history read");
  if (alerts.length === 0) return alerts;
  try {
    const emailStatuses = await requestSupabase(
      "/rest/v1/rpc/list_pre_crisis_email_statuses",
      "email status history read",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ p_event_keys: alerts.map((alert) => alert.event_key) }),
      },
    );
    const statusRows = readRows<NonNullable<PreCrisisAlertRecord["pre_crisis_email_outbox"]> & { readonly event_key: string }>(
      emailStatuses,
      "email status history read",
    );
    const statusByEventKey = new Map(statusRows.map(({ event_key, ...status }) => [event_key, status]));
    return alerts.map((alert) => ({
      ...alert,
      pre_crisis_email_outbox: statusByEventKey.get(alert.event_key) ?? null,
    }));
  } catch {
    // Keep the existing alert history useful while the additive email migration is absent/unavailable.
    return alerts.map((alert) => ({ ...alert, email_status_unavailable: true }));
  }
}
