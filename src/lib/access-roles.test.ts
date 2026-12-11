import { describe, test } from "node:test";
import { strict as assert } from "node:assert";
import { accountRoles, canApproveDevices, canCreateAccount, canChangeOfficerRole, isFullAdmin } from "./access-roles";

describe("Existing officer roles", () => {
  test("only super admins can change officer roles", () => {
    assert.equal(canChangeOfficerRole(["super_admin"]), true);
    for (const role of accountRoles) assert.equal(canChangeOfficerRole([role]), false);
    assert.equal(canChangeOfficerRole([]), false);
  });
  test("allows administrator and other staff roles without assigning super admin", () => {
    assert.deepEqual([...accountRoles], ["revenue_officer", "supervisor", "device_user_admin", "administrator"]);
  });
});

describe("Device and User Admin", () => {
  test("can approve POS devices", () => {
    assert.equal(canApproveDevices(["device_user_admin"]), true);
    assert.equal(canApproveDevices(["revenue_officer"]), false);
  });
  test("can add ordinary users without creating privileged admins", () => {
    assert.equal(canCreateAccount(["device_user_admin"], "revenue_officer"), true);
    assert.equal(canCreateAccount(["device_user_admin"], "supervisor"), true);
    assert.equal(canCreateAccount(["device_user_admin"], "administrator"), false);
    assert.equal(canCreateAccount(["device_user_admin"], "device_user_admin"), false);
    assert.equal(canCreateAccount(["revenue_officer"], "revenue_officer"), false);
  });
  test("does not inherit unrestricted administrator permissions", () => {
    assert.equal(isFullAdmin(["device_user_admin"]), false);
    assert.equal(canCreateAccount(["super_admin"], "device_user_admin"), true);
    assert.equal(canApproveDevices(["administrator"]), true);
  });
});