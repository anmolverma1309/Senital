import { notifyNewPreCrisisAlert } from "./sms-alert-flow.ts";
import type { SmsAlertFlowDependencies } from "./sms-alert-flow.ts";
import type { SmsAlert } from "./sms-provider.ts";
import { smsSimulator } from "./sms-simulator.ts";

const demoLabel = "DEMO — simulated only; no real SMS sent.";

const blockedDemoProvider: SmsAlertFlowDependencies["provider"] = {
  name: "fast2sms",
  send: async () => {
    throw new Error("The SMS demo cannot use a real provider.");
  },
};

export interface SmsDemoContext {
  readonly isDevelopment: boolean;
  readonly smsMode: string | undefined;
  readonly accessToken: string;
}

export interface SmsDemoDependencies {
  readonly authorize: (accessToken: string) => Promise<void>;
  readonly now?: () => Date;
}

export async function runDemoSimulatedSms(
  context: SmsDemoContext,
  dependencies: SmsDemoDependencies,
) {
  if (!context.isDevelopment) {
    throw new Error("The simulated SMS demo is available only in development.");
  }

  await dependencies.authorize(context.accessToken);

  if (context.smsMode !== "simulate") {
    throw new Error("Set PRECRISIS_SMS_MODE=simulate to run the SMS demo.");
  }

  const timestamp = (dependencies.now ?? (() => new Date()))();
  const alert: SmsAlert = {
    event_key: `demo:pre-crisis:${timestamp.toISOString()}`,
    highest_risk_state: "DEMO — synthetic alert; no crisis detected",
    projected_probability_percent: 25,
    horizon_hours: 24,
  };

  const notification = await notifyNewPreCrisisAlert(
    alert,
    "inserted",
    { status: "simulated", missing: [] },
    {
      provider: blockedDemoProvider,
      simulator: smsSimulator,
      persist: async () => {
        throw new Error("The simulated SMS demo does not persist alert or provider records.");
      },
      now: () => timestamp.toISOString(),
    },
  );

  return { label: demoLabel, alert, notification };
}
