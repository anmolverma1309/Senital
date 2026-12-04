import assert from "node:assert/strict";
import test from "node:test";
import { createResponseActionStore } from "./response-action-store.ts";

const SUPABASE_URL = "https://example.supabase.co";
const ANON = "public-anon-key";
const TOKEN_A = "user-token-a";
const TOKEN_B = "user-token-b";
const ALERT_ID = "b3100000-0000-4000-8000-000000000001";
const AGENCY_ID = "a3100000-0000-4000-8000-000000000001";
const OWNER_ID = "c3100000-0000-4000-8000-000000000001";

test("uses the caller JWT with the anon key and requests a shared action list", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const store = createResponseActionStore({
    url: SUPABASE_URL,
    anonKey: ANON,
    fetcher: async (input, init = {}) => {
      requests.push({ url: String(input), init });
      return Response.json([{ id: "shared-action" }]);
    },
  });
  await store.listActions(TOKEN_A, [ALERT_ID]);
  await store.listActions(TOKEN_B, [ALERT_ID]);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    const headers = new Headers(request.init.headers);
    assert.equal(headers.get("apikey"), ANON);
    assert.ok(new URL(request.url).searchParams.get("alert_id")?.startsWith("in.("));
  }
  assert.equal(new Headers(requests[0].init.headers).get("authorization"), `Bearer ${TOKEN_A}`);
  assert.equal(new Headers(requests[1].init.headers).get("authorization"), `Bearer ${TOKEN_B}`);
});

test("does not pass browser attribution, timestamp, or acknowledgement fields to create", async () => {
  let body: Record<string, unknown> | undefined;
  const store = createResponseActionStore({
    url: SUPABASE_URL,
    anonKey: ANON,
    fetcher: async (_input, init = {}) => {
      body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return Response.json([{ id: "action" }]);
    },
  });
  await store.createAction(TOKEN_A, {
    alertId: ALERT_ID,
    title: "Coordinate reserve review",
    description: "Review available reserve reports.",
    assignedAgencyId: AGENCY_ID,
    ownerUserId: OWNER_ID,
  });
  assert.deepEqual(Object.keys(body ?? {}).sort(), [
    "alert_id",
    "assigned_agency_id",
    "description",
    "owner_user_id",
    "title",
  ]);
});

test("uses authenticated acknowledgement RPC and does not accept identity or time inputs", async () => {
  let request: { url: string; init: RequestInit } | undefined;
  const store = createResponseActionStore({
    url: SUPABASE_URL,
    anonKey: ANON,
    fetcher: async (input, init = {}) => {
      request = { url: String(input), init };
      return Response.json([{ id: "action" }]);
    },
  });
  await store.acknowledgeAction(TOKEN_A, ALERT_ID);
  assert.match(request?.url ?? "", /rpc\/acknowledge_pre_crisis_response_action$/);
  assert.deepEqual(JSON.parse(String(request?.init.body)), { p_action_id: ALERT_ID });
  assert.equal(new Headers(request?.init.headers).get("authorization"), `Bearer ${TOKEN_A}`);
});

test("sanitizes RLS denial and provider response details", async () => {
  const store = createResponseActionStore({
    url: SUPABASE_URL,
    anonKey: ANON,
    fetcher: async () => new Response("sensitive database detail", { status: 403 }),
  });
  await assert.rejects(store.listAgencies(TOKEN_A), /not authorized/);
});

test("rejects malformed alert IDs and status before any request", async () => {
  let calls = 0;
  const store = createResponseActionStore({
    url: SUPABASE_URL,
    anonKey: ANON,
    fetcher: async () => {
      calls += 1;
      return Response.json([]);
    },
  });
  assert.throws(() => store.listActions(TOKEN_A, ["not-a-uuid"]), /alert reference/);
  assert.throws(
    () =>
      store.updateAction(TOKEN_A, {
        actionId: ALERT_ID,
        title: "x",
        description: "",
        ownerUserId: OWNER_ID,
        status: "forged" as never,
      }),
    /status/,
  );
  assert.equal(calls, 0);
});
