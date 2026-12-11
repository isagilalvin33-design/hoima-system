import { describe, test } from "node:test";
import { strict as assert } from "node:assert";
import { OPENAPI_SPEC } from "./openapi";

describe("mobile API OpenAPI contract", () => {
  test("documents every deployed API route", () => {
    for (const path of [
      "/health",
      "/openapi",
      "/auth/login",
      "/auth/refresh",
      "/auth/logout",
      "/system/access",
      "/mobile/bootstrap",
      "/devices/pair/request",
      "/devices/pair/status",
      "/devices/heartbeat",
      "/businesses",
      "/invoices",
      "/payments",
      "/bank-transfers",
      "/sync/batch",
      "/verify",
    ]) {
      assert.ok(path in OPENAPI_SPEC.paths, `Missing ${path}`);
    }
  });

  test("documents additive stable error codes for sync item failures", () => {
    assert.ok(OPENAPI_SPEC.components.schemas.SyncItemError.required.includes("code"));
    assert.equal(OPENAPI_SPEC.info.version, "1.2.5");
  });
});
