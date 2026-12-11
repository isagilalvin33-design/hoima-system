export const accountRoles = ["revenue_officer", "supervisor", "device_user_admin", "administrator"] as const;
export type AccountRole = typeof accountRoles[number];

export function canChangeOfficerRole(roles: readonly string[]) {
  return roles.includes("super_admin");
}

export function isFullAdmin(roles: readonly string[]) {
  return roles.includes("administrator") || roles.includes("super_admin");
}

export function canApproveDevices(roles: readonly string[]) {
  return isFullAdmin(roles) || roles.includes("device_user_admin");
}

export function isOperationalStaff(roles: readonly string[]) {
  return (
    isFullAdmin(roles) ||
    roles.includes("supervisor") ||
    roles.includes("revenue_officer")
  );
}

export function canCreateAccount(roles: readonly string[], target: AccountRole) {
  return isFullAdmin(roles) || (roles.includes("device_user_admin") && (target === "revenue_officer" || target === "supervisor"));
}

export function roleLabel(roles: readonly string[]) {
  if (roles.includes("super_admin")) return "Super Administrator";
  if (roles.includes("administrator")) return "Administrator";
  if (roles.includes("device_user_admin")) return "Device and User Admin";
  if (roles.includes("supervisor")) return "Supervisor";
  return "Revenue Officer";
}