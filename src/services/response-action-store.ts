/** User-scoped PostgREST access for response actions. RLS is the authorization boundary. */

export type ResponseActionStatus = "open" | "in_progress" | "blocked" | "completed" | "cancelled";

export type ResponseAgency = {
  id: string;
  code: "state_eoc" | "grid_ops" | "weather_forecasting";
  name: string;
};

export type ResponseAgencyMembership = {
  agency_id: string;
  user_id: string;
  display_name: string;
  agency_role: "operator" | "lead";
};

export type PreCrisisResponseAction = {
  id: string;
  alert_id: string;
  title: string;
  description: string;
  assigned_agency_id: string;
  owner_user_id: string;
  status: ResponseActionStatus;
  created_by: string;
  created_at: string;
  updated_by: string;
  updated_at: string;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
};

export type CreateResponseActionInput = {
  alertId: string;
  title: string;
  description: string;
  assignedAgencyId: string;
  ownerUserId: string;
};

export type UpdateResponseActionInput = {
  actionId: string;
  title: string;
  description: string;
  ownerUserId: string;
  status: ResponseActionStatus;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTION_COLUMNS =
  "id,alert_id,title,description,assigned_agency_id,owner_user_id,status,created_by,created_at,updated_by,updated_at,acknowledged_by,acknowledged_at";

function requireUuid(value: string, label: string): string {
  if (!UUID_PATTERN.test(value)) throw new Error(`Invalid ${label}.`);
  return value;
}

function validateUrl(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Response-action database access is not configured.");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Response-action database access is not configured safely.");
  }
  return url.toString().replace(/\/$/, "");
}

function requireText(value: string, label: string, maxLength: number, allowEmpty = false): string {
  const trimmed = value.trim();
  if ((!allowEmpty && !trimmed) || trimmed.length > maxLength) {
    throw new Error(`Invalid ${label}.`);
  }
  return trimmed;
}

export function createResponseActionStore(config: {
  url: string;
  anonKey: string;
  fetcher?: typeof fetch;
}) {
  const baseUrl = validateUrl(config.url);
  if (!config.anonKey.trim()) throw new Error("Response-action database access is not configured.");
  const fetcher = config.fetcher ?? fetch;

  async function request<T>(accessToken: string, path: string, init: RequestInit = {}): Promise<T> {
    if (typeof accessToken !== "string" || !accessToken || accessToken.length > 8192) {
      throw new Error("A verified operator session is required.");
    }
    let response: Response;
    try {
      response = await fetcher(`${baseUrl}/rest/v1/${path}`, {
        ...init,
        headers: {
          apikey: config.anonKey,
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new Error("Shared response actions could not be loaded. Check the connection and retry.");
    }
    if (!response.ok) {
      // Keep PostgREST bodies private; they can contain database details.
      throw new Error(
        response.status === 401 || response.status === 403
          ? "Your account is not authorized for this response-action operation."
          : "The response-action operation failed. Check the alert and assigned-agency setup.",
      );
    }
    if (response.status === 204) return undefined as T;
    try {
      return (await response.json()) as T;
    } catch {
      throw new Error("The response-action service returned an invalid response.");
    }
  }

  return {
    listAgencies(accessToken: string) {
      return request<ResponseAgency[]>(
        accessToken,
        "response_agencies?select=id,code,name&active=eq.true&order=name.asc",
      );
    },
    listMemberships(accessToken: string) {
      return request<ResponseAgencyMembership[]>(
        accessToken,
        "response_agency_memberships?select=agency_id,user_id,display_name,agency_role&active=eq.true&order=display_name.asc",
      );
    },
    listActions(accessToken: string, alertIds: readonly string[]) {
      if (alertIds.length > 100) throw new Error("Too many alerts requested at once.");
      if (alertIds.length === 0) return Promise.resolve([] as PreCrisisResponseAction[]);
      const ids = [...new Set(alertIds)].map((id) => requireUuid(id, "alert reference"));
      const params = new URLSearchParams({
        select: ACTION_COLUMNS,
        alert_id: `in.(${ids.join(",")})`,
        order: "created_at.asc",
      });
      return request<PreCrisisResponseAction[]>(
        accessToken,
        `pre_crisis_response_actions?${params}`,
      );
    },
    createAction(accessToken: string, input: CreateResponseActionInput) {
      const payload = {
        alert_id: requireUuid(input.alertId, "alert reference"),
        title: requireText(input.title, "action title", 160),
        description: requireText(input.description, "action description", 4000, true),
        assigned_agency_id: requireUuid(input.assignedAgencyId, "assigned agency"),
        owner_user_id: requireUuid(input.ownerUserId, "action owner"),
      };
      return request<PreCrisisResponseAction[]>(
        accessToken,
        "pre_crisis_response_actions?select=" + ACTION_COLUMNS,
        {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify(payload),
        },
      ).then((rows) => rows[0]);
    },
    updateAction(accessToken: string, input: UpdateResponseActionInput) {
      requireUuid(input.actionId, "action reference");
      if (!["open", "in_progress", "blocked", "completed", "cancelled"].includes(input.status)) {
        throw new Error("Invalid action status.");
      }
      const payload = {
        title: requireText(input.title, "action title", 160),
        description: requireText(input.description, "action description", 4000, true),
        owner_user_id: requireUuid(input.ownerUserId, "action owner"),
        status: input.status,
      };
      const params = new URLSearchParams({ id: `eq.${input.actionId}`, select: ACTION_COLUMNS });
      return request<PreCrisisResponseAction[]>(
        accessToken,
        `pre_crisis_response_actions?${params}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify(payload),
        },
      ).then((rows) => {
        if (!rows[0])
          throw new Error("The action was not found or cannot be updated by your agency.");
        return rows[0];
      });
    },
    acknowledgeAction(accessToken: string, actionId: string) {
      requireUuid(actionId, "action reference");
      return request<PreCrisisResponseAction[]>(
        accessToken,
        "rpc/acknowledge_pre_crisis_response_action",
        { method: "POST", body: JSON.stringify({ p_action_id: actionId }) },
      ).then((rows) => rows[0]);
    },
  };
}

export function createResponseActionStoreFromEnvironment() {
  const url = process.env.SUPABASE_URL?.trim();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) throw new Error("Response-action database access is not configured.");
  return createResponseActionStore({ url, anonKey });
}
