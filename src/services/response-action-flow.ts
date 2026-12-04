import type {
  CreateResponseActionInput,
  PreCrisisResponseAction,
  ResponseAgency,
  ResponseAgencyMembership,
  UpdateResponseActionInput,
} from "./response-action-store";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES = ["open", "in_progress", "blocked", "completed", "cancelled"] as const;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid response-action request.");
  }
  return value as Record<string, unknown>;
}

function uuid(value: unknown, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new Error(`Invalid ${label}.`);
  return value;
}

function text(value: unknown, label: string, max: number, empty = false): string {
  if (typeof value !== "string") throw new Error(`Invalid ${label}.`);
  const trimmed = value.trim();
  if ((!empty && !trimmed) || trimmed.length > max) throw new Error(`Invalid ${label}.`);
  return trimmed;
}

export function createResponseActionFlow(dependencies: {
  authorize: (accessToken: unknown) => Promise<void>;
  store: {
    listAgencies: (accessToken: string) => Promise<ResponseAgency[]>;
    listMemberships: (accessToken: string) => Promise<ResponseAgencyMembership[]>;
    listActions: (
      accessToken: string,
      alertIds: readonly string[],
    ) => Promise<PreCrisisResponseAction[]>;
    createAction: (
      accessToken: string,
      input: CreateResponseActionInput,
    ) => Promise<PreCrisisResponseAction>;
    updateAction: (
      accessToken: string,
      input: UpdateResponseActionInput,
    ) => Promise<PreCrisisResponseAction>;
    acknowledgeAction: (accessToken: string, actionId: string) => Promise<PreCrisisResponseAction>;
  };
}) {
  async function authorizedToken(input: unknown): Promise<string> {
    const data = record(input);
    const token = data.accessToken;
    if (typeof token !== "string" || !token || token.length > 8192) {
      throw new Error("Sign in with an authorized operator account to access response actions.");
    }
    await dependencies.authorize(token);
    return token;
  }

  return {
    async list(input: unknown) {
      const token = await authorizedToken(input);
      const data = record(input);
      if (!Array.isArray(data.alertIds) || data.alertIds.length > 100) {
        throw new Error("Invalid alert list.");
      }
      const alertIds = [...new Set(data.alertIds.map((id) => uuid(id, "alert reference")))];
      const [agencies, memberships, actions] = await Promise.all([
        dependencies.store.listAgencies(token),
        dependencies.store.listMemberships(token),
        dependencies.store.listActions(token, alertIds),
      ]);
      return { agencies, memberships, actions };
    },
    async create(input: unknown) {
      const token = await authorizedToken(input);
      const data = record(input);
      const payload: CreateResponseActionInput = {
        alertId: uuid(data.alertId, "alert reference"),
        title: text(data.title, "action title", 160),
        description: text(data.description ?? "", "action description", 4000, true),
        assignedAgencyId: uuid(data.assignedAgencyId, "assigned agency"),
        ownerUserId: uuid(data.ownerUserId, "action owner"),
      };
      return dependencies.store.createAction(token, payload);
    },
    async update(input: unknown) {
      const token = await authorizedToken(input);
      const data = record(input);
      if (
        typeof data.status !== "string" ||
        !STATUSES.includes(data.status as (typeof STATUSES)[number])
      ) {
        throw new Error("Invalid action status.");
      }
      const payload: UpdateResponseActionInput = {
        actionId: uuid(data.actionId, "action reference"),
        title: text(data.title, "action title", 160),
        description: text(data.description ?? "", "action description", 4000, true),
        ownerUserId: uuid(data.ownerUserId, "action owner"),
        status: data.status as UpdateResponseActionInput["status"],
      };
      return dependencies.store.updateAction(token, payload);
    },
    async acknowledge(input: unknown) {
      const token = await authorizedToken(input);
      const data = record(input);
      return dependencies.store.acknowledgeAction(token, uuid(data.actionId, "action reference"));
    },
  };
}
