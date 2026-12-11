import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsAdmin, assertIsSuperAdmin, assertCanApproveDevices } from "@/lib/admin-auth";
import { recordAuditLog } from "./audit.server";

const ApproveSchema = z.object({
  code: z.string().trim().min(1),
  serial_number: z.string().trim().min(1),
  assigned_officer_id: z.string().uuid().nullable().optional(),
});

export const approveDevicePairing = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => ApproveSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertCanApproveDevices(context.supabase, context.userId);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: deviceId, error } = await supabaseAdmin.rpc("approve_pairing_code_admin" as never, {
      p_caller: context.userId,
      p_code: data.code,
      p_serial_number: data.serial_number,
      p_assigned_officer_id: data.assigned_officer_id ?? null,
    } as never);
    if (error) throw new Error(error.message);
    return { device_id: deviceId as unknown as string };
  });

export const rejectDevicePairing = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => z.object({ pairing_id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertCanApproveDevices(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing, error: readErr } = await supabaseAdmin
      .from("device_pairing_codes")
      .select("id, code, status")
      .eq("id", data.pairing_id)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!existing) throw new Error("Pairing request not found");
    if (existing.status !== "pending") {
      throw new Error(`Pairing request is already ${existing.status}`);
    }

    const { error } = await supabaseAdmin
      .from("device_pairing_codes")
      .update({ status: "rejected" })
      .eq("id", data.pairing_id);
    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "reject_pairing",
      tableName: "device_pairing_codes",
      recordId: data.pairing_id,
      oldValue: { status: existing.status, code: existing.code },
      newValue: { status: "rejected" },
    });

    return { ok: true as const };
  });

const RegisterDeviceSchema = z.object({
  serial_number: z.string().trim().min(1),
  imei: z.string().trim().optional().nullable(),
  model: z.string().trim().optional().nullable(),
  manufacturer: z.string().trim().optional().nullable(),
  android_version: z.string().trim().optional().nullable(),
  sim_number: z.string().trim().optional().nullable(),
  device_type: z.enum(["android_pos", "mobile_phone"]).default("android_pos"),
  assigned_officer_id: z.string().uuid().optional().nullable(),
});

export const registerDevice = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => RegisterDeviceSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const model = data.model?.trim() || (data.device_type === "mobile_phone" ? "Mobile Phone" : "Sunmi V2 Pro");
    const { data: created, error } = await supabaseAdmin
      .from("pos_devices")
      .insert([{
        serial_number: data.serial_number,
        imei: data.imei || null,
        model,
        manufacturer: data.manufacturer || null,
        android_version: data.android_version || null,
        sim_number: data.sim_number || null,
        device_type: data.device_type,
        assigned_officer_id: data.assigned_officer_id ?? null,
        status: "active",
        approved_at: new Date().toISOString(),
        approved_by: context.userId,
      } as never])
      .select("id")
      .single();

    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "register_device",
      tableName: "pos_devices",
      recordId: created.id,
      newValue: { serial_number: data.serial_number, device_type: data.device_type },
    });

    return { ok: true as const, device_id: created.id };
  });

export const assignDeviceOfficer = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) =>
    z.object({
      device_id: z.string().uuid(),
      officer_id: z.string().uuid().nullable(),
    }).parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: prev } = await supabaseAdmin
      .from("pos_devices")
      .select("assigned_officer_id, serial_number")
      .eq("id", data.device_id)
      .maybeSingle();
    if (!prev) throw new Error("Device not found");

    const { error } = await supabaseAdmin
      .from("pos_devices")
      .update({ assigned_officer_id: data.officer_id })
      .eq("id", data.device_id);
    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "assign_device_officer",
      tableName: "pos_devices",
      recordId: data.device_id,
      oldValue: { assigned_officer_id: prev.assigned_officer_id },
      newValue: { assigned_officer_id: data.officer_id, serial_number: prev.serial_number },
    });

    return { ok: true as const };
  });

export const setDeviceLock = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) =>
    z.object({
      device_id: z.string().uuid(),
      locked: z.boolean(),
      reason: z.string().trim().max(500).optional().nullable(),
    }).parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    if (!data.locked) {
      const { error } = await supabaseAdmin.rpc("unlock_device_admin", {
        p_device_id: data.device_id,
      });
      if (error) throw new Error(error.message);
      return { ok: true as const };
    }

    const { data: prev } = await supabaseAdmin
      .from("pos_devices")
      .select("locked, lock_reason")
      .eq("id", data.device_id)
      .maybeSingle();
    if (!prev) throw new Error("Device not found");

    const { error } = await supabaseAdmin
      .from("pos_devices")
      .update({
        locked: true,
        lock_reason: data.reason || null,
        locked_at: new Date().toISOString(),
      })
      .eq("id", data.device_id);
    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "lock_device",
      tableName: "pos_devices",
      recordId: data.device_id,
      reason: data.reason ?? null,
      oldValue: { locked: prev.locked, lock_reason: prev.lock_reason },
      newValue: { locked: true, lock_reason: data.reason ?? null },
    });

    return { ok: true as const };
  });

const UpdateDeviceSchema = z.object({
  device_id: z.string().uuid(),
  serial_number: z.string().trim().min(1).optional(),
  imei: z.string().trim().optional().nullable(),
  model: z.string().trim().optional().nullable(),
  manufacturer: z.string().trim().optional().nullable(),
  android_version: z.string().trim().optional().nullable(),
  sim_number: z.string().trim().optional().nullable(),
  device_type: z.enum(["android_pos", "mobile_phone"]).optional(),
});

export const updateDeviceDetails = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => UpdateDeviceSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const updateData: Record<string, unknown> = {};
    if (data.serial_number !== undefined) updateData.serial_number = data.serial_number;
    if (data.imei !== undefined) updateData.imei = data.imei;
    if (data.model !== undefined) updateData.model = data.model;
    if (data.manufacturer !== undefined) updateData.manufacturer = data.manufacturer;
    if (data.android_version !== undefined) updateData.android_version = data.android_version;
    if (data.sim_number !== undefined) updateData.sim_number = data.sim_number;
    if (data.device_type !== undefined) updateData.device_type = data.device_type;

    const { error } = await supabaseAdmin
      .from("pos_devices")
      .update(updateData as never)
      .eq("id", data.device_id);
    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "update_device",
      tableName: "pos_devices",
      recordId: data.device_id,
      newValue: updateData,
    });

    return { ok: true as const };
  });

const DeleteDeviceSchema = z.object({ device_id: z.string().uuid() });

export const deleteDevice = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => DeleteDeviceSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: dev } = await supabaseAdmin
      .from("pos_devices")
      .select("id, serial_number")
      .eq("id", data.device_id)
      .maybeSingle();
    if (!dev) throw new Error("Device not found");

    await supabaseAdmin.from("payments").update({ device_id: null } as never).eq("device_id", data.device_id);
    await supabaseAdmin.from("cash_handovers").update({ device_id: null } as never).eq("device_id", data.device_id);
    await supabaseAdmin.from("device_pairing_codes").delete().eq("approved_device_id", data.device_id);

    const { error } = await supabaseAdmin.from("pos_devices").delete().eq("id", data.device_id);
    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "remove_device",
      tableName: "pos_devices",
      recordId: data.device_id,
      oldValue: { serial_number: dev.serial_number },
    });

    return { ok: true as const };
  });
