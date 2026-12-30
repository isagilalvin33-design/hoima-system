import { createHash, randomInt } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";
import {
  ApiError,
  authenticateApiRequest,
  jsonOk,
  mapErrorToApiError,
  parseJsonBody,
  withApiHandler,
  type ApiErrorCode,
  type ApiAuthContext,
} from "./api-auth.server";
import { recordAuditLog } from "./audit.server";
import { checkRateLimit, clientIpKey } from "./rate-limit.server";
import {
  ALLOWED_TAX_TYPES,
  calculateInvoiceTotal,
  defaultDueDateIso,
  normalizePaymentMethod,
  toUgxUnits,
} from "./money";
import { toDeviceDto, toInvoiceDto, toPaymentDto, type DeviceDto } from "./mobile-dtos";
import { systemAccessSchema, canUseOperations } from "./system-access";
import { LICENCE_EXPIRED_MESSAGE } from "./licence";
import { OPENAPI_SPEC } from "./openapi";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./supabase-config";

function getAnonClient() {
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new ApiError(500, "INTERNAL_ERROR", "Server configuration incomplete");
  return createClient<Database>(url, key, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}

function assertStaffOperational(ctx: ApiAuthContext) {
  const allowed = ctx.roles.some((r) =>
    ["super_admin", "administrator", "supervisor", "revenue_officer"].includes(r),
  );
  if (!allowed) {
    throw new ApiError(403, "UNAUTHORIZED", "Role is not authorized for operational access");
  }
}

const LoginSchema = z.object({
  username: z.string().trim().min(1).optional(),
  email: z.string().trim().min(1).optional(),
  identifier: z.string().trim().min(1).optional(),
  password: z.string().min(1),
});

export async function handleApiHealth(request: Request): Promise<Response> {
  return withApiHandler(request, async (correlationId) =>
    jsonOk({ ok: true, service: "hoima-revenue-api", version: "1.2.5", timestamp: new Date().toISOString() }, 200, correlationId),
  );
}

export async function handleApiOpenApi(request: Request): Promise<Response> {
  return withApiHandler(request, async (correlationId) => jsonOk(OPENAPI_SPEC, 200, correlationId));
}

export async function handleApiLogin(request: Request): Promise<Response> {
  return withApiHandler(request, async (correlationId) => {
    const body = LoginSchema.parse(await parseJsonBody(request));
    const rawId = (body.identifier ?? body.username ?? body.email ?? "").trim();
    if (!rawId) throw new ApiError(422, "VALIDATION_ERROR", "Username or email is required");

    const email = rawId.includes("@") ? rawId.toLowerCase() : `${rawId.toLowerCase()}@hoima.gov`;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const ip = clientIpKey(request);
    const allowedIp = await checkRateLimit(supabaseAdmin, `login:ip:${ip}`, 20, 60);
    const allowedUser = await checkRateLimit(supabaseAdmin, `login:user:${email}`, 10, 60);
    if (!allowedIp || !allowedUser) {
      await recordAuditLog(supabaseAdmin, {
        userId: null,
        userName: email,
        action: "login_rate_limited",
        correlationId,
        request,
      });
      throw new ApiError(429, "RATE_LIMITED", "Too many login attempts. Please wait before trying again.");
    }

    const anon = getAnonClient();
    const { data: authData, error: authErr } = await anon.auth.signInWithPassword({
      email,
      password: body.password,
    });

    if (authErr || !authData.session || !authData.user) {
      await recordAuditLog(supabaseAdmin, {
        userId: null,
        userName: email,
        action: "login_failed",
        correlationId,
        request,
        reason: authErr?.message ?? "Invalid credentials",
      });
      // Check if system is locked so mobile receives accurate machine-readable code
      const { data: ctrl } = await supabaseAdmin.from("system_control").select("locked").eq("id", true).maybeSingle();
      if (ctrl?.locked) {
        throw new ApiError(403, "SYSTEM_LOCKED", LICENCE_EXPIRED_MESSAGE);
      }
      throw new ApiError(401, "UNAUTHENTICATED", "Invalid username or password");
    }

    const userId = authData.user.id;
    const userClient = createClient<Database>(
      process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? SUPABASE_URL,
      process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? SUPABASE_PUBLISHABLE_KEY,
      {
        global: { headers: { Authorization: `Bearer ${authData.session.access_token}` } },
        auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
      },
    );

    const [{ data: accessRaw }, { data: profile }, { data: roleRows }, { data: officer }] = await Promise.all([
      userClient.rpc("get_system_access" as never),
      supabaseAdmin.from("profiles").select("id, full_name, username, phone, division, status").eq("id", userId).maybeSingle(),
      supabaseAdmin.from("user_roles").select("role").eq("user_id", userId),
      supabaseAdmin.from("officers").select("id, employee_id, full_name, division, collection_area, status, handover_deadline").eq("user_id", userId).maybeSingle(),
    ]);

    const access = systemAccessSchema.parse(accessRaw);
    if (!access.allowed && !access.can_manage) {
      throw new ApiError(403, access.locked ? "SYSTEM_LOCKED" : "SESSION_REVOKED", access.locked ? LICENCE_EXPIRED_MESSAGE : "Session not permitted");
    }
    if ((profile?.status && profile.status !== "active") || (officer && officer.status !== "active")) {
      throw new ApiError(403, "UNAUTHORIZED", "Account is disabled");
    }

    await supabaseAdmin.from("profiles").update({ last_login: new Date().toISOString() }).eq("id", userId);
    await recordAuditLog(supabaseAdmin, {
      userId,
      action: "mobile_login",
      tableName: "profiles",
      recordId: userId,
      correlationId,
      request,
    });

    return jsonOk(
      {
        access_token: authData.session.access_token,
        refresh_token: authData.session.refresh_token,
        expires_at: authData.session.expires_at ?? null,
        token_type: "bearer",
        user: {
          id: userId,
          email: authData.user.email ?? email,
          username: profile?.username ?? rawId.toLowerCase(),
          full_name: profile?.full_name ?? officer?.full_name ?? rawId,
          roles: (roleRows ?? []).map((r) => r.role),
        },
        officer: officer ?? null,
        system_access: access,
      },
      200,
      correlationId,
    );
  });
}

export async function handleApiRefresh(request: Request): Promise<Response> {
  return withApiHandler(request, async (correlationId) => {
    const body = z.object({ refresh_token: z.string().min(1) }).parse(await parseJsonBody(request));
    const anon = getAnonClient();
    const { data, error } = await anon.auth.refreshSession({ refresh_token: body.refresh_token });
    if (error || !data.session || !data.user) {
      throw new ApiError(401, "SESSION_REVOKED", "Unable to refresh session");
    }

    const userClient = createClient<Database>(
      process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? SUPABASE_URL,
      process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? SUPABASE_PUBLISHABLE_KEY,
      {
        global: { headers: { Authorization: `Bearer ${data.session.access_token}` } },
        auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
      },
    );
    const { data: accessRaw, error: accErr } = await userClient.rpc("get_system_access" as never);
    if (accErr) throw new ApiError(500, "INTERNAL_ERROR", "Unable to verify system access");
    const access = systemAccessSchema.parse(accessRaw);

    if (!canUseOperations(access) && !access.can_manage) {
      throw new ApiError(
        access.locked ? 403 : 401,
        access.locked ? "SYSTEM_LOCKED" : "SESSION_REVOKED",
        access.locked ? LICENCE_EXPIRED_MESSAGE : "Your session has ended. Please sign in again.",
      );
    }

    return jsonOk(
      {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_at: data.session.expires_at ?? null,
        token_type: "bearer",
        system_access: access,
      },
      200,
      correlationId,
    );
  });
}

export async function handleApiLogout(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request, { requireOperationalAccess: false });
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await ctx.userClient.auth.signOut({ scope: "local" }).catch(() => {});
    await recordAuditLog(supabaseAdmin, {
      userId: ctx.userId,
      action: "mobile_logout",
      correlationId: ctx.correlationId,
      request,
    });
    return jsonOk({ ok: true }, 200, ctx.correlationId);
  });
}

export async function handleApiSystemAccess(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request, { requireOperationalAccess: false });
    return jsonOk(ctx.access, 200, ctx.correlationId);
  });
}

export async function handleApiBootstrap(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const deviceIdParam = new URL(request.url).searchParams.get("device_id");
    if (deviceIdParam && !z.string().uuid().safeParse(deviceIdParam).success) {
      throw new ApiError(422, "VALIDATION_ERROR", "device_id must be a UUID");
    }

    const [{ data: officer }, deviceRes, { data: businesses }, { data: invoices }, { data: payments }] = await Promise.all([
      ctx.officerId
        ? supabaseAdmin.from("officers").select("*").eq("id", ctx.officerId).maybeSingle()
        : Promise.resolve({ data: null }),
      deviceIdParam
        ? ctx.userClient.from("pos_devices").select("*").eq("id", deviceIdParam).maybeSingle()
        : ctx.officerId
          ? ctx.userClient.from("pos_devices").select("*").eq("assigned_officer_id", ctx.officerId).order("created_at", { ascending: false }).limit(1).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ctx.userClient.from("businesses").select("id, business_name, tin, owner_name, phone, division, category, status").eq("status", "active").order("business_name").limit(500),
      ctx.userClient.from("invoices").select("*, businesses(business_name)").is("deleted_at", null).order("created_at", { ascending: false }).limit(200),
      ctx.userClient.from("payments").select("*").is("deleted_at", null).order("paid_at", { ascending: false }).limit(200),
    ]);

    if (deviceRes.error) {
      throw new ApiError(500, "INTERNAL_ERROR", "Unable to load the assigned device");
    }
    if (deviceIdParam && !deviceRes.data) {
      throw new ApiError(403, "DEVICE_ASSIGNMENT_MISMATCH", "This device is not assigned to the logged-in officer");
    }
    if (deviceRes.data && (deviceRes.data.status !== "active" || !toDeviceDto(deviceRes.data).approved_at)) {
      throw new ApiError(403, "DEVICE_NOT_APPROVED", "Device is not approved");
    }
    if (deviceRes.data?.locked) {
      throw new ApiError(403, "DEVICE_LOCKED", "POS device is locked");
    }

    return jsonOk(
      {
        system_access: ctx.access,
        roles: ctx.roles,
        officer: officer ?? null,
        device: deviceRes.data ? toDeviceDto(deviceRes.data) : null,
        businesses: businesses ?? [],
        invoices: (invoices ?? []).map((inv) => toInvoiceDto(inv)),
        payments: (payments ?? []).map((p) => toPaymentDto(p)),
      },
      200,
      ctx.correlationId,
    );
  });
}

const PairRequestSchema = z.object({
  device_type: z.enum(["android_pos", "mobile_phone"]).default("android_pos"),
  imei: z.string().trim().max(64).optional().nullable(),
  model: z.string().trim().max(120).optional().nullable(),
  manufacturer: z.string().trim().max(120).optional().nullable(),
  android_version: z.string().trim().max(32).optional().nullable(),
});

export async function handleApiPairRequest(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const allowed = await checkRateLimit(supabaseAdmin, `pair_req:${ctx.userId}`, 10, 300);
    if (!allowed) {
      throw new ApiError(429, "RATE_LIMITED", "Too many pairing code requests");
    }

    const body = PairRequestSchema.parse(await parseJsonBody(request));
    const code = String(randomInt(100000, 1000000));
    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

    const { data, error } = await supabaseAdmin
      .from("device_pairing_codes")
      .insert([{
        code,
        device_type: body.device_type,
        imei: body.imei || null,
        model: body.model || null,
        manufacturer: body.manufacturer || null,
        android_version: body.android_version || null,
        requested_by_user_id: ctx.userId,
        requested_by_officer_id: ctx.officerId,
        expires_at: expiresAt,
        status: "pending",
      }])
      .select("id, code, status, expires_at, created_at")
      .single();

    if (error) throw new ApiError(500, "INTERNAL_ERROR", error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: ctx.userId,
      action: "request_device_pairing",
      tableName: "device_pairing_codes",
      recordId: data.id,
      correlationId: ctx.correlationId,
      request,
      newValue: { device_type: body.device_type, model: body.model ?? null },
    });

    return jsonOk(data, 201, ctx.correlationId);
  });
}

export async function handleApiPairStatus(request: Request): Promise<Response> {
  return withApiHandler(request, async (correlationId) => {
    const code = new URL(request.url).searchParams.get("code")?.trim() ?? "";
    if (code.length < 4 || code.length > 16) {
      throw new ApiError(422, "VALIDATION_ERROR", "Valid pairing code is required");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ip = clientIpKey(request);
    if (!(await checkRateLimit(supabaseAdmin, `pair_status:${ip}`, 60, 60))) {
      throw new ApiError(429, "RATE_LIMITED", "Too many pairing status requests");
    }

<<<<<<< HEAD
    // Read with the service client: the anonymous RPC is refused on some migration
    // states, which left the phone stuck on the pairing screen after approval.
    const { data: ctrl, error: ctrlError } = await supabaseAdmin
      .from("system_control")
      .select("locked")
      .eq("id", true)
      .maybeSingle();
    if (ctrlError) throw new ApiError(500, "INTERNAL_ERROR", "Unable to check system status");
    if (ctrl?.locked) throw new ApiError(403, "SYSTEM_LOCKED", LICENCE_EXPIRED_MESSAGE);

    const { data: row, error } = await supabaseAdmin
      .from("device_pairing_codes")
      .select("status, approved_device_id, expires_at")
      .eq("code", code)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new ApiError(500, "INTERNAL_ERROR", "Unable to read the pairing code");
    if (!row) throw new ApiError(404, "NOT_FOUND", "Pairing code not found");

    let serialNumber: string | null = null;
    if (row.approved_device_id) {
      const { data: dev } = await supabaseAdmin
        .from("pos_devices")
        .select("serial_number")
        .eq("id", row.approved_device_id)
        .maybeSingle();
      serialNumber = dev?.serial_number ?? null;
    }
    return jsonOk({ ...row, serial_number: serialNumber }, 200, correlationId);
=======
    const anon = getAnonClient();
    const { data, error } = await anon.rpc("check_pairing_status", { p_code: code });
    if (error) throw new ApiError(403, "SYSTEM_LOCKED", error.message);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new ApiError(404, "NOT_FOUND", "Pairing code not found");
    return jsonOk(row, 200, correlationId);
>>>>>>> 1d74da5e38e0815dd014cda0af37aedc4dcf4698
  });
}

const HeartbeatSchema = z.object({
  device_id: z.string().uuid(),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  accuracy: z.number().nonnegative().max(100_000).optional().nullable(),
  location_time: z.string().datetime().optional().nullable(),
  battery_level: z.number().int().min(0).max(100).optional().nullable(),
  network_strength: z.string().trim().max(40).optional().nullable(),
  app_version: z.string().trim().max(40).optional().nullable(),
  sync_status: z.enum(["idle", "syncing", "synced", "pending", "failed"]).optional().nullable(),
});

export async function handleApiHeartbeat(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);

    const rawText = await request.text();
    if (rawText.length > 16 * 1024) {
        throw new ApiError(413, "VALIDATION_ERROR", "Heartbeat payload too large");
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Malformed JSON request body");
    }
    const body = HeartbeatSchema.parse(parsedJson);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: dev, error } = await (supabaseAdmin.rpc as Function)("device_heartbeat_atomic", {
      p_caller: ctx.userId,
      p_device_id: body.device_id,
      p_latitude: body.latitude ?? null,
      p_longitude: body.longitude ?? null,
      p_accuracy: body.accuracy ?? null,
      p_location_time: body.location_time ?? null,
      p_battery_level: body.battery_level ?? null,
      p_network_strength: body.network_strength ?? null,
      p_app_version: body.app_version ?? null,
      p_sync_status: body.sync_status ?? null,
    });
    if (error) throw mapErrorToApiError(new Error(error.message));
    return jsonOk({ device: toDeviceDto(dev), server_time: new Date().toISOString() }, 200, ctx.correlationId);
  });
}

const CreateBusinessSchema = z.object({
  business_name: z.string().trim().min(1),
  owner_name: z.string().trim().optional().nullable(),
  tin: z.string().trim().optional().nullable(),
  phone: z.string().trim().optional().nullable(),
  email: z.string().trim().email().optional().nullable(),
  physical_address: z.string().trim().optional().nullable(),
  division: z.string().trim().optional().nullable(),
  category: z.string().trim().optional().nullable(),
  gps_lat: z.number().min(-90).max(90).optional().nullable(),
  gps_lng: z.number().min(-180).max(180).optional().nullable(),
  device_id: z.string().uuid().optional().nullable(),
  client_ref: z.string().trim().min(1).max(128).optional().nullable(),
  idempotency_key: z.string().trim().min(1).max(128).optional().nullable(),
});

function getTaxpayerRequestHash(body: z.infer<typeof CreateBusinessSchema>): string {
  const taxpayer = {
    business_name: body.business_name,
    owner_name: body.owner_name ?? null,
    tin: body.tin ?? null,
    phone: body.phone ?? null,
    email: body.email ?? null,
    physical_address: body.physical_address ?? null,
    division: body.division ?? null,
    category: body.category ?? null,
    gps_lat: body.gps_lat ?? null,
    gps_lng: body.gps_lng ?? null,
  };
  return createHash("sha256").update(JSON.stringify(taxpayer)).digest("hex");
}

function getOfflineIdempotencyKey(
  explicitKey: string | null | undefined,
  clientRef: string | null | undefined,
  request: Request,
  payload: unknown,
  allowHeader = true,
): string {
  const headerKey = allowHeader ? request.headers.get("idempotency-key")?.trim() : undefined;
  const requestedKey = explicitKey ?? clientRef ?? headerKey;
  const key = requestedKey || `payload:${createHash("sha256").update(JSON.stringify(payload)).digest("hex")}`;
  if (key.length > 128) {
    throw new ApiError(422, "VALIDATION_ERROR", "Idempotency key must be at most 128 characters");
  }
  return key;
}

function scopeDatabaseIdempotencyKey(userId: string, key: string): string {
  return `mobile:${createHash("sha256").update(`${userId}:${key}`).digest("hex")}`;
}

async function createTaxpayerCore(
  ctx: ApiAuthContext,
  rawBody: unknown,
  request: Request,
  deviceIdOverride?: string | null,
  allowHeaderIdempotencyKey = true,
) {
  const body = CreateBusinessSchema.parse(rawBody);
  const fields = {
    business_name: body.business_name,
    owner_name: body.owner_name ?? null,
    tin: body.tin ?? null,
    phone: body.phone ?? null,
    email: body.email ?? null,
    physical_address: body.physical_address ?? null,
    division: body.division ?? null,
    category: body.category ?? null,
    gps_lat: body.gps_lat ?? null,
    gps_lng: body.gps_lng ?? null,
  };
  const requestHash = getTaxpayerRequestHash(body);
  const idempotencyKey = getOfflineIdempotencyKey(
    body.idempotency_key,
    body.client_ref,
    request,
    fields,
    allowHeaderIdempotencyKey,
  );
  if (idempotencyKey.length > 128) {
    throw new ApiError(422, "VALIDATION_ERROR", "Taxpayer idempotency key must be at most 128 characters");
  }
  const deviceId = deviceIdOverride ?? body.device_id ?? null;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: businessId, error: createError } = await (supabaseAdmin.rpc as Function)(
    "create_mobile_taxpayer_idempotent",
    {
      p_caller: ctx.userId,
      p_idempotency_key: idempotencyKey,
      p_request_hash: requestHash,
      p_business_name: fields.business_name,
      p_owner_name: fields.owner_name,
      p_tin: fields.tin,
      p_phone: fields.phone,
      p_email: fields.email,
      p_physical_address: fields.physical_address,
      p_division: fields.division,
      p_category: fields.category,
      p_gps_lat: fields.gps_lat,
      p_gps_lng: fields.gps_lng,
      p_device_id: deviceId,
      p_correlation_id: ctx.correlationId,
    },
  );
  if (createError) {
    const message = createError.message;
    if (message.includes("businesses_tin_key")) {
      throw new ApiError(409, "CONFLICT", "A taxpayer with this TIN already exists");
    }
    if (message.toLowerCase().includes("idempotency key was reused")) {
      throw new ApiError(409, "CONFLICT", "Idempotency key was reused with a different taxpayer payload");
    }
    throw mapErrorToApiError(new Error(message));
  }

  const { data, error } = await supabaseAdmin
    .from("businesses")
    .select("*")
    .eq("id", businessId)
    .single();
  if (error || !data) {
    throw new ApiError(500, "INTERNAL_ERROR", "Unable to load the synchronized taxpayer");
  }
  return data;
}

export async function handleApiBusinesses(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);

    if (request.method === "GET") {
      const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
      let query = ctx.userClient
        .from("businesses")
        .select("*")
        .order("business_name", { ascending: true })
        .limit(200);
      if (q) {
        query = query.or(`business_name.ilike.%${q}%,tin.ilike.%${q}%,phone.ilike.%${q}%`);
      }
      const { data, error } = await query;
      if (error) throw new ApiError(500, "INTERNAL_ERROR", error.message);
      return jsonOk({ items: data ?? [] }, 200, ctx.correlationId);
    }

    const data = await createTaxpayerCore(ctx, await parseJsonBody(request), request);
    return jsonOk(data, 201, ctx.correlationId);
  });
}

const IssueInvoiceSchema = z.object({
  business_id: z.string().uuid(),
  tax_type: z.string().trim().min(1),
  base_amount: z.number().int().positive().optional(),
  amount: z.number().int().positive().optional(),
  penalty: z.number().int().nonnegative().default(0),
  discount: z.number().int().nonnegative().default(0),
  due_date: z.string().optional().nullable(),
  financial_year: z.string().trim().optional().nullable(),
  assessment_number: z.string().trim().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  device_id: z.string().uuid().optional().nullable(),
  idempotency_key: z.string().trim().min(1).max(128).optional().nullable(),
});

async function issueInvoiceCore(ctx: ApiAuthContext, rawBody: unknown, request: Request) {
  const body = IssueInvoiceSchema.parse(rawBody);
  const amount = body.base_amount ?? body.amount;
  if (!amount || amount <= 0) {
    throw new ApiError(422, "VALIDATION_ERROR", "Invoice amount must be greater than zero");
  }
  if (!ALLOWED_TAX_TYPES.includes(body.tax_type as (typeof ALLOWED_TAX_TYPES)[number])) {
    throw new ApiError(422, "VALIDATION_ERROR", `Unauthorized tax type: ${body.tax_type}`);
  }
  calculateInvoiceTotal({ amount, penalty: body.penalty, discount: body.discount });

  const idempotencyKey =
    body.idempotency_key ?? request.headers.get("idempotency-key")?.trim() ?? null;
  const dueIso = body.due_date ? new Date(body.due_date).toISOString() : defaultDueDateIso();

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: inv, error } = await (supabaseAdmin.rpc as Function)("issue_invoice_v2", {
    p_caller: ctx.userId,
    p_business_id: body.business_id,
    p_tax_type: body.tax_type,
    p_amount: toUgxUnits(amount),
    p_penalty: toUgxUnits(body.penalty),
    p_discount: toUgxUnits(body.discount),
    p_due_date: dueIso,
    p_financial_year: body.financial_year ?? null,
    p_notes: body.notes ?? null,
    p_assessment_number: body.assessment_number ?? null,
    p_device_id: body.device_id ?? null,
    p_idempotency_key: idempotencyKey,
    p_correlation_id: ctx.correlationId,
  });
  if (error) throw mapErrorToApiError(new Error(error.message));

  const { data: biz } = await supabaseAdmin
    .from("businesses")
    .select("business_name")
    .eq("id", inv.business_id)
    .maybeSingle();

  return toInvoiceDto(inv, biz?.business_name ?? null);
}

export async function handleApiInvoices(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);

    if (request.method === "GET") {
      const url = new URL(request.url);
      const status = url.searchParams.get("status");
      const businessId = url.searchParams.get("business_id");
      let q = ctx.userClient
        .from("invoices")
        .select("*, businesses(business_name)")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(200);
      if (status) q = q.eq("status", status);
      if (businessId) q = q.eq("business_id", businessId);
      const { data, error } = await q;
      if (error) throw new ApiError(500, "INTERNAL_ERROR", error.message);
      return jsonOk({ items: (data ?? []).map((row) => toInvoiceDto(row)) }, 200, ctx.correlationId);
    }

    const dto = await issueInvoiceCore(ctx, await parseJsonBody(request), request);
    return jsonOk(dto, 201, ctx.correlationId);
  });
}

const RecordPaymentSchema = z.object({
  invoice_id: z.string().uuid().optional().nullable(),
  business_id: z.string().uuid().optional().nullable(),
  device_id: z.string().uuid().optional().nullable(),
  amount: z.number().int().positive(),
  payment_method: z.string().trim().min(1),
  reference_number: z.string().trim().max(128).optional().nullable(),
  receipt_number: z.string().trim().max(64).optional().nullable(),
  gps_lat: z.number().min(-90).max(90).optional().nullable(),
  gps_lng: z.number().min(-180).max(180).optional().nullable(),
  paid_at: z.string().datetime().optional().nullable(),
  idempotency_key: z.string().trim().min(1).max(128).optional().nullable(),
});

async function recordPaymentCore(ctx: ApiAuthContext, rawBody: unknown, request: Request) {
  const body = RecordPaymentSchema.parse(rawBody);
  const method = normalizePaymentMethod(body.payment_method);
  const amount = toUgxUnits(body.amount);
  if (amount <= 0) {
    throw new ApiError(422, "VALIDATION_ERROR", "Payment amount must be greater than zero");
  }

  const idempotencyKey =
    body.idempotency_key ?? request.headers.get("idempotency-key")?.trim() ?? null;

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: payment, error } = await (supabaseAdmin.rpc as Function)("record_payment_v2", {
    p_caller: ctx.userId,
    p_amount: amount,
    p_payment_method: method,
    p_invoice_id: body.invoice_id ?? null,
    p_business_id: body.business_id ?? null,
    p_device_id: body.device_id ?? null,
    p_reference_number: body.reference_number ?? null,
    p_receipt_number: body.receipt_number ?? null,
    p_gps_lat: body.gps_lat ?? null,
    p_gps_lng: body.gps_lng ?? null,
    p_paid_at: body.paid_at ?? null,
    p_idempotency_key: idempotencyKey,
    p_correlation_id: ctx.correlationId,
  });
  if (error) throw mapErrorToApiError(new Error(error.message));

  let invoiceDto = null;
  if (payment.invoice_id) {
    const { data: inv } = await supabaseAdmin
      .from("invoices")
      .select("*, businesses(business_name)")
      .eq("id", payment.invoice_id)
      .maybeSingle();
    if (inv) invoiceDto = toInvoiceDto(inv);
  }

  let deviceCashBalance: number | null = null;
  if (payment.device_id) {
    const { data: dev } = await supabaseAdmin
      .from("pos_devices")
      .select("cash_balance")
      .eq("id", payment.device_id)
      .maybeSingle();
    deviceCashBalance = dev ? toUgxUnits(dev.cash_balance) : null;
  }

  return {
    payment: toPaymentDto(payment),
    invoice: invoiceDto,
    device_cash_balance: deviceCashBalance,
  };
}

export async function handleApiPayments(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);

    if (request.method === "GET") {
      const offset = Math.max(Math.floor(Number(new URL(request.url).searchParams.get("offset")) || 0), 0);
      const { data, error } = await ctx.userClient
        .from("payments")
        .select("*")
        .is("deleted_at", null)
        .order("paid_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + 199);
      if (error) throw new ApiError(500, "INTERNAL_ERROR", error.message);
      return jsonOk({ items: (data ?? []).map((p) => toPaymentDto(p)) }, 200, ctx.correlationId);
    }

    const result = await recordPaymentCore(ctx, await parseJsonBody(request), request);
    return jsonOk(result, 201, ctx.correlationId);
  });
}

const BankTransferApiSchema = z.object({
  invoice_id: z.string().uuid().optional().nullable(),
  business_id: z.string().uuid().optional().nullable(),
  device_id: z.string().uuid().optional().nullable(),
  bank_name: z.string().trim().min(1),
  bank_code: z.string().trim().optional().nullable(),
  account_name: z.string().trim().optional().nullable(),
  account_number: z.string().trim().optional().nullable(),
  transaction_reference: z.string().trim().min(1),
  amount: z.number().int().positive(),
  proof_document_url: z.string().trim().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  client_ref: z.string().trim().min(1).max(128).optional().nullable(),
  idempotency_key: z.string().trim().min(1).max(128).optional().nullable(),
});

function getBankTransferRequestHash(body: z.infer<typeof BankTransferApiSchema>): string {
  const request = {
    invoice_id: body.invoice_id ?? null,
    business_id: body.business_id ?? null,
    bank_name: body.bank_name,
    bank_code: body.bank_code ?? null,
    account_name: body.account_name ?? null,
    account_number: body.account_number ?? null,
    transaction_reference: body.transaction_reference,
    amount: body.amount,
    proof_document_url: body.proof_document_url ?? null,
    notes: body.notes ?? null,
  };
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}

export async function handleApiBankTransfers(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);
    const body = BankTransferApiSchema.parse(await parseJsonBody(request));
    const requestHash = getBankTransferRequestHash(body);
    const idempotencyKey = getOfflineIdempotencyKey(
      body.idempotency_key,
      body.client_ref,
      request,
      requestHash,
    );
    if (idempotencyKey.length > 128) {
      throw new ApiError(422, "VALIDATION_ERROR", "Bank transfer idempotency key must be at most 128 characters");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data, error } = await (supabaseAdmin.rpc as Function)("submit_bank_transfer_mobile_atomic", {
      p_caller: ctx.userId,
      p_bank_name: body.bank_name,
      p_amount: toUgxUnits(body.amount),
      p_transaction_reference: body.transaction_reference,
      p_invoice_id: body.invoice_id ?? null,
      p_business_id: body.business_id ?? null,
      p_account_name: body.account_name || "—",
      p_account_number: body.account_number || "—",
      p_bank_code: body.bank_code ?? null,
      p_proof_document_url: body.proof_document_url ?? null,
      p_notes: body.notes ?? null,
      p_auto_confirm: false,
      p_correlation_id: ctx.correlationId,
      p_device_id: body.device_id ?? null,
      p_idempotency_key: idempotencyKey,
      p_request_hash: requestHash,
    });
    if (error) throw mapErrorToApiError(new Error(error.message));
    return jsonOk(data, 201, ctx.correlationId);
  });
}

const HandoverApiSchema = z.object({
  device_id: z.string().uuid(),
  actual_amount: z.number().int().nonnegative(),
  notes: z.string().trim().max(500).optional().nullable(),
});

/** Officer declares cash in hand; an administrator still confirms it on the dashboard. */
export async function handleApiHandovers(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);
    const body = HandoverApiSchema.parse(await parseJsonBody(request));
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: dev, error: devError } = await supabaseAdmin
      .from("pos_devices")
      .select("*")
      .eq("id", body.device_id)
      .maybeSingle();
    if (devError) throw new ApiError(500, "INTERNAL_ERROR", "Unable to load the device");
    if (!dev || !ctx.officerId || dev.assigned_officer_id !== ctx.officerId) {
      throw new ApiError(403, "DEVICE_ASSIGNMENT_MISMATCH", "This device is not assigned to you");
    }
    if (!(dev as { approved_at?: string | null }).approved_at) throw new ApiError(403, "DEVICE_NOT_APPROVED", "Device is not approved");

    // A retry after a lost response returns the handover already waiting.
    const { data: pending, error: pendingError } = await supabaseAdmin
      .from("cash_handovers")
      .select("id, expected_amount, actual_amount, status")
      .eq("device_id", body.device_id)
      .eq("status", "pending")
      .limit(1)
      .maybeSingle();
    if (pendingError) throw new ApiError(500, "INTERNAL_ERROR", "Unable to check handovers");
    if (pending) return jsonOk({ ...pending, already_pending: true }, 200, ctx.correlationId);

    const expected = toUgxUnits(dev.cash_balance);
    if (expected <= 0) throw new ApiError(422, "VALIDATION_ERROR", "There is no cash to hand over");

    const { data, error } = await supabaseAdmin
      .from("cash_handovers")
      .insert([{
        officer_id: ctx.officerId,
        device_id: body.device_id,
        opening_balance: 0,
        collected_amount: expected,
        expected_amount: expected,
        actual_amount: body.actual_amount,
        status: "pending",
        notes: body.notes ?? null,
        settled_before: new Date().toISOString(),
      } as never])
      .select("id, expected_amount, actual_amount, status")
      .single();
    if (error) throw new ApiError(500, "INTERNAL_ERROR", error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: ctx.userId,
      action: "mobile_submit_handover",
      tableName: "cash_handovers",
      recordId: (data as { id: string }).id,
      correlationId: ctx.correlationId,
      request,
      newValue: { expected, actual: body.actual_amount },
    });
    return jsonOk({ ...(data as object), already_pending: false }, 201, ctx.correlationId);
  });
}

const SyncBatchSchema = z.object({
  device_id: z.string().uuid().optional().nullable(),
  taxpayers: z.array(CreateBusinessSchema).default([]),
  invoices: z.array(IssueInvoiceSchema.extend({ client_ref: z.string().trim().min(1).max(128).optional() })).default([]),
  payments: z.array(RecordPaymentSchema.extend({ client_ref: z.string().trim().min(1).max(128).optional() })).default([]),
  bank_transfers: z.array(BankTransferApiSchema).default([]),
});

/**
 * Dependency-ordered offline sync: taxpayers -> invoices -> payments -> bank_transfers.
 * Every operation is idempotent and returns per-item results without dropping failed items.
 */
export async function handleApiSyncBatch(request: Request): Promise<Response> {
  return withApiHandler(request, async () => {
    const ctx = await authenticateApiRequest(request);
    assertStaffOperational(ctx);
    const body = SyncBatchSchema.parse(await parseJsonBody(request));
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let device: DeviceDto | null = null;
    if (body.device_id) {
      const { data: dev, error } = await ctx.userClient
        .from("pos_devices")
        .select("*")
        .eq("id", body.device_id)
        .maybeSingle();
      if (error) {
        throw new ApiError(500, "INTERNAL_ERROR", "Unable to load the assigned device");
      }
      if (!dev) {
        throw new ApiError(403, "DEVICE_ASSIGNMENT_MISMATCH", "This device is not assigned to the logged-in officer");
      }
      if (dev.status !== "active" || !toDeviceDto(dev).approved_at) {
        throw new ApiError(403, "DEVICE_NOT_APPROVED", "Device is not approved");
      }
      if (dev.locked) {
        throw new ApiError(403, "DEVICE_LOCKED", "POS device is locked");
      }
      device = toDeviceDto(dev);
    }

    const results: {
      taxpayers: Array<{ client_ref?: string | null; ok: boolean; id?: string; error?: string; code?: ApiErrorCode }>;
      invoices: Array<{ client_ref?: string; ok: boolean; data?: unknown; error?: string; code?: ApiErrorCode }>;
      payments: Array<{ client_ref?: string; ok: boolean; data?: unknown; error?: string; code?: ApiErrorCode }>;
      bank_transfers: Array<{ client_ref?: string | null; ok: boolean; data?: unknown; error?: string; code?: ApiErrorCode }>;
    } = { taxpayers: [], invoices: [], payments: [], bank_transfers: [] };

    for (const item of body.taxpayers) {
      try {
        const data = await createTaxpayerCore(
          ctx,
          item,
          request,
          item.device_id ?? body.device_id ?? null,
          false,
        );
        results.taxpayers.push({ client_ref: item.client_ref, ok: true, id: data.id });
      } catch (err) {
        results.taxpayers.push({
          client_ref: item.client_ref,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          code: mapErrorToApiError(err).code,
        });
      }
    }

    for (const item of body.invoices) {
      try {
        const idempotencyKey = scopeDatabaseIdempotencyKey(
          ctx.userId,
          getOfflineIdempotencyKey(item.idempotency_key, item.client_ref, request, item, false),
        );
        const dto = await issueInvoiceCore(
          ctx,
          {
            ...item,
            device_id: item.device_id ?? body.device_id ?? null,
            idempotency_key: idempotencyKey,
          },
          request,
        );
        results.invoices.push({ client_ref: item.client_ref, ok: true, data: dto });
      } catch (err) {
        results.invoices.push({
          client_ref: item.client_ref,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          code: mapErrorToApiError(err).code,
        });
      }
    }

    for (const item of body.payments) {
      try {
        const idempotencyKey = scopeDatabaseIdempotencyKey(
          ctx.userId,
          getOfflineIdempotencyKey(item.idempotency_key, item.client_ref, request, item, false),
        );
        const res = await recordPaymentCore(
          ctx,
          {
            ...item,
            device_id: item.device_id ?? body.device_id ?? null,
            idempotency_key: idempotencyKey,
          },
          request,
        );
        results.payments.push({ client_ref: item.client_ref, ok: true, data: res });
      } catch (err) {
        results.payments.push({
          client_ref: item.client_ref,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          code: mapErrorToApiError(err).code,
        });
      }
    }

    for (const item of body.bank_transfers) {
      try {
        const requestHash = getBankTransferRequestHash(item);
        const idempotencyKey = getOfflineIdempotencyKey(
          item.idempotency_key,
          item.client_ref,
          request,
          requestHash,
          false,
        );
        const { data, error } = await (supabaseAdmin.rpc as Function)("submit_bank_transfer_mobile_atomic", {
          p_caller: ctx.userId,
          p_bank_name: item.bank_name,
          p_amount: toUgxUnits(item.amount),
          p_transaction_reference: item.transaction_reference,
          p_invoice_id: item.invoice_id ?? null,
          p_business_id: item.business_id ?? null,
          p_account_name: item.account_name || "—",
          p_account_number: item.account_number || "—",
          p_bank_code: item.bank_code ?? null,
          p_proof_document_url: item.proof_document_url ?? null,
          p_notes: item.notes ?? null,
          p_auto_confirm: false,
          p_correlation_id: ctx.correlationId,
          p_device_id: item.device_id ?? body.device_id ?? null,
          p_idempotency_key: idempotencyKey,
          p_request_hash: requestHash,
        });
        if (error) throw mapErrorToApiError(new Error(error.message));
        results.bank_transfers.push({ client_ref: item.client_ref, ok: true, data });
      } catch (err) {
        results.bank_transfers.push({
          client_ref: item.client_ref,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          code: mapErrorToApiError(err).code,
        });
      }
    }

    return jsonOk(
      {
        synced_at: new Date().toISOString(),
        system_access: ctx.access,
        device,
        results,
      },
      200,
      ctx.correlationId,
    );
  });
}

export async function handleApiVerify(request: Request): Promise<Response> {
  return withApiHandler(request, async (correlationId) => {
    const url = new URL(request.url);
    const kind = url.searchParams.get("kind")?.trim().toLowerCase() ?? "";
    const token = url.searchParams.get("token")?.trim() ?? "";
    if (!["invoice", "receipt"].includes(kind) || !token || token.length > 128) {
      throw new ApiError(422, "VALIDATION_ERROR", "Valid kind and verification token are required");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ip = clientIpKey(request);
    if (!(await checkRateLimit(supabaseAdmin, `verify_api:${ip}`, 30, 60))) {
      throw new ApiError(429, "RATE_LIMITED", "Too many verification requests. Try again shortly.");
    }

    const { data, error } = await (supabaseAdmin.rpc as Function)("verify_public_document", {
      p_kind: kind,
      p_identifier: token,
    });
    if (error) throw new ApiError(500, "INTERNAL_ERROR", "Unable to verify document");
    if ((data as any)?.error === "SYSTEM_LOCKED") {
      throw new ApiError(403, "SYSTEM_LOCKED", LICENCE_EXPIRED_MESSAGE);
    }
    if (!(data as any)?.verified) {
      throw new ApiError(404, "NOT_FOUND", "Document not found");
    }
    return jsonOk(data, 200, correlationId);
  });
}
