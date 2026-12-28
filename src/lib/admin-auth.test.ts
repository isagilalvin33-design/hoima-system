import { test } from "node:test";
import { strict as assert } from "node:assert";
import { assertIsSuperAdmin } from "./admin-auth";

function clientWithRoles(roles: string[]) {
  return { from: () => ({ select: () => ({ eq: async () => ({ data: roles.map((role) => ({ role })), error: null }) }) }) };
}

test("server role-edit authorization rejects all non-super-admin roles", async () => {
  for (const role of ["administrator", "device_user_admin", "supervisor", "revenue_officer"]) {
    await assert.rejects(assertIsSuperAdmin(clientWithRoles([role]), "caller"), /Only super administrators/);
  }
  await assertIsSuperAdmin(clientWithRoles(["super_admin"]), "caller");
});