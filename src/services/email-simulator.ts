import { randomUUID } from "node:crypto";
import type { EmailProvider, EmailProviderResult } from "./email-provider.ts";

async function simulateEmailAcceptance(): Promise<EmailProviderResult> {
  return {
    provider: "simulator",
    messageId: `email-simulation-${randomUUID()}`,
    acceptedAt: new Date().toISOString(),
  };
}

// Test-only provider. It intentionally has no network or filesystem access.
export const emailSimulator: EmailProvider = {
  name: "simulator",
  send: simulateEmailAcceptance,
};
