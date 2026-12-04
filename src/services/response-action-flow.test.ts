import assert from "node:assert/strict";
import test from "node:test";
import { createResponseActionFlow } from "./response-action-flow.ts";
import type { PreCrisisResponseAction, ResponseAgency } from "./response-action-store.ts";

const TOKEN = "verified-session-token";
const TOKEN_OTHER_AGENCY = "verified-session-token-other-agency";
const ALERT_ID = "b3100000-0000-4000-8000-000000000001";
const AGENCY_ID = "a3100000-0000-4000-8000-000000000001";
const OWNER_ID = "c3100000-0000-4000-8000-000000000001";
const ACTION_ID = "d3100000-0000-4000-8000-000000000001";

function makeFlow(options: { authorized?: boolean } = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  let authorizationCalls = 0;
  const agency = { id: AGENCY_ID } as ResponseAgency;
  const action = { id: ACTION_ID } as PreCrisisResponseAction;
  const flow = createResponseActionFlow({
    authorize: async (token) => {
      authorizationCalls += 1;
      if (![TOKEN, TOKEN_OTHER_AGENCY].includes(String(token)) || options.authorized === false) {
        throw new Error("unauthorized");
      }
    },
    store: {
      listAgencies: async (token) => {
        calls.push({ method: "agencies", args: [token] });
        return [agency];
      },
      listMemberships: async (token) => {
        calls.push({ method: "memberships", args: [token] });
        return [];
      },
      listActions: async (token, ids) => {
        calls.push({ method: "actions", args: [token, ids] });
        return [action];
      },
      createAction: async (token, input) => {
        calls.push({ method: "create", args: [token, input] });
        return action;
      },
      updateAction: async (token, input) => {
        calls.push({ method: "update", args: [token, input] });
        return action;
      },
      acknowledgeAction: async (token, id) => {
        calls.push({ method: "acknowledge", args: [token, id] });
        return { ...action, id };
      },
    },
  });
  return {
    flow,
    calls,
    get authorizationCalls() {
      return authorizationCalls;
    },
  };
}

test("rejects unauthenticated and non-authorized access before reading or writing", async () => {
  const fixture = makeFlow({ authorized: false });
  await assert.rejects(
    fixture.flow.list({ accessToken: TOKEN, alertIds: [ALERT_ID] }),
    /unauthorized/,
  );
  await assert.rejects(fixture.flow.create({ accessToken: TOKEN }), /unauthorized/);
  assert.equal(fixture.authorizationCalls, 2);
  assert.deepEqual(fixture.calls, []);
  await assert.rejects(fixture.flow.list({ accessToken: "", alertIds: [] }), /Sign in/);
});

test("separately authorized sessions request the same pilot-wide shared list", async () => {
  const fixture = makeFlow();
  const first = await fixture.flow.list({ accessToken: TOKEN, alertIds: [ALERT_ID] });
  const second = await fixture.flow.list({ accessToken: TOKEN_OTHER_AGENCY, alertIds: [ALERT_ID] });
  assert.deepEqual(first.actions, second.actions);
  assert.equal(fixture.calls.filter((call) => call.method === "actions").length, 2);
  assert.equal(fixture.calls.filter((call) => call.method === "memberships").length, 2);
});

test("strips forged attribution fields and uses only action fields supplied by the request", async () => {
  const fixture = makeFlow();
  await fixture.flow.create({
    accessToken: TOKEN,
    alertId: ALERT_ID,
    title: "Inspect reserve reports",
    description: "Coordinate source review.",
    assignedAgencyId: AGENCY_ID,
    ownerUserId: OWNER_ID,
    createdBy: "forged-user",
    createdAt: "2000-01-01T00:00:00Z",
    updatedBy: "forged-user",
    acknowledgedBy: "forged-user",
    acknowledgedAt: "2000-01-01T00:00:00Z",
  });
  assert.deepEqual(fixture.calls[0], {
    method: "create",
    args: [
      TOKEN,
      {
        alertId: ALERT_ID,
        title: "Inspect reserve reports",
        description: "Coordinate source review.",
        assignedAgencyId: AGENCY_ID,
        ownerUserId: OWNER_ID,
      },
    ],
  });
});

test("rejects invalid alert references and statuses before persistence", async () => {
  const fixture = makeFlow();
  await assert.rejects(
    fixture.flow.list({ accessToken: TOKEN, alertIds: ["bad-id"] }),
    /alert reference/,
  );
  await assert.rejects(
    fixture.flow.create({ accessToken: TOKEN, alertId: "bad-id" }),
    /alert reference/,
  );
  await assert.rejects(
    fixture.flow.update({
      accessToken: TOKEN,
      actionId: ACTION_ID,
      title: "Action",
      description: "",
      ownerUserId: OWNER_ID,
      status: "unknown",
    }),
    /status/,
  );
  assert.deepEqual(fixture.calls, []);
});

test("only forwards acknowledgement action ID; identity and timestamp come from the authenticated DB session", async () => {
  const fixture = makeFlow();
  await fixture.flow.acknowledge({
    accessToken: TOKEN,
    actionId: ACTION_ID,
    acknowledgedBy: "forged-user",
    acknowledgedAt: "2000-01-01T00:00:00Z",
  });
  assert.deepEqual(fixture.calls, [{ method: "acknowledge", args: [TOKEN, ACTION_ID] }]);
});
