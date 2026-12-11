/**
 * Admin authorization utilities for server functions
 */
import { canApproveDevices, canCreateAccount, isOperationalStaff, type AccountRole } from "./access-roles";

export async function assertIsOperationalStaff(supabase: any, userId: string) {
  if (!isOperationalStaff(await fetchRoles(supabase, userId))) {
    throw new Error("Only authorized operational staff can perform this action");
  }
}

export async function assertCanApproveDevices(supabase: any, userId: string) {
  if (!canApproveDevices(await fetchRoles(supabase, userId))) {
    throw new Error("Only device approval administrators can approve devices");
  }
}

export async function assertCanCreateAccount(supabase: any, userId: string, role: AccountRole) {
  if (!canCreateAccount(await fetchRoles(supabase, userId), role)) {
    throw new Error("You do not have permission to create this type of user");
  }
}

async function fetchRoles(supabase: any, userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: { role: string }) => r.role);
}

export async function assertIsAdmin(supabase: any, userId: string) {
  const roles = await fetchRoles(supabase, userId);
  if (!roles.some((r) => r === "administrator" || r === "super_admin")) {
    throw new Error("Only administrators can perform this action");
  }
}

export async function assertIsSuperAdmin(supabase: any, userId: string) {
  const roles = await fetchRoles(supabase, userId);
  if (!roles.includes("super_admin")) {
    throw new Error("Only super administrators can perform this action");
  }
}

export async function isAdmin(supabase: any, userId: string): Promise<boolean> {
  try {
    const roles = await fetchRoles(supabase, userId);
    return roles.some((r) => r === "administrator" || r === "super_admin");
  } catch {
    return false;
  }
}

export async function isSuperAdmin(supabase: any, userId: string): Promise<boolean> {
  try {
    const roles = await fetchRoles(supabase, userId);
    return roles.includes("super_admin");
  } catch {
    return false;
  }
}
