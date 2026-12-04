import assert from "node:assert/strict";
import { test } from "node:test";
import { isSupabaseAuthOriginAllowed } from "./supabase-browser.ts";

test("Supabase auth permits HTTP only for local loopback and requires a secure context for LAN", () => {
  assert.equal(isSupabaseAuthOriginAllowed("http://localhost:8081", false), true);
  assert.equal(isSupabaseAuthOriginAllowed("http://127.0.0.1:8081", false), true);
  assert.equal(isSupabaseAuthOriginAllowed("http://172.16.20.178:8081", false), false);
  assert.equal(isSupabaseAuthOriginAllowed("https://172.16.20.178:8081", true), true);
  assert.equal(isSupabaseAuthOriginAllowed("not a URL", false), false);
});
