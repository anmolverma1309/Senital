import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequestIP } from "@tanstack/start-server-core";
import type { Session } from "@supabase/supabase-js";
import type { PreCrisisEmailFlowResult } from "@/services/email-alert-flow";
import type { ManualEmailTestFailureCategory, ManualEmailTestResult } from "@/services/email-test";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  BellRing,
  CheckCircle2,
  Clock3,
  Database,
  RefreshCw,
  ShieldAlert,
  Smartphone,
} from "lucide-react";
import { canUseSupabaseAuthHere, getSupabaseBrowserClient } from "@/services/supabase-browser";
import { formatTimestampIST } from "@/lib/time-format";
import { ResponseActionLog } from "@/components/grid/response-action-log";
import type {
  PreCrisisResponseAction,
  ResponseAgency,
  ResponseAgencyMembership,
  ResponseActionStatus,
} from "@/services/response-action-store";

const ALERT_RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_ALERT_RATE_LIMIT_BUCKETS = 10_000;
const ALERT_RATE_LIMITS = {
  riskCheck: { maxRequests: 3, message: "Too many forecast checks. Please wait before retrying." },
  smsDemo: { maxRequests: 10, message: "Too many SMS demo requests. Please wait before retrying." },
  emailTest: {
    maxRequests: 3,
    message: "Too many email test requests. Please wait before retrying.",
  },
  emailDemo: {
    maxRequests: 2,
    message: "Too many email demo requests. Please wait before retrying.",
  },
  history: {
    maxRequests: 30,
    message: "Too many alert-history requests. Please wait before retrying.",
  },
  responseRead: {
    maxRequests: 40,
    message: "Too many shared-action refreshes. Please wait before retrying.",
  },
  responseWrite: {
    maxRequests: 20,
    message: "Too many response-action changes. Please wait before retrying.",
  },
  verify: { maxRequests: 10, message: "Too many schema checks. Please wait before retrying." },
  access: {
    maxRequests: 30,
    message: "Too many operator-session checks. Please wait before retrying.",
  },
} as const;
type AlertOperation = keyof typeof ALERT_RATE_LIMITS;

const alertRateLimitBuckets = new Map<string, { count: number; resetAt: number }>();
type OperatorRequest = { readonly accessToken: string };

async function readSmsReadiness() {
  const { getSmsConfigurationStatus } = await import("@/services/sms-provider");
  const configuration = getSmsConfigurationStatus();
  if (configuration.status !== "configured") return configuration;

  try {
    const { verifyPreCrisisSmsStatusSchema } = await import("@/services/alert-store");
    await verifyPreCrisisSmsStatusSchema();
    return configuration;
  } catch (error) {
    return {
      status: "schema_unavailable" as const,
      missing: [
        error instanceof Error
          ? error.message
          : "Verify Supabase connectivity and apply supabase/migrations/202610200001_pre_crisis_sms_status.sql",
      ],
    };
  }
}

function validateOperatorRequest(input: unknown): OperatorRequest {
  const accessToken =
    input && typeof input === "object"
      ? (input as { readonly accessToken?: unknown }).accessToken
      : undefined;
  if (typeof accessToken !== "string" || accessToken.length === 0 || accessToken.length > 8192) {
    throw new Error("Sign in with an authorized operator account to access pre-crisis alerts.");
  }
  return { accessToken };
}

function validateResponseActionRequest(input: unknown) {
  const data = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  if (typeof data.accessToken !== "string" || !data.accessToken || data.accessToken.length > 8192) {
    throw new Error("Sign in with an authorized operator account to access response actions.");
  }
  return data;
}

async function withResponseActionFlow(accessToken: string) {
  const { authorizePreCrisisOperator } = await import("@/services/pre-crisis-auth");
  await authorizePreCrisisOperator(accessToken);
  const { createResponseActionStoreFromEnvironment } = await import("@/services/response-action-store");
  const { createResponseActionFlow } = await import("@/services/response-action-flow");
  return createResponseActionFlow({
    authorize: async (candidate) => {
      if (candidate !== accessToken) throw new Error("The verified operator session changed.");
    },
    store: createResponseActionStoreFromEnvironment(),
  });
}

function enforceAlertRateLimit(operation: AlertOperation): void {
  const now = Date.now();
  let clientKey: string;
  try {
    clientKey = getRequestIP() ?? "unknown-client";
  } catch {
    clientKey = "unknown-client";
  }

  for (const [key, bucket] of alertRateLimitBuckets) {
    if (bucket.resetAt <= now) alertRateLimitBuckets.delete(key);
  }

  const key = `${operation}:${clientKey}`;
  const bucket = alertRateLimitBuckets.get(key);
  const limit = ALERT_RATE_LIMITS[operation];
  if (bucket && bucket.resetAt > now) {
    if (bucket.count >= limit.maxRequests) throw new Error(limit.message);
    bucket.count += 1;
    return;
  }

  if (alertRateLimitBuckets.size >= MAX_ALERT_RATE_LIMIT_BUCKETS) {
    throw new Error("Alert service is temporarily busy. Please retry shortly.");
  }
  alertRateLimitBuckets.set(key, { count: 1, resetAt: now + ALERT_RATE_LIMIT_WINDOW_MS });
}

const getOperatorAccess = createServerFn({ method: "POST" })
  .validator(validateOperatorRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("access");
    const { authorizePreCrisisOperator } = await import("@/services/pre-crisis-auth");
    await authorizePreCrisisOperator(data.accessToken);
    const { getPreCrisisEmailConfigurationStatus, isPreCrisisEmailSimulationEnabled } = await import("@/services/email-provider");
    const { isManualEmailTestEnabled } = await import("@/services/email-test");
    return {
      authorized: true,
      sms: await readSmsReadiness(),
      email: getPreCrisisEmailConfigurationStatus(),
      emailSimulationEnabled: isPreCrisisEmailSimulationEnabled(),
      emailTestEnabled: isManualEmailTestEnabled(),
    };
  });

const runPreCrisisEmailDemoAction = createServerFn({ method: "POST" })
  .validator(validateOperatorRequest)
  .handler(async ({ data }) => {
    if (!import.meta.env.DEV) {
      throw new Error("The pre-crisis email demo is enabled only in development.");
    }
    enforceAlertRateLimit("emailDemo");
    const { authorizePreCrisisOperator } = await import("@/services/pre-crisis-auth");
    const { runPreCrisisEmailDemo } = await import("@/services/pre-crisis-email-demo");
    const { savePreCrisisAlert } = await import("@/services/alert-store");
    const { sendPreCrisisDemoEmail } = await import("@/services/email-provider");
    return runPreCrisisEmailDemo(
      { isDevelopment: import.meta.env.DEV, accessToken: data.accessToken },
      {
        authorize: authorizePreCrisisOperator,
        persistAlert: (record) => savePreCrisisAlert(record),
        sendDemoEmail: sendPreCrisisDemoEmail,
        now: () => new Date(),
      },
    );
  });

const runEarlyWarningCheck = createServerFn({ method: "POST" })
  .validator(validateOperatorRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("riskCheck");
    const { authorizePreCrisisOperator } = await import("@/services/pre-crisis-auth");
    const { evaluateForecastRisk } = await import("@/services/forecast-risk");
    const { createPreCrisisEmailStore } = await import("@/services/pre-crisis-email-store");
    const { runPreCrisisEmailMonitor } = await import("@/services/pre-crisis-email-monitor");
    const { notifyNewPreCrisisAlert } = await import("@/services/sms-alert-flow");
    const { getPreCrisisEmailDeliveryMode, resendEmailProvider } =
      await import("@/services/email-provider");
    const { emailSimulator } = await import("@/services/email-simulator");
    const monitor = await runPreCrisisEmailMonitor(data.accessToken, {
      authorize: authorizePreCrisisOperator,
      evaluate: evaluateForecastRisk,
      getDeliveryMode: getPreCrisisEmailDeliveryMode,
      store: createPreCrisisEmailStore(),
      realProvider: resendEmailProvider,
      simulator: emailSimulator,
    });
    const emailDeliveryMode = monitor.deliveryMode;
    const risk = monitor.risk;
    const persistenceStatus: "not-needed" | "inserted" | "already-existed" | "unavailable" =
      monitor.persistenceStatus === "below-threshold" ? "not-needed" : monitor.persistenceStatus;
    const persistenceNotice = monitor.persistenceNotice;
    let smsNotification: {
      status: "not_triggered" | "not_sent" | "simulated" | "accepted" | "failed" | "unknown";
      notice: string;
      requestId?: string;
    } = {
      status: "not_triggered",
      notice: "No SMS alert was triggered.",
    };
    const emailNotification: PreCrisisEmailFlowResult = monitor.emailNotification;
    if (persistenceStatus === "inserted" && emailDeliveryMode === "simulated") {
      smsNotification = {
        status: "not_sent",
        notice: "SMS was not submitted during email simulation mode.",
      };
    } else if (persistenceStatus === "inserted") {
      if (!monitor.eventKey) {
        smsNotification = {
          status: "not_sent",
          notice: "SMS was not submitted because no persisted alert reference was returned.",
        };
      } else {
        const smsConfiguration = await readSmsReadiness();
        smsNotification = await notifyNewPreCrisisAlert(
          {
            event_key: monitor.eventKey,
            highest_risk_state: risk.highestRiskState,
            projected_probability_percent: risk.projectedShortfallProbabilityPercent,
            horizon_hours: risk.horizonHours,
          },
          "inserted",
          smsConfiguration,
        );
      }
    }
    if (persistenceStatus === "unavailable") {
      smsNotification = {
        status: "not_sent",
        notice: "SMS was not submitted because alert and threshold persistence could not be confirmed.",
      };
    }
    return { risk, persistenceStatus, persistenceNotice, smsNotification, emailNotification };
  });

const runDemoSmsAction = createServerFn({ method: "POST" })
  .validator(validateOperatorRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("smsDemo");
    const { authorizePreCrisisOperator } = await import("@/services/pre-crisis-auth");
    const { runDemoSimulatedSms } = await import("@/services/sms-demo");
    return runDemoSimulatedSms(
      {
        isDevelopment: import.meta.env.DEV,
        smsMode: process.env.PRECRISIS_SMS_MODE,
        accessToken: data.accessToken,
      },
      { authorize: authorizePreCrisisOperator },
    );
  });

const runManualEmailTestAction = createServerFn({ method: "POST" })
  .validator(validateOperatorRequest)
  .handler(async ({ data }) => {
    const { isManualEmailTestEnabled, runManualEmailTest } = await import("@/services/email-test");
    const enabled = isManualEmailTestEnabled();
    enforceAlertRateLimit("emailTest");
    const { authorizePreCrisisOperator } = await import("@/services/pre-crisis-auth");
    const { sendConfiguredEmailTest } = await import("@/services/email-provider");
    return runManualEmailTest(
      { isEnabled: enabled, accessToken: data.accessToken },
      { authorize: authorizePreCrisisOperator, sendTestEmail: sendConfiguredEmailTest },
    );
  });

const loadAlertHistory = createServerFn({ method: "POST" })
  .validator(validateOperatorRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("history");
    const { authorizePreCrisisOperator } = await import("@/services/pre-crisis-auth");
    await authorizePreCrisisOperator(data.accessToken);
    const { listPreCrisisAlerts } = await import("@/services/alert-store");
    return listPreCrisisAlerts(20);
  });

const loadResponseActions = createServerFn({ method: "POST" })
  .validator(validateResponseActionRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("responseRead");
    return (await withResponseActionFlow(data.accessToken as string)).list(data);
  });

const createResponseAction = createServerFn({ method: "POST" })
  .validator(validateResponseActionRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("responseWrite");
    return (await withResponseActionFlow(data.accessToken as string)).create(data);
  });

const updateResponseAction = createServerFn({ method: "POST" })
  .validator(validateResponseActionRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("responseWrite");
    return (await withResponseActionFlow(data.accessToken as string)).update(data);
  });

const acknowledgeResponseAction = createServerFn({ method: "POST" })
  .validator(validateResponseActionRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("responseWrite");
    return (await withResponseActionFlow(data.accessToken as string)).acknowledge(data);
  });

const verifyAlertStore = createServerFn({ method: "POST" })
  .validator(validateOperatorRequest)
  .handler(async ({ data }) => {
    enforceAlertRateLimit("verify");
    const { authorizePreCrisisOperator } = await import("@/services/pre-crisis-auth");
    await authorizePreCrisisOperator(data.accessToken);
    const { verifyPreCrisisAlertStore } = await import("@/services/alert-store");
    await verifyPreCrisisAlertStore();
    return { verified: true };
  });

type Alert = {
  id?: string;
  event_key: string;
  created_at?: string;
  generated_at: string;
  projected_probability_percent: number;
  threshold_percent: number;
  horizon_hours: number;
  highest_risk_state: string;
  notification_status: string;
  provider_message_id?: string | null;
  notification_updated_at?: string | null;
  notification_error?: string | null;
  pre_crisis_email_outbox?: {
    status: string;
    attempts: number;
    updated_at: string;
    provider_name?: string | null;
    provider_message_id?: string | null;
    last_error?: string | null;
  } | null;
  email_status_unavailable?: boolean;
};

const EMAIL_TEST_FAILURE_LABELS: Record<ManualEmailTestFailureCategory, string> = {
  configuration_missing: "Configuration missing",
  configuration_invalid: "Configuration invalid",
  provider_mismatch: "Gmail is not the selected provider",
  authentication_rejected: "SMTP authentication rejected",
  smtp_rejected: "SMTP rejected the request",
  transport_unconfirmed: "Transport outcome unconfirmed",
  acceptance_unconfirmed: "SMTP acceptance unconfirmed",
  unknown: "Cause not classified",
};

type SmsReadiness = {
  readonly status: "disabled" | "simulated" | "unconfigured" | "configured" | "schema_unavailable";
  readonly missing: readonly string[];
};

export const Route = createFileRoute("/pre-crisis-alerts")({
  head: () => ({
    meta: [
      { title: "Pre-crisis Alerts · Grid Sentinel AI" },
      {
        name: "description",
        content:
          "Manually evaluate forecast-adjusted grid risk and review persistent early-warning alerts.",
      },
    ],
  }),
  component: PreCrisisAlertsPage,
});

function PreCrisisAlertsPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [accessCheckAttempt, setAccessCheckAttempt] = useState(0);
  const [authStatus, setAuthStatus] = useState<
    "loading" | "signed-out" | "checking" | "authorized" | "denied" | "error" | "insecure"
  >("loading");
  const [authMessage, setAuthMessage] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [signInLoading, setSignInLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [storeCheckLoading, setStoreCheckLoading] = useState(false);
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [storeCheckMessage, setStoreCheckMessage] = useState("");
  const [storeCheckFailed, setStoreCheckFailed] = useState(false);
  const [smsReadiness, setSmsReadiness] = useState<SmsReadiness | null>(null);
  const [emailReadiness, setEmailReadiness] = useState<{
    readonly status: "disabled" | "unconfigured" | "configured";
    readonly missing: readonly string[];
  } | null>(null);
  const [emailSimulationEnabled, setEmailSimulationEnabled] = useState(false);
  const [emailTestEnabled, setEmailTestEnabled] = useState(false);
  const [emailDemoLoading, setEmailDemoLoading] = useState(false);
  const [emailDemoResult, setEmailDemoResult] = useState<Awaited<
    ReturnType<typeof runPreCrisisEmailDemoAction>
  > | null>(null);
  const [emailDemoError, setEmailDemoError] = useState("");
  const [demoSmsResult, setDemoSmsResult] = useState<Awaited<
    ReturnType<typeof runDemoSmsAction>
  > | null>(null);
  const [demoSmsLoading, setDemoSmsLoading] = useState(false);
  const [demoSmsError, setDemoSmsError] = useState("");
  const [emailTestLoading, setEmailTestLoading] = useState(false);
  const [emailTestError, setEmailTestError] = useState("");
  const [emailTestResult, setEmailTestResult] = useState<ManualEmailTestResult | null>(null);
  const [assessment, setAssessment] = useState<Awaited<
    ReturnType<typeof runEarlyWarningCheck>
  > | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [responseAgencies, setResponseAgencies] = useState<ResponseAgency[]>([]);
  const [responseMemberships, setResponseMemberships] = useState<ResponseAgencyMembership[]>([]);
  const [responseActions, setResponseActions] = useState<PreCrisisResponseAction[]>([]);
  const [responseLoading, setResponseLoading] = useState(false);
  const [responseServiceStatus, setResponseServiceStatus] = useState<"checking" | "available" | "unavailable">("checking");
  const [responseBusy, setResponseBusy] = useState(false);
  const [responseError, setResponseError] = useState("");
  const [responseMessage, setResponseMessage] = useState("");
  const automaticCheckInFlight = useRef(false);

  useEffect(() => {
    if (!canUseSupabaseAuthHere()) {
      setAuthStatus("insecure");
      setAuthMessage("Sign-in requires HTTPS, except on localhost or a loopback address.");
      return;
    }

    let active = true;
    let client: ReturnType<typeof getSupabaseBrowserClient>;
    try {
      client = getSupabaseBrowserClient();
    } catch (err) {
      setAuthStatus("error");
      setAuthMessage(err instanceof Error ? err.message : "Supabase sign-in is not configured.");
      return;
    }

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      setAuthMessage("");
      setAuthStatus(nextSession ? "checking" : "signed-out");
      setResponseAgencies([]);
      setResponseMemberships([]);
      setResponseActions([]);
      setResponseError("");
      setResponseMessage("");
      if (!nextSession) {
        setAlerts([]);
        setAssessment(null);
        setSmsReadiness(null);
        setEmailReadiness(null);
        setEmailSimulationEnabled(false);
        setEmailTestEnabled(false);
        setResponseAgencies([]);
        setResponseMemberships([]);
        setResponseActions([]);
        setResponseError("");
        setResponseMessage("");
        setDemoSmsResult(null);
        setEmailDemoResult(null);
        setEmailTestResult(null);
        setEmailTestError("");
      }
    });

    void client.auth
      .getSession()
      .then(({ data, error: sessionError }) => {
        if (!active) return;
        if (sessionError) {
          setAuthStatus("error");
          setAuthMessage("Could not restore the Supabase session. Try signing in again.");
          return;
        }
        setSession(data.session);
        setAuthStatus(data.session ? "checking" : "signed-out");
      })
      .catch(() => {
        if (!active) return;
        setAuthStatus("error");
        setAuthMessage("Could not restore the Supabase session. Try signing in again.");
      });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const refreshHistory = useCallback(async (accessToken: string) => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      setAlerts((await loadAlertHistory({ data: { accessToken } })) as Alert[]);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Unable to load alert history.");
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const refreshResponseActions = useCallback(async (accessToken: string, alertIds: string[]) => {
    setResponseLoading(true);
    setResponseServiceStatus("checking");
    setResponseError("");
    try {
      const result = await loadResponseActions({ data: { accessToken, alertIds } });
      setResponseServiceStatus("available");
      setResponseAgencies(result.agencies as ResponseAgency[]);
      setResponseMemberships(result.memberships as ResponseAgencyMembership[]);
      setResponseActions(result.actions as PreCrisisResponseAction[]);
    } catch (cause) {
      setResponseServiceStatus("unavailable");
      setResponseError(
        cause instanceof Error ? cause.message : "Unable to load shared response actions.",
      );
    } finally {
      setResponseLoading(false);
    }
  }, []);

  useEffect(() => {
    const accessToken = session?.access_token;
    if (!accessToken) {
      setHistoryLoading(false);
      return;
    }
    let active = true;
    setAuthStatus("checking");
    setAuthMessage("");
    void getOperatorAccess({ data: { accessToken } })
      .then(async (access) => {
        if (!active) return;
        setSmsReadiness(access.sms);
        setEmailReadiness(access.email);
        setEmailSimulationEnabled(access.emailSimulationEnabled);
        setEmailTestEnabled(access.emailTestEnabled);
        setAuthStatus("authorized");
        await refreshHistory(accessToken);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const message = err instanceof Error ? err.message : "Unable to verify operator access.";
        setAuthMessage(message);
        if (/not authorized/i.test(message)) {
          setAuthStatus("denied");
        } else if (/invalid or expired|sign in with/i.test(message)) {
          setAuthStatus("signed-out");
          setSession(null);
        } else {
          setAuthStatus("error");
        }
      });
    return () => {
      active = false;
    };
  }, [accessCheckAttempt, refreshHistory, session?.access_token]);

  const persistedAlertIds = alerts.flatMap((alert) => (alert.id ? [alert.id] : []));
  const persistedAlertIdsKey = persistedAlertIds.join(",");
  useEffect(() => {
    const accessToken = session?.access_token;
    if (!accessToken || authStatus !== "authorized") return;
    let active = true;
    const ids = persistedAlertIdsKey ? persistedAlertIdsKey.split(",") : [];
    const refresh = async () => {
      if (!active) return;
      await refreshResponseActions(accessToken, ids);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 12_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [authStatus, persistedAlertIdsKey, refreshResponseActions, session?.access_token]);

  async function createAction(input: {
    alertId: string;
    title: string;
    description: string;
    assignedAgencyId: string;
    ownerUserId: string;
  }) {
    const accessToken = session?.access_token;
    if (!accessToken || responseBusy) return;
    setResponseBusy(true);
    setResponseMessage("");
    try {
      await createResponseAction({ data: { ...input, accessToken } });
      await refreshResponseActions(accessToken, persistedAlertIds);
      setResponseMessage("Response action created and shared with pilot agencies.");
    } finally {
      setResponseBusy(false);
    }
  }

  async function updateAction(input: {
    actionId: string;
    title: string;
    description: string;
    ownerUserId: string;
    status: ResponseActionStatus;
  }) {
    const accessToken = session?.access_token;
    if (!accessToken || responseBusy) return;
    setResponseBusy(true);
    setResponseMessage("");
    try {
      await updateResponseAction({ data: { ...input, accessToken } });
      await refreshResponseActions(accessToken, persistedAlertIds);
      setResponseMessage("Response action updated for all pilot agencies.");
    } finally {
      setResponseBusy(false);
    }
  }

  async function acknowledgeAction(actionId: string) {
    const accessToken = session?.access_token;
    if (!accessToken || responseBusy) return;
    setResponseBusy(true);
    setResponseMessage("");
    try {
      await acknowledgeResponseAction({ data: { actionId, accessToken } });
      await refreshResponseActions(accessToken, persistedAlertIds);
      setResponseMessage("Acknowledgement recorded with the authenticated account and server time.");
    } finally {
      setResponseBusy(false);
    }
  }

  useEffect(() => {
    const accessToken = session?.access_token;
    if (
      !accessToken ||
      authStatus !== "authorized" ||
      (emailReadiness?.status !== "configured" && !emailSimulationEnabled)
    ) {
      return;
    }
    let active = true;
    const check = async () => {
      if (automaticCheckInFlight.current) return;
      automaticCheckInFlight.current = true;
      try {
        const result = await runEarlyWarningCheck({ data: { accessToken } });
        if (!active) return;
        setAssessment(result);
        if (result.persistenceStatus !== "not-needed") await refreshHistory(accessToken);
      } catch {
        if (active)
          setError("Automatic forecast check failed. Review configuration and retry manually.");
      } finally {
        automaticCheckInFlight.current = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 15 * 60 * 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [authStatus, emailReadiness?.status, emailSimulationEnabled, refreshHistory, session?.access_token]);

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSignInLoading(true);
    setAuthMessage("");
    try {
      const client = getSupabaseBrowserClient();
      const { error: signInError } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        setAuthMessage("Sign-in failed. Check your credentials and that this account was invited.");
        setAuthStatus("signed-out");
      }
    } catch (err) {
      setAuthMessage(err instanceof Error ? err.message : "Unable to sign in.");
      setAuthStatus("error");
    } finally {
      setPassword("");
      setSignInLoading(false);
    }
  }

  async function signOut() {
    try {
      await getSupabaseBrowserClient().auth.signOut();
      setSession(null);
      setAuthStatus("signed-out");
      setAuthMessage("");
      setAssessment(null);
      setAlerts([]);
      setSmsReadiness(null);
      setDemoSmsResult(null);
    } catch {
      setAuthMessage("Unable to sign out cleanly. Close this browser session and try again.");
      setAuthStatus("error");
    }
  }

  async function checkAlertStore() {
    const accessToken = session?.access_token;
    if (!accessToken) {
      setAuthStatus("signed-out");
      return;
    }
    setStoreCheckLoading(true);
    setStoreCheckMessage("");
    setStoreCheckFailed(false);
    try {
      await verifyAlertStore({ data: { accessToken } });
      setStoreCheckMessage(
        "Read-only check passed: public.pre_crisis_alerts is accessible. No record was created.",
      );
    } catch (err) {
      setStoreCheckFailed(true);
      setStoreCheckMessage(
        err instanceof Error ? err.message : "Unable to verify the Supabase alert table.",
      );
    } finally {
      setStoreCheckLoading(false);
    }
  }

  useEffect(() => {
    if (authStatus === "signed-out") {
      setHistoryLoading(false);
      setHistoryError("");
      setAlerts([]);
    }
  }, [authStatus]);

  async function runCheck() {
    const accessToken = session?.access_token;
    if (!accessToken) {
      setAuthStatus("signed-out");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await runEarlyWarningCheck({ data: { accessToken } });
      setAssessment(result);
      await refreshHistory(accessToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Risk check failed.");
    } finally {
      setLoading(false);
    }
  }

  async function runDemoSms() {
    const accessToken = session?.access_token;
    if (!accessToken) {
      setAuthStatus("signed-out");
      return;
    }
    setDemoSmsLoading(true);
    setDemoSmsError("");
    try {
      setDemoSmsResult(await runDemoSmsAction({ data: { accessToken } }));
    } catch (err) {
      setDemoSmsError(err instanceof Error ? err.message : "Unable to run the simulated SMS demo.");
    } finally {
      setDemoSmsLoading(false);
    }
  }

  async function runManualEmailTest() {
    const accessToken = session?.access_token;
    if (!accessToken) {
      setAuthStatus("signed-out");
      return;
    }
    setEmailTestLoading(true);
    setEmailTestError("");
    setEmailTestResult(null);
    try {
      setEmailTestResult(await runManualEmailTestAction({ data: { accessToken } }));
    } catch {
      setEmailTestError("The manual email test could not be completed. No email status was returned.");
    } finally {
      setEmailTestLoading(false);
    }
  }

  async function runEmailDemo() {
    const accessToken = session?.access_token;
    if (!accessToken || emailDemoLoading) {
      if (!accessToken) setAuthStatus("signed-out");
      return;
    }
    setEmailDemoLoading(true);
    setEmailDemoError("");
    setEmailDemoResult(null);
    try {
      const result = await runPreCrisisEmailDemoAction({ data: { accessToken } });
      setEmailDemoResult(result);
      if (result.status !== "failed" || !result.notice.includes("not saved")) {
        await refreshHistory(accessToken);
      }
    } catch {
      setEmailDemoError("The pre-crisis email demo could not be completed. Details are withheld.");
    } finally {
      setEmailDemoLoading(false);
    }
  }

  const risk = assessment?.risk;
  return (
    <div className="mx-auto max-w-[1500px] space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <div className="relative overflow-hidden rounded-3xl border border-cyan-300/20 bg-[radial-gradient(ellipse_at_80%_0%,rgba(8,145,178,.18),transparent_45%),linear-gradient(135deg,#071426,#050a15_72%)] p-6 sm:p-8">
        <div className="absolute -right-10 -top-20 h-64 w-64 rounded-full bg-cyan-400/[0.06] blur-3xl" />
        <div className="relative flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
          <div className="max-w-3xl">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-cyan-300">
              <BellRing size={15} /> Risk intelligence <span className="text-slate-600">/</span>{" "}
              manual mode
            </div>
            <h1 className="mt-4 text-3xl font-semibold tracking-[-0.04em] text-white sm:text-5xl">
              Pre-crisis{" "}
              <span className="bg-gradient-to-r from-cyan-300 to-violet-300 bg-clip-text text-transparent">
                Early Warning
              </span>
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-300 sm:text-base">
              Run an on-demand forecast check, flag elevated shortfall risk and preserve a traceable
              alert history. No background monitoring is configured. SMS submits only for a newly
              persisted qualifying alert when explicitly enabled and configured on the server.
            </p>
          </div>
          <div className="flex items-center gap-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] px-4 py-3">
            <Clock3 size={18} className="text-amber-200" />
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-amber-200">
                Monitoring
              </div>
              <div className="mt-0.5 text-sm font-medium text-slate-100">Manual only</div>
            </div>
          </div>
        </div>
      </div>
      {authStatus !== "authorized" ? (
        <section
          aria-live="polite"
          className="rounded-2xl border border-cyan-300/15 bg-[linear-gradient(145deg,rgba(10,25,46,.94),rgba(4,10,23,.96))] p-5"
        >
          <div className="flex items-start gap-3">
            <ShieldAlert size={20} className="mt-0.5 shrink-0 text-cyan-200" />
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold text-slate-100">
                {authStatus === "denied"
                  ? "Operator access denied"
                  : authStatus === "checking" || authStatus === "loading"
                    ? "Verifying operator access"
                    : authStatus === "insecure"
                      ? "Secure connection required"
                      : "Operator sign-in required"}
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-400">
                {authStatus === "checking" || authStatus === "loading"
                  ? "Checking your Supabase session with the server. Alert data and forecast operations remain paused until verification completes."
                  : authStatus === "denied"
                    ? "This account is authenticated but is not on the server-configured operator allowlist. Ask the project administrator to authorize the account."
                    : authStatus === "insecure"
                      ? "Sign-in is disabled on this non-secure origin. Open the site over HTTPS or use localhost for local development."
                      : "Sign in with an invited Supabase operator account to view alert history, verify storage, or run a forecast check."}
              </p>
              {authMessage && (
                <p
                  role="alert"
                  className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/[0.05] p-3 text-sm text-amber-100"
                >
                  {authMessage}
                </p>
              )}
              {authStatus === "signed-out" || authStatus === "error" ? (
                <form onSubmit={signIn} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
                  <label className="text-xs text-slate-300">
                    Operator email
                    <input
                      autoComplete="username"
                      type="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      className="mt-1 block min-h-11 w-full rounded-lg border border-white/10 bg-slate-950 px-3 text-sm text-white outline-none focus:border-cyan-200/50"
                    />
                  </label>
                  <label className="text-xs text-slate-300">
                    Password
                    <input
                      autoComplete="current-password"
                      type="password"
                      required
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      className="mt-1 block min-h-11 w-full rounded-lg border border-white/10 bg-slate-950 px-3 text-sm text-white outline-none focus:border-cyan-200/50"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={
                      signInLoading || (authStatus === "error" && !canUseSupabaseAuthHere())
                    }
                    className="mt-auto inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-cyan-300 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-60"
                  >
                    {signInLoading && <RefreshCw size={15} className="animate-spin" />}
                    {signInLoading ? "Signing in…" : "Sign in"}
                  </button>
                </form>
              ) : null}
              {authStatus === "denied" && (
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="mt-4 rounded-lg border border-white/10 px-4 py-2 text-sm font-semibold text-slate-200 hover:border-cyan-200/30"
                >
                  Sign out / switch account
                </button>
              )}
              {authStatus === "error" && session && (
                <button
                  type="button"
                  onClick={() => setAccessCheckAttempt((attempt) => attempt + 1)}
                  className="mt-4 rounded-lg border border-white/10 px-4 py-2 text-sm font-semibold text-slate-200 hover:border-cyan-200/30"
                >
                  Retry access verification
                </button>
              )}
            </div>
          </div>
        </section>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300/15 bg-emerald-300/[0.035] px-4 py-3 text-xs text-slate-300">
            <span>Operator access verified for your Supabase account.</span>
            <button
              type="button"
              onClick={() => void signOut()}
              className="rounded-lg border border-white/10 px-3 py-2 font-semibold hover:border-cyan-200/30"
            >
              Sign out
            </button>
          </div>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(340px,.85fr)]">
            <section className="rounded-2xl border border-cyan-300/15 bg-[linear-gradient(145deg,rgba(10,25,46,.94),rgba(4,10,23,.96))] shadow-[0_18px_70px_-35px_rgba(34,211,238,.3)]">
              <div className="border-b border-white/[0.06] px-5 py-4">
                <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300/75">
                  01 · On-demand evaluation
                </div>
                <h2 className="mt-1 text-xl font-semibold text-slate-100">
                  Forecast-adjusted grid risk
                </h2>
              </div>
              <div className="p-5">
                <div className="grid gap-3 sm:grid-cols-3">
                  <Metric label="Alert threshold" value="20%" icon={<ShieldAlert size={17} />} />
                  <Metric label="Forecast horizon" value="24 hours" icon={<Activity size={17} />} />
                  <Metric
                    label="Data inputs"
                    value="Open-Meteo + seeded Monte Carlo"
                    icon={<Database size={17} />}
                  />
                </div>
                <p className="mt-4 text-sm leading-6 text-slate-400">
                  Combines Open-Meteo hourly forecast hazards over the next 24 hours with the
                  existing seeded Monte Carlo baseline. The alert threshold is 20%. This is a
                  heuristic estimate, not a calibrated operational probability.
                </p>
                <button
                  type="button"
                  onClick={() => void runCheck()}
                  disabled={loading}
                  className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-300 px-5 py-3 text-sm font-bold text-slate-950 shadow-[0_8px_30px_-12px_rgba(34,211,238,.8)] transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
                >
                  {loading ? (
                    <RefreshCw size={17} className="animate-spin" />
                  ) : (
                    <Activity size={17} />
                  )}{" "}
                  {loading ? "Evaluating forecast…" : "Run early-warning check"}
                </button>
                {error && (
                  <div
                    role="alert"
                    className="mt-4 rounded-xl border border-rose-300/20 bg-rose-300/[0.05] p-3 text-sm text-rose-200"
                  >
                    {error}
                  </div>
                )}
                {risk && (
                  <div className="mt-5 rounded-2xl border border-cyan-200/15 bg-slate-950/55 p-4 animate-fade-up">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-[0.17em] text-slate-500">
                          Projected shortfall risk
                        </div>
                        <div className="mt-2 text-4xl font-semibold tracking-tight text-white">
                          {risk.projectedShortfallProbabilityPercent.toFixed(1)}
                          <span className="text-xl text-slate-400">%</span>
                        </div>
                      </div>
                      <span
                        className={
                          "rounded-full border px-3 py-1.5 text-xs font-semibold " +
                          (risk.trigger
                            ? "border-rose-300/30 bg-rose-300/[0.08] text-rose-200"
                            : "border-emerald-300/25 bg-emerald-300/[0.06] text-emerald-200")
                        }
                      >
                        {risk.trigger ? "Threshold crossed" : "Below threshold"}
                      </span>
                    </div>
                    <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={
                          "h-full rounded-full transition-all duration-700 " +
                          (risk.trigger
                            ? "bg-rose-300"
                            : "bg-gradient-to-r from-cyan-400 to-emerald-300")
                        }
                        style={{
                          width: Math.min(100, risk.projectedShortfallProbabilityPercent) + "%",
                        }}
                      />
                    </div>
                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      <Mini label="Highest forecast hazard" value={risk.highestRiskState} />
                      <Mini
                        label="Forecast hazard score"
                        value={String(risk.forecastHazardScore) + " / 100"}
                      />
                      <Mini
                        label="Monte Carlo baseline"
                        value={risk.baselineMonteCarloProbabilityPercent.toFixed(1) + "%"}
                      />
                      <Mini
                        label="Evaluation horizon"
                        value={String(risk.horizonHours) + " hours"}
                      />
                      <Mini
                        label="Weather data fetched"
                        value={formatWeatherTimestamp(risk.weatherFetchedAt)}
                      />
                      <Mini
                        label="Weather freshness"
                        value={
                          risk.staleWeatherLocationCount > 0
                            ? `STALE CACHE · ${risk.staleWeatherLocationCount} of ${risk.weatherLocationCount} capitals`
                            : "Current · live response or 15-minute cache"
                        }
                      />
                    </div>
                    <div
                      role={assessment.persistenceStatus === "unavailable" ? "alert" : "status"}
                      className="mt-4 flex items-start gap-2 rounded-xl border border-white/[0.06] bg-white/[0.025] p-3 text-xs leading-5 text-slate-400"
                    >
                      {assessment.persistenceStatus === "unavailable" ? (
                        <ShieldAlert size={16} className="mt-0.5 shrink-0 text-amber-300" />
                      ) : (
                        <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-cyan-300" />
                      )}
                      <span>
                        {assessment.persistenceNotice} {risk.modelNotice}
                      </span>
                    </div>
                    <div
                      role={
                        assessment.smsNotification.status === "failed" ||
                        assessment.smsNotification.status === "unknown"
                          ? "alert"
                          : "status"
                      }
                      className="mt-3 flex items-start gap-2 rounded-xl border border-violet-200/15 bg-violet-200/[0.04] p-3 text-xs leading-5 text-violet-100"
                    >
                      <Smartphone size={16} className="mt-0.5 shrink-0" />
                      <span>
                        SMS status: {notificationStatusLabel(assessment.smsNotification.status)}.{" "}
                        {assessment.smsNotification.notice}
                      </span>
                    </div>
                    <div
                      role={
                        assessment.emailNotification.status === "failed" ||
                        assessment.emailNotification.status === "unknown"
                          ? "alert"
                          : "status"
                      }
                      className="mt-3 flex items-start gap-2 rounded-xl border border-cyan-200/15 bg-cyan-200/[0.04] p-3 text-xs leading-5 text-cyan-100"
                    >
                      <span>
                        Email status: {notificationStatusLabel(assessment.emailNotification.status)}
                        . {assessment.emailNotification.notice}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </section>
            <section className="rounded-2xl border border-violet-300/15 bg-[linear-gradient(145deg,rgba(20,18,48,.72),rgba(4,10,23,.96))]">
              <div className="border-b border-white/[0.06] px-5 py-4">
                <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-violet-200/75">
                  02 · Notification channel
                </div>
                <h2 className="mt-1 text-xl font-semibold text-slate-100">SMS readiness</h2>
              </div>
              <div className="space-y-4 p-5">
                <div className="space-y-3 rounded-xl border border-cyan-200/15 bg-cyan-200/[0.04] p-4">
                  <div className="text-sm font-semibold text-slate-100">Email alerts</div>
                  <p className="text-xs leading-5 text-slate-300">
                    Automatic monitoring:{" "}
                    {emailSimulationEnabled
                      ? "running in server-side simulation mode while this authorized page stays open; no email is sent"
                      : emailReadiness?.status === "configured"
                      ? "enabled by server configuration while this authorized page stays open (checks every 15 minutes)"
                      : emailReadiness?.status === "disabled"
                        ? "disabled by server configuration"
                        : emailReadiness?.status === "unconfigured"
                          ? "enabled but provider configuration is incomplete"
                          : "checking after operator sign-in"}
                    . A real forecast threshold crossing is persisted before notification; repeats
                    are suppressed. The first observed value at or above 20% counts as a crossing;
                    a below-threshold evaluation resets the durable crossing state. This is an
                    operator-page monitor, not an always-on background service.
                  </p>
                  {import.meta.env.DEV && authStatus === "authorized" && (
                    <div className="space-y-3 rounded-lg border border-amber-200/20 bg-amber-200/[0.04] p-3">
                      <button
                        type="button"
                        onClick={() => void runEmailDemo()}
                        disabled={emailDemoLoading}
                        className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-amber-200/30 bg-amber-200/10 px-4 py-2 text-sm font-semibold text-amber-100 transition hover:bg-amber-200/15 disabled:cursor-wait disabled:opacity-60"
                      >
                        {emailDemoLoading ? <RefreshCw size={15} className="animate-spin" /> : null}
                        {emailDemoLoading
                          ? "Running demo…"
                          : emailSimulationEnabled
                            ? "Run Pre-Crisis Email Demo (simulation)"
                            : "Run Pre-Crisis Email Demo"}
                      </button>
                      <p className="text-xs leading-5 text-amber-100">
                        DEMO / SIMULATED SCENARIO. This development-only action persists one clearly
                        marked synthetic event. {emailSimulationEnabled
                          ? "Email simulation mode forces local acceptance only; no provider is contacted and no real email is sent."
                          : "When simulation mode is off, it submits one email through the selected server provider."} It does not create a verified live crisis or enable automatic alerts. One scenario per UTC day; failed or unknown results are not retried.
                      </p>
                      {emailDemoError && (
                        <p role="alert" className="text-xs text-rose-200">
                          {emailDemoError}
                        </p>
                      )}
                      {emailDemoResult && (
                        <div
                          role={
                            emailDemoResult.status === "failed" ||
                            emailDemoResult.status === "unknown"
                              ? "alert"
                              : "status"
                          }
                          className="rounded-lg border border-white/[0.08] p-3 text-xs leading-5 text-slate-200"
                        >
                          <div className="font-semibold">
                            DEMO — simulated scenario; no real grid crisis is implied.
                          </div>
                          <div>
                            Email status: {emailDemoResult.status}. {emailDemoResult.notice}
                          </div>
                          <div>
                            Risk estimate: {emailDemoResult.riskEstimatePercent}% · unchanged
                            threshold: {emailDemoResult.thresholdPercent}% ·{" "}
                            {formatTimestampIST(new Date(emailDemoResult.generatedAt))}
                          </div>
                          <div>
                            Scenario: {emailDemoResult.scenarioId} · {emailDemoResult.eventKey}
                          </div>
                          <ul className="mt-1 list-disc pl-4">
                            {emailDemoResult.indicators.map((indicator) => (
                              <li key={indicator}>{indicator}</li>
                            ))}
                          </ul>
                          <div className="mt-1">
                            Recommended action: {emailDemoResult.recommendedAction}
                          </div>
                          <div className="mt-1 text-amber-100">{emailDemoResult.modelNotice}</div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-start gap-3 rounded-xl border border-cyan-200/15 bg-cyan-200/[0.04] p-4">
                  <Smartphone size={20} className="mt-0.5 shrink-0 text-cyan-200" />
                  <div>
                    <div className="text-sm font-semibold text-slate-100">
                      SMS mode:{" "}
                      {smsReadiness?.status === "configured"
                        ? "Fast2SMS configured"
                        : smsReadiness?.status === "simulated"
                          ? "local simulation"
                          : smsReadiness?.status === "unconfigured"
                            ? "setup incomplete"
                            : smsReadiness?.status === "schema_unavailable"
                              ? "database migration required"
                              : smsReadiness?.status === "disabled"
                                ? "disabled"
                                : "sign in to check"}
                    </div>
                    <p className="mt-1 text-xs leading-5 text-slate-400">
                      Provider credentials and recipients are read only by the server. Simulation
                      mode never contacts a provider or sends a message.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3 rounded-xl border border-amber-200/15 bg-amber-200/[0.04] p-4">
                  <ShieldAlert size={20} className="mt-0.5 shrink-0 text-amber-200" />
                  <div>
                    <div className="text-sm font-semibold text-amber-100">
                      {smsReadiness?.status === "configured"
                        ? "Real sending is enabled on the server"
                        : smsReadiness?.status === "simulated"
                          ? "Real sending remains disabled"
                          : "Sending is disabled or not configured"}
                    </div>
                    <p className="mt-1 text-xs leading-5 text-slate-400">
                      {smsReadiness?.status === "configured"
                        ? "A newly inserted alert at or above threshold may submit one DLT-template request. Duplicate alerts are not retried."
                        : smsReadiness?.status === "simulated"
                          ? "A newly inserted alert may produce a local simulated acceptance only. No message or provider request is made."
                          : "No SMS can be submitted until the server opt-in and all required configuration are present."}
                    </p>
                  </div>
                </div>
                {import.meta.env.DEV &&
                  authStatus === "authorized" &&
                  smsReadiness?.status === "simulated" && (
                    <div className="space-y-3 rounded-xl border border-violet-200/20 bg-violet-200/[0.04] p-4">
                      <button
                        type="button"
                        onClick={() => void runDemoSms()}
                        disabled={demoSmsLoading}
                        className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-violet-200/30 bg-violet-200/10 px-4 py-2 text-sm font-semibold text-violet-100 transition hover:bg-violet-200/15 disabled:cursor-wait disabled:opacity-60"
                      >
                        {demoSmsLoading ? <RefreshCw size={15} className="animate-spin" /> : null}
                        {demoSmsLoading ? "Simulating…" : "Demo simulated SMS"}
                      </button>
                      <p className="text-xs leading-5 text-violet-100">
                        DEMO — simulated only; no real SMS sent. This synthetic alert does not
                        change the forecast threshold or alert history.
                      </p>
                      {demoSmsError && (
                        <p role="alert" className="text-xs leading-5 text-rose-200">
                          {demoSmsError}
                        </p>
                      )}
                      {demoSmsResult && (
                        <div role="status" className="rounded-lg border border-white/[0.08] p-3">
                          <div className="text-xs font-semibold text-violet-100">
                            {demoSmsResult.label}
                          </div>
                          <div className="mt-1 text-xs text-slate-300">
                            Synthetic risk: {demoSmsResult.alert.projected_probability_percent}%
                            over {demoSmsResult.alert.horizon_hours}h. No real grid crisis is
                            implied.
                          </div>
                          <div className="mt-1 break-all font-mono text-[10px] text-slate-400">
                            Local simulation ID: {demoSmsResult.notification.requestId}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                {emailTestEnabled && authStatus === "authorized" && (
                  <div className="space-y-3 rounded-xl border border-cyan-200/20 bg-cyan-200/[0.04] p-4">
                    <button
                      type="button"
                      onClick={() => void runManualEmailTest()}
                      disabled={emailTestLoading}
                      className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-cyan-200/30 bg-cyan-200/10 px-4 py-2 text-sm font-semibold text-cyan-100 transition hover:bg-cyan-200/15 disabled:cursor-wait disabled:opacity-60"
                    >
                      {emailTestLoading ? <RefreshCw size={15} className="animate-spin" /> : null}
                      {emailTestLoading ? "Sending test email…" : "Send manual email test"}
                    </button>
                    <p className="text-xs leading-5 text-cyan-100">
                      {emailSimulationEnabled
                        ? "Returns local simulated acceptance only; no email is sent, even if provider credentials are present."
                        : "Sends one harmless test to the server-configured recipient. This explicit test does not enable automatic alerts. Provider acceptance does not confirm inbox delivery."}
                    </p>
                    {emailTestError && (
                      <p role="alert" className="text-xs leading-5 text-rose-200">
                        {emailTestError}
                      </p>
                    )}
                    {emailTestResult && (
                      <p
                        role={emailTestResult.status === "accepted" || emailTestResult.status === "simulated" ? "status" : "alert"}
                        className="text-xs leading-5 text-cyan-100"
                      >
                        Test email status: {emailTestResult.status}. {emailTestResult.notice}
                        {emailTestResult.failureCategory && (
                          <>
                            {" "}
                            Category: {EMAIL_TEST_FAILURE_LABELS[emailTestResult.failureCategory]}.
                          </>
                        )}
                      </p>
                    )}
                  </div>
                )}
                {(smsReadiness?.status === "unconfigured" ||
                  smsReadiness?.status === "schema_unavailable") && (
                  <div
                    role="status"
                    className="rounded-xl border border-amber-200/15 bg-amber-200/[0.04] p-4 text-xs leading-5 text-amber-100"
                  >
                    Missing or invalid server configuration: {smsReadiness.missing.join(", ")}.
                  </div>
                )}
                <div className="rounded-xl border border-white/[0.06] p-4">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.17em] text-slate-500">
                    Required setup
                  </div>
                  <ul className="mt-3 space-y-2 text-xs text-slate-300">
                    <li>• Supabase server credentials and alert table</li>
                    <li>• Fast2SMS API key and approved DLT sender/template</li>
                    <li>• Server-side allowlisted Indian mobile recipients</li>
                    <li>• Apply the SMS status migration before enabling sending</li>
                  </ul>
                  <p className="mt-3 text-xs leading-5 text-slate-500">
                    See docs/PRE_CRISIS_SMS_SETUP.md. No credentials are required to view this page.
                  </p>
                </div>
              </div>
            </section>
          </div>
          <section className="rounded-2xl border border-cyan-300/15 bg-[linear-gradient(145deg,rgba(10,25,46,.94),rgba(4,10,23,.96))]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300/75">
                  03 · Persistent record
                </div>
                <h2 className="mt-1 text-xl font-semibold text-slate-100">Alert history</h2>
              </div>
              <button
                type="button"
                onClick={() => session && void refreshHistory(session.access_token)}
                disabled={historyLoading}
                className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-300 hover:border-cyan-200/25 hover:text-white disabled:opacity-60"
              >
                <RefreshCw size={14} className={historyLoading ? "animate-spin" : ""} /> Refresh
                history
              </button>
              <button
                type="button"
                onClick={() => void checkAlertStore()}
                disabled={storeCheckLoading}
                className="inline-flex items-center gap-2 rounded-lg border border-cyan-200/20 px-3 py-2 text-xs font-semibold text-cyan-100 hover:border-cyan-200/40 disabled:opacity-60"
              >
                <Database size={14} className={storeCheckLoading ? "animate-pulse" : ""} />
                {storeCheckLoading ? "Checking schema…" : "Verify Supabase (read only)"}
              </button>
            </div>
            <div className="p-5">
              <div className={`mb-3 rounded-lg border px-3 py-2 text-xs leading-5 ${responseServiceStatus === "available" ? "border-emerald-200/15 bg-emerald-200/5 text-emerald-100" : responseServiceStatus === "unavailable" ? "border-amber-200/20 bg-amber-200/5 text-amber-100" : "border-white/10 bg-white/[0.02] text-slate-400"}`}>
                {responseServiceStatus === "available"
                  ? "Shared response-action service responded. An empty list means no actions were returned for these alerts; it does not imply a live crisis."
                  : responseServiceStatus === "unavailable"
                    ? "Shared response-action access could not be confirmed. The database migration may be unapplied, or operator membership, authorization, or connection setup may need review."
                    : "Checking shared response-action access…"}
              </div>
              {responseLoading && responseActions.length === 0 && (
                <p className="mb-3 text-xs text-slate-500">Loading shared response actions…</p>
              )}
              {responseError && (
                <p role="alert" className="mb-3 text-xs text-amber-200">{responseError}</p>
              )}
              {responseMessage && (
                <p role="status" className="mb-3 text-xs text-emerald-200">{responseMessage}</p>
              )}
              {storeCheckMessage && (
                <div
                  role={storeCheckFailed ? "alert" : "status"}
                  className={
                    "mb-4 rounded-xl border p-3 text-sm " +
                    (storeCheckFailed
                      ? "border-amber-300/20 bg-amber-300/[0.04] text-amber-100"
                      : "border-emerald-300/20 bg-emerald-300/[0.04] text-emerald-100")
                  }
                >
                  {storeCheckMessage}
                </div>
              )}
              {historyError && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-300/20 bg-amber-300/[0.04] p-3 text-sm text-amber-100"
                >
                  {historyError}{" "}
                  {alerts.length > 0
                    ? "Showing the last successfully loaded history."
                    : "Retry history loading or set up Supabase using the project guide to enable persistence."}
                </div>
              )}
              {!historyError && historyLoading && (
                <p className="text-sm text-slate-400">Loading saved alerts…</p>
              )}
              {!historyError && !historyLoading && alerts.length === 0 && (
                <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center">
                  <BellRing size={23} className="mx-auto text-slate-500" />
                  <p className="mt-3 text-sm font-medium text-slate-200">No saved alerts yet</p>
                  <p className="mt-1 text-xs text-slate-500">
                    History query succeeded and returned no records. Records are created only when a
                    manual check crosses the 20% threshold.
                  </p>
                </div>
              )}
              {alerts.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[820px] text-left text-sm">
                    <thead className="text-[10px] uppercase tracking-[0.16em] text-slate-500">
                      <tr>
                        <th className="px-3 py-3 font-semibold">Generated (local time)</th>
                        <th className="px-3 py-3 font-semibold">Risk</th>
                        <th className="px-3 py-3 font-semibold">Region</th>
                        <th className="px-3 py-3 font-semibold">Horizon</th>
                        <th className="px-3 py-3 font-semibold">SMS status</th>
                        <th className="px-3 py-3 font-semibold">Email status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {alerts.map((alert) => (
                        <Fragment key={alert.event_key}>
                        <tr className="border-t border-white/[0.06]">
                          <td className="px-3 py-3 text-xs text-slate-300">
                            <AlertTimestamp value={alert.generated_at} />
                          </td>
                          <td className="px-3 py-3 font-semibold text-rose-200">
                            {Number(alert.projected_probability_percent).toFixed(1)}%
                          </td>
                          <td className="px-3 py-3 text-slate-200">
                            {alert.event_key.startsWith("precrisis-demo:") && (
                              <span className="mb-1 block w-fit rounded border border-amber-200/30 bg-amber-200/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-amber-100">
                                Demo · simulated
                              </span>
                            )}
                            {alert.highest_risk_state}
                          </td>
                          <td className="px-3 py-3 text-slate-300">{alert.horizon_hours}h</td>
                          <td className="px-3 py-3">
                            <span className="rounded-full border border-slate-300/15 bg-white/[0.04] px-2.5 py-1 text-xs text-slate-300">
                              {notificationStatusLabel(alert.notification_status)}
                            </span>
                            {alert.provider_message_id && (
                              <div className="mt-1 break-all font-mono text-[10px] text-slate-500">
                                Request {alert.provider_message_id}
                              </div>
                            )}
                            {alert.notification_updated_at && (
                              <div className="mt-1 text-[10px] text-slate-500">
                                Updated <AlertTimestamp value={alert.notification_updated_at} />
                              </div>
                            )}
                            {alert.notification_error && (
                              <div className="mt-1 max-w-xs text-[10px] leading-4 text-amber-200">
                                {alert.notification_error}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <EmailOutboxStatus
                              value={alert.pre_crisis_email_outbox}
                              unavailable={alert.email_status_unavailable}
                            />
                          </td>
                        </tr>
                        {alert.id && (
                          <tr className="border-t border-white/[0.04]">
                            <td colSpan={6} className="px-2 py-3 sm:px-3">
                              <ResponseActionLog
                                alertId={alert.id}
                                actions={responseActions}
                                agencies={responseAgencies}
                                memberships={responseMemberships}
                                userId={session?.user.id ?? ""}
                                busy={responseBusy}
                                onCreate={createAction}
                                onUpdate={updateAction}
                                onAcknowledge={acknowledgeAction}
                              />
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
          <p className="text-xs leading-5 text-slate-500">
            Operational disclaimer: the current project does not include live SCADA/PMU telemetry or
            a validated power-flow solver. Treat these results as research/demo estimates, not as
            sole inputs to dispatch or emergency decisions.
          </p>
        </>
      )}
    </div>
  );
}

function Metric({ label, value, icon }: { label: string; value: string; icon: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-cyan-200/10 bg-slate-950/50 p-3">
      <div className="flex items-center justify-between text-slate-400">
        <span className="text-[10px] font-semibold uppercase tracking-[0.13em]">{label}</span>
        <span className="text-cyan-300">{icon}</span>
      </div>
      <div className="mt-2 text-lg font-semibold tracking-tight text-slate-100">{value}</div>
    </div>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-3">
      <div className="text-[10px] uppercase tracking-[0.13em] text-slate-500">{label}</div>
      <div className="mt-1 text-sm font-semibold text-slate-200">{value}</div>
    </div>
  );
}

function AlertTimestamp({ value }: { value: string }) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return <span>Not recorded</span>;
  return (
    <time dateTime={date.toISOString()}>
      {new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(date)}
    </time>
  );
}

function EmailOutboxStatus({
  value,
  unavailable,
}: {
  value: Alert["pre_crisis_email_outbox"] | readonly NonNullable<Alert["pre_crisis_email_outbox"]>[];
  unavailable?: boolean;
}) {
  const record = Array.isArray(value) ? value[0] : value;
  if (unavailable) return <span className="text-xs text-amber-200">Email status not loaded</span>;
  if (!record) return <span className="text-xs text-slate-500">No email record</span>;
  const labels: Record<string, string> = {
    disabled: "Disabled; not sent",
    not_configured: "Not configured; not sent",
    pending: "Pending",
    sending: "Submission in progress",
    accepted: "Provider accepted; inbox unconfirmed",
    simulated: "Simulated locally; not sent",
    failed: "Rejected; bounded retry may occur",
    unknown: "Unknown; resend suppressed",
  };
  return (
    <div className="max-w-xs space-y-1 text-xs text-slate-300">
      <div>{labels[record.status] ?? "Status not recognized"}</div>
      {record.provider_message_id && (
        <div className="break-all font-mono text-[10px] text-slate-500">Provider ID {record.provider_message_id}</div>
      )}
      {record.last_error && <div className="leading-4 text-amber-200">{record.last_error}</div>}
      {record.updated_at && <div className="text-[10px] text-slate-500">Updated <AlertTimestamp value={record.updated_at} /></div>}
    </div>
  );
}

function formatWeatherTimestamp(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Not recorded";
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

function notificationStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    not_sent: "Not sent",
    simulated: "Simulated locally; not sent",
    not_triggered: "Not triggered",
    pending: "Submission pending; do not retry",
    accepted: "Accepted by provider; delivery unconfirmed",
    sent: "Legacy status; delivery unverified",
    failed: "Failed",
    unknown: "Unknown outcome; do not retry",
  };
  return labels[status] ?? status.replaceAll("_", " ");
}
