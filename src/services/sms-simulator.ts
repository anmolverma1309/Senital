import { randomUUID } from "node:crypto";

import type { SmsAlert, SmsProvider } from "./sms-provider.ts";

async function simulateSmsAcceptance(_alert: SmsAlert) {
  return {
    provider: "simulator" as const,
    requestId: `simulation-${randomUUID()}`,
    acceptedAt: new Date().toISOString(),
  };
}

export const smsSimulator: SmsProvider = {
  name: "simulator",
  send: simulateSmsAcceptance,
};
