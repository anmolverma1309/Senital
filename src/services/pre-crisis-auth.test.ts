import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { authorizePreCrisisOperator } from "./pre-crisis-auth.ts";

const originalFetch = globalThis.fetch;
const originalEnvironment = {
  url: process.env.SUPABASE_URL,
  anonKey: process.env.SUPABASE_ANON_KEY,
  operatorIds: process.env.PRECRISIS_OPERATOR_USER_IDS,
};
const OPERATOR_ID = "123e4567-e89b-42d3-a456-426614174000";
const OTHER_USER_ID = "123e4567-e89b-42d3-a456-426614174001";

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalEnvironment.url === undefined) delete process.env.SUPABASE_URL;
  else process.env.SUPABASE_URL = originalEnvironment.url;
  if (originalEnvironment.anonKey === undefined) delete process.env.SUPABASE_ANON_KEY;
  else process.env.SUPABASE_ANON_KEY = originalEnvironment.anonKey;
  if (originalEnvironment.operatorIds === undefined) delete process.env.PRECRISIS_OPERATOR_USER_IDS;
  else process.env.PRECRISIS_OPERATOR_USER_IDS = originalEnvironment.operatorIds;
});

function configureAuthResponse(response: Response): void {
  process.env.SUPABASE_URL = "https://auth-test.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  process.env.PRECRISIS_OPERATOR_USER_IDS = OPERATOR_ID;
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /\/auth\/v1\/user$/);
    assert.equal(new Headers(init?.headers).get("apikey"), "test-anon-key");
    return response;
  };
}

test("rejects anonymous calls before contacting Supabase", async () => {
  let contactedSupabase = false;
  globalThis.fetch = async () => {
    contactedSupabase = true;
    return new Response();
  };

  await assert.rejects(
    authorizePreCrisisOperator(undefined),
    (error: unknown) =>
      error instanceof Error && "code" in error && error.code === "sign_in_required",
  );
  assert.equal(contactedSupabase, false);
});

test("rejects insecure remote Supabase URLs before contacting Auth", async () => {
  let contactedSupabase = false;
  process.env.SUPABASE_URL = "http://auth-test.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  process.env.PRECRISIS_OPERATOR_USER_IDS = OPERATOR_ID;
  globalThis.fetch = async () => {
    contactedSupabase = true;
    return new Response();
  };

  await assert.rejects(
    authorizePreCrisisOperator("valid-user-token"),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "configuration",
  );
  assert.equal(contactedSupabase, false);
});

test("rejects a valid Supabase user not on the server operator allowlist", async () => {
  configureAuthResponse(
    Response.json({ id: OTHER_USER_ID, aud: "authenticated", role: "authenticated" }),
  );

  await assert.rejects(
    authorizePreCrisisOperator("valid-user-token"),
    (error: unknown) =>
      error instanceof Error && "code" in error && error.code === "operator_denied",
  );
});

test("rejects expired or invalid access tokens", async () => {
  configureAuthResponse(
    Response.json({ code: "bad_jwt", message: "Invalid JWT" }, { status: 401 }),
  );

  await assert.rejects(
    authorizePreCrisisOperator("expired-user-token"),
    (error: unknown) =>
      error instanceof Error && "code" in error && error.code === "session_invalid",
  );
});

test("accepts the verified user id on the server-side operator allowlist", async () => {
  configureAuthResponse(
    Response.json({ id: OPERATOR_ID, aud: "authenticated", role: "authenticated" }),
  );
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /\/auth\/v1\/user$/);
    assert.equal(new Headers(init?.headers).get("apikey"), "test-anon-key");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer valid-operator-token");
    return Response.json({ id: OPERATOR_ID, aud: "authenticated", role: "authenticated" });
  };

  await assert.doesNotReject(authorizePreCrisisOperator("valid-operator-token"));
});
