import { describe, test } from "node:test";
import { strict as assert } from "node:assert";
import { mapErrorToApiError } from "./api-auth.server";

describe("mobile API error mapping", () => {
  test("preserves the machine-readable device and handover codes", () => {
    assert.equal(mapErrorToApiError(new Error("POS device is locked")).code, "DEVICE_LOCKED");
    assert.equal(
      mapErrorToApiError(new Error("Device is not approved")).code,
      "DEVICE_NOT_APPROVED",
    );
    assert.equal(
      mapErrorToApiError(new Error("Device is not assigned to the logged-in officer")).code,
      "DEVICE_ASSIGNMENT_MISMATCH",
    );
    assert.equal(
      mapErrorToApiError(new Error("Handover deadline overdue")).code,
      "HANDOVER_OVERDUE",
    );
  });

  test("retains the established taxpayer conflict code", () => {
    const error = mapErrorToApiError(
      new Error('duplicate key value violates unique constraint "businesses_tin_key"'),
    );
    assert.equal(error.status, 409);
    assert.equal(error.code, "CONFLICT");
  });
});
