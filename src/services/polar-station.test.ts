import assert from "node:assert/strict";
import test from "node:test";
import { canUseLocalPolarBackend } from "./polar-station.ts";

test("local polar backend is limited to development pages on loopback origins", () => {
  assert.equal(canUseLocalPolarBackend(true, "http://localhost:8081"), true);
  assert.equal(canUseLocalPolarBackend(true, "http://127.0.0.1:5173"), true);
  assert.equal(canUseLocalPolarBackend(true, "https://localhost:8081"), false);
  assert.equal(canUseLocalPolarBackend(true, "http://172.16.20.178:8081"), false);
  assert.equal(canUseLocalPolarBackend(false, "http://localhost:8081"), false);
  assert.equal(canUseLocalPolarBackend(true, "not an origin"), false);
});
