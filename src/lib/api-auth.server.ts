import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { canUseOperations, systemAccessSchema, type SystemAccess } from "./system-access";
import { LICENCE_EXPIRED_MESSAGE } from "./licence";
import { generateCorrelationId } from "./audit.server";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./supabase-config";

export type ApiErrorCode =
  | "SYSTEM_LOCKED"
  | "SESSION_REVOKED"
  | "DEVICE_LOCKED"
  | "DEVICE_NOT_APPROVED"
  | "DEVICE_ASSIGNMENT_MISMATCH"
  | "HANDOVER_OVERDUE"
  | "INVOICE_NOT_FOUND"
  | "PAYMENT_CONFLICT"
  | "RATE_LIMITED"
  | "VALIDATION_ERROR"
  | "UNAUTHENTICATED"
  | "UNAUTHORIZED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function jsonOk(
  data: unknown,
  status = 200,
  correlationId = generateCorrelationId(),
): Response {
  return Response.json(data, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-correlation-id": correlationId,
      "cache-control": "no-store",
    },
  });
}

export function mapErrorToApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;

  if (
    err &&
    typeof err === "object" &&
    "issues" in err &&
    Array.isArray((err as { issues: unknown[] }).issues)
  ) {
    return new ApiError(422, "VALIDATION_ERROR", "Invalid request payload", {
      issues: (err as { issues: unknown[] }).issues,
    });
  }

  const msg = err instanceof Error ? err.message : String(err ?? "Request failed");
  const lower = msg.toLowerCase();

  if (lower.includes("licence has expired") || lower.includes("system_locked")) {
    return new ApiError(403, "SYSTEM_LOCKED", LICENCE_EXPIRED_MESSAGE);
  }
  if (lower.includes("session has ended") || lower.includes("session_revoked")) {
    return new ApiError(401, "SESSION_REVOKED", "Your session has ended. Please sign in again.");
  }
  if (
    lower.includes("unauthorized") ||
    lower.includes("login required") ||
    lower.includes("invalid token")
  ) {
    return new ApiError(401, "UNAUTHENTICATED", msg);
  }
  if (lower.includes("handover deadline overdue") || lower.includes("overdue")) {
    return new ApiError(403, "HANDOVER_OVERDUE", msg);
  }
  if (lower.includes("device is locked") || lower.includes("pos device is locked")) {
    return new ApiError(403, "DEVICE_LOCKED", msg);
  }
  if (lower.includes("not approved")) {
    return new ApiError(403, "DEVICE_NOT_APPROVED", msg);
  }
  if (lower.includes("not assigned to")) {
    return new ApiError(403, "DEVICE_ASSIGNMENT_MISMATCH", msg);
  }
  if (lower.includes("invoice not found")) {
    return new ApiError(404, "INVOICE_NOT_FOUND", msg);
  }
  if (lower.includes("not found")) {
    return new ApiError(404, "NOT_FOUND", msg);
  }
  if (lower.includes("businesses_tin_key") || lower.includes("idempotency key was reused")) {
    return new ApiError(409, "CONFLICT", msg);
  }
  if (
    lower.includes("already been") ||
    lower.includes("duplicate") ||
    lower.includes("conflict") ||
    lower.includes("already exists")
  ) {
    return new ApiError(409, "PAYMENT_CONFLICT", msg);
  }
  if (lower.includes("only ") || lower.includes("not authorized") || lower.includes("permission")) {
    return new ApiError(403, "UNAUTHORIZED", msg);
  }
  if (
    lower.includes("must be") ||
    lower.includes("required") ||
    lower.includes("invalid") ||
    lower.includes("cannot be negative") ||
    lower.includes("unsupported") ||
    lower.includes("does not belong")
  ) {
    return new ApiError(422, "VALIDATION_ERROR", msg);
  }
  return new ApiError(500, "INTERNAL_ERROR", "An unexpected error occurred");
}

export function jsonError(err: unknown, correlationId = generateCorrelationId()): Response {
  const apiErr = mapErrorToApiError(err);
  if (apiErr.status >= 500) {
    console.error(`[API ${correlationId}]`, err);
  }
  return Response.json(
    {
      error: {
        code: apiErr.code,
        message: apiErr.message,
        correlation_id: correlationId,
        ...(apiErr.details ? { details: apiErr.details } : {}),
      },
    },
    {
      status: apiErr.status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-correlation-id": correlationId,
        "cache-control": "no-store",
      },
    },
  );
}

export async function parseJsonBody<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "Malformed JSON request body");
  }
}

export function createUserSupabaseClient(token: string): SupabaseClient<Database> {
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? SUPABASE_URL;
  const key =
    process.env.SUPABASE_PUBLISHABLE_KEY ??
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??
    SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new ApiError(500, "INTERNAL_ERROR", "Server configuration incomplete");
  }
  return createClient<Database>(url, key, {
    global: {
      headers: { Authorization: `Bearer ${token}`, apikey: key },
    },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}

export interface ApiAuthContext {
  userId: string;
  token: string;
  userClient: SupabaseClient<Database>;
  roles: string[];
  officerId: string | null;
  access: SystemAccess;
  correlationId: string;
}

export async function authenticateApiRequest(
  request: Request,
  options: { requireOperationalAccess?: boolean } = {},
): Promise<ApiAuthContext> {
  const correlationId = request.headers.get("x-correlation-id") || generateCorrelationId();
  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new ApiError(401, "UNAUTHENTICATED", "Bearer authorization token required");
  }
  const token = authHeader.slice(7).trim();
  if (!token || token.split(".").length !== 3) {
    throw new ApiError(401, "UNAUTHENTICATED", "Invalid bearer token");
  }

  const userClient = createUserSupabaseClient(token);
  const { data: claimsData, error: claimsErr } = await userClient.auth.getClaims(token);
  if (claimsErr || !claimsData?.claims?.sub) {
    throw new ApiError(401, "UNAUTHENTICATED", "Invalid or expired token");
  }
  const userId = claimsData.claims.sub;

  const { data: accessRaw, error: accessErr } = await userClient.rpc("get_system_access" as never);
  if (accessErr) {
    throw new ApiError(500, "INTERNAL_ERROR", "Unable to verify system access");
  }
  const access = systemAccessSchema.parse(accessRaw);

  if (options.requireOperationalAccess !== false && !canUseOperations(access)) {
    if (access.locked) {
      throw new ApiError(403, "SYSTEM_LOCKED", LICENCE_EXPIRED_MESSAGE);
    }
    throw new ApiError(401, "SESSION_REVOKED", "Your session has ended. Please sign in again.");
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const [{ data: profile }, { data: roleRows }, { data: officerRow }] = await Promise.all([
    supabaseAdmin.from("profiles").select("status").eq("id", userId).maybeSingle(),
    supabaseAdmin.from("user_roles").select("role").eq("user_id", userId),
    supabaseAdmin.from("officers").select("id, status").eq("user_id", userId).maybeSingle(),
  ]);

  if (profile?.status && profile.status !== "active") {
    throw new ApiError(403, "UNAUTHORIZED", "User account is disabled");
  }
  if (officerRow && officerRow.status !== "active") {
    throw new ApiError(403, "UNAUTHORIZED", "Officer account is disabled");
  }

  const roles = (roleRows ?? []).map((r) => r.role);
  if (roles.length === 0) {
    throw new ApiError(403, "UNAUTHORIZED", "No role assigned to account");
  }

  return {
    userId,
    token,
    userClient,
    roles,
    officerId: officerRow?.id ?? null,
    access,
    correlationId,
  };
}

export async function withApiHandler(
  request: Request,
  handler: (correlationId: string) => Promise<Response>,
): Promise<Response> {
  const correlationId = request.headers.get("x-correlation-id") || generateCorrelationId();
  try {
    return await handler(correlationId);
  } catch (err) {
    return jsonError(err, correlationId);
  }
}
