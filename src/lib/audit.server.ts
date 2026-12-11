import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";

const SENSITIVE_KEY_RE = /(password|token|secret|authorization|apikey|api_key|service_role)/i;

export function generateCorrelationId(): string {
  return randomUUID();
}

export function sanitizeAuditPayload(value: unknown): Json | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditPayload(item)) as Json;
  }
  if (typeof value === "object") {
    const out: Record<string, Json | undefined> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeAuditPayload(v);
      }
    }
    return out;
  }
  return String(value);
}

export function extractRequestMeta(request?: Request | null): {
  ip_address: string | null;
  browser: string | null;
  device: string | null;
} {
  if (!request) return { ip_address: null, browser: null, device: null };
  const forwarded = request.headers.get("x-forwarded-for");
  const realIp = request.headers.get("x-real-ip") ?? request.headers.get("cf-connecting-ip");
  const ip = forwarded ? forwarded.split(",")[0].trim() : realIp?.trim() || null;
  const ua = request.headers.get("user-agent")?.slice(0, 240) || null;
  const deviceHeader = request.headers.get("x-device-id")?.slice(0, 80) || null;
  return { ip_address: ip, browser: ua, device: deviceHeader };
}

export interface AuditLogInput {
  userId: string | null;
  userName?: string | null;
  role?: string | null;
  action: string;
  tableName?: string | null;
  recordId?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  reason?: string | null;
  correlationId?: string | null;
  request?: Request | null;
}

export async function recordAuditLog(
  adminClient: SupabaseClient<Database>,
  input: AuditLogInput,
): Promise<void> {
  const meta = extractRequestMeta(input.request);
  const correlationId = input.correlationId ?? generateCorrelationId();

  let userName = input.userName ?? null;
  let role = input.role ?? null;

  if (input.userId && (!userName || !role)) {
    const [{ data: profile }, { data: roles }] = await Promise.all([
      adminClient.from("profiles").select("username, full_name").eq("id", input.userId).maybeSingle(),
      adminClient.from("user_roles").select("role").eq("user_id", input.userId),
    ]);
    if (!userName && profile) {
      userName = profile.username || profile.full_name || null;
    }
    if (!role && roles && roles.length > 0) {
      role = roles.map((r) => r.role).join(",");
    }
  }

  const payload = {
    user_id: input.userId,
    user_name: userName,
    role,
    action: input.action,
    table_name: input.tableName ?? null,
    record_id: input.recordId ?? null,
    old_value: sanitizeAuditPayload(input.oldValue),
    new_value: sanitizeAuditPayload(input.newValue),
    ip_address: meta.ip_address,
    browser: meta.browser,
    device: meta.device,
    correlation_id: correlationId,
    reason: input.reason ?? null,
  };

  const { error } = await adminClient.from("audit_logs").insert([payload as never]);
  if (error) {
    console.error("[Audit] Failed to persist audit log:", error.message);
  }
}
