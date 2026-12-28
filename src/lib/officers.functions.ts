import { createServerFn } from "@tanstack/react-start";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsAdmin, assertIsSuperAdmin, assertCanCreateAccount } from "@/lib/admin-auth";
import { accountRoles } from "./access-roles";
import { generateCorrelationId, recordAuditLog } from "./audit.server";

export const listOfficerAccountRoles = createServerFn({ method: "GET" })
  .middleware([requireSystemAccess])
  .handler(async ({ context }) => {
    await assertIsSuperAdmin(context.supabase, context.userId);
    const { data, error } = await context.supabase.from("user_roles").select("user_id, role");
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const changeOfficerRole = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((input: unknown) =>
    z.object({
      officer_id: z.string().uuid(),
      role: z.enum(accountRoles),
      reason: z.string().trim().max(500).optional().nullable(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertIsSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const correlationId = generateCorrelationId();
    const { error } = await supabaseAdmin.rpc("change_officer_role_admin", {
      p_caller: context.userId,
      p_officer_id: data.officer_id,
      p_role: data.role,
    });
    if (error) throw new Error(error.message);

    if (data.reason) {
      await recordAuditLog(supabaseAdmin, {
        userId: context.userId,
        action: "change_officer_role_note",
        tableName: "user_roles",
        recordId: data.officer_id,
        reason: data.reason,
        correlationId,
        newValue: { officer_id: data.officer_id, role: data.role },
      });
    }
    return { ok: true as const, correlation_id: correlationId };
  });

const CreateSchema = z.object({
  username: z.string().trim().min(2).regex(/^[a-zA-Z0-9._-]+$/, "Letters, digits, . _ - only"),
  password: z.string().min(6),
  employee_id: z.string().trim().min(1),
  full_name: z.string().trim().min(1),
  phone: z.string().trim().optional().nullable(),
  division: z.string().trim().optional().nullable(),
  collection_area: z.string().trim().optional().nullable(),
  monthly_target: z.number().nonnegative().optional(),
  supervisor_id: z.string().uuid().optional().nullable(),
  role: z.enum(accountRoles).default("revenue_officer"),
});

export const createOfficerAccount = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => CreateSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertCanCreateAccount(context.supabase, context.userId, data.role);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const normalizedUsername = data.username.toLowerCase();
    const email = `${normalizedUsername}@hoima.gov`;
    const correlationId = generateCorrelationId();

    const { data: existingProfile } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .ilike("username", normalizedUsername)
      .maybeSingle();
    if (existingProfile) {
      throw new Error("Username already exists");
    }

    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password: data.password,
      email_confirm: true,
      user_metadata: { username: normalizedUsername, full_name: data.full_name },
    });
    if (createErr || !created.user) throw new Error(createErr?.message || "Failed to create user");

    const newUserId = created.user.id;

    const { data: officerRow, error: offErr } = await supabaseAdmin
      .from("officers")
      .insert({
        user_id: newUserId,
        employee_id: data.employee_id,
        full_name: data.full_name,
        email,
        phone: data.phone ?? null,
        division: data.division ?? null,
        collection_area: data.collection_area ?? null,
        monthly_target: data.monthly_target ?? 0,
        supervisor_id: data.supervisor_id ?? null,
        status: "active",
      } as never)
      .select("id")
      .single();

    if (offErr) {
      await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => {});
      throw new Error(offErr.message);
    }

    const { error: clearRoleError } = await supabaseAdmin.from("user_roles").delete().eq("user_id", newUserId);
    const { error: rErr } = await supabaseAdmin
      .from("user_roles")
      .insert([{ user_id: newUserId, role: data.role }]);

    if (clearRoleError || rErr) {
      await supabaseAdmin.from("officers").delete().eq("user_id", newUserId);
      await supabaseAdmin.auth.admin.deleteUser(newUserId);
      throw new Error(clearRoleError?.message ?? rErr?.message ?? "Unable to assign user access");
    }

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "create_staff_account",
      tableName: "officers",
      recordId: officerRow.id,
      correlationId,
      newValue: {
        user_id: newUserId,
        username: normalizedUsername,
        employee_id: data.employee_id,
        role: data.role,
        division: data.division ?? null,
      },
    });

    return { ok: true as const, user_id: newUserId, officer_id: officerRow.id, email };
  });

const UpdateSchema = z.object({
  officer_id: z.string().uuid(),
  full_name: z.string().trim().min(1).optional(),
  phone: z.string().trim().optional().nullable(),
  division: z.string().trim().optional().nullable(),
  collection_area: z.string().trim().optional().nullable(),
  monthly_target: z.number().nonnegative().optional(),
  supervisor_id: z.string().uuid().optional().nullable(),
});

export const updateOfficerDetails = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => UpdateSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing, error: fetchErr } = await supabaseAdmin
      .from("officers")
      .select("*")
      .eq("id", data.officer_id)
      .maybeSingle();
    if (fetchErr) throw new Error(fetchErr.message);
    if (!existing) throw new Error("Officer not found");

    const updateData: Record<string, unknown> = {};
    if (data.full_name !== undefined) updateData.full_name = data.full_name;
    if (data.phone !== undefined) updateData.phone = data.phone;
    if (data.division !== undefined) updateData.division = data.division;
    if (data.collection_area !== undefined) updateData.collection_area = data.collection_area;
    if (data.monthly_target !== undefined) updateData.monthly_target = data.monthly_target;
    if (data.supervisor_id !== undefined) updateData.supervisor_id = data.supervisor_id;

    const { error } = await supabaseAdmin
      .from("officers")
      .update(updateData as never)
      .eq("id", data.officer_id);
    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "update_officer",
      tableName: "officers",
      recordId: data.officer_id,
      oldValue: {
        full_name: existing.full_name,
        phone: existing.phone,
        division: existing.division,
        collection_area: existing.collection_area,
        monthly_target: existing.monthly_target,
      },
      newValue: updateData,
    });

    return { ok: true as const };
  });

const ResetPasswordSchema = z.object({
  officer_id: z.string().uuid(),
});

function generatePassword(length = 14): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*";
  let password = "";
  for (let i = 0; i < length; i++) {
    password += chars.charAt(randomInt(0, chars.length));
  }
  return password;
}

export const resetOfficerPassword = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => ResetPasswordSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: officer, error: offErr } = await supabaseAdmin
      .from("officers")
      .select("user_id, email, full_name")
      .eq("id", data.officer_id)
      .maybeSingle();

    if (offErr) throw new Error(offErr.message);
    if (!officer || !officer.user_id) throw new Error("Officer not found");

    const { data: targetRoles } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", officer.user_id);
    const isTargetSuperAdmin = (targetRoles ?? []).some((r) => r.role === "super_admin");
    if (isTargetSuperAdmin) {
      await assertIsSuperAdmin(context.supabase, context.userId);
    }

    const newPassword = generatePassword();
    const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(officer.user_id, {
      password: newPassword,
    });
    if (updateErr) throw new Error(updateErr.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "reset_officer_password",
      tableName: "officers",
      recordId: data.officer_id,
      newValue: { target_user_id: officer.user_id, email: officer.email },
    });

    return { ok: true as const, password: newPassword, email: officer.email };
  });

const SetStatusSchema = z.object({
  officer_id: z.string().uuid(),
  status: z.enum(["active", "disabled", "suspended"]),
  reason: z.string().trim().max(500).optional().nullable(),
});

export const setOfficerAccountStatus = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => SetStatusSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: off, error } = await supabaseAdmin
      .from("officers")
      .select("id, user_id, status")
      .eq("id", data.officer_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!off) throw new Error("Officer not found");

    if (off.user_id) {
      const { data: targetRoles } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", off.user_id);
      if ((targetRoles ?? []).some((r) => r.role === "super_admin")) {
        throw new Error("Super administrator accounts cannot be disabled here");
      }

      const banDuration = data.status === "active" ? "none" : "876000h";
      const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(off.user_id, {
        ban_duration: banDuration,
      });
      if (authErr) throw new Error(authErr.message);

      await supabaseAdmin
        .from("profiles")
        .update({ status: data.status })
        .eq("id", off.user_id);
    }

    const { error: updErr } = await supabaseAdmin
      .from("officers")
      .update({ status: data.status })
      .eq("id", data.officer_id);
    if (updErr) throw new Error(updErr.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: data.status === "active" ? "enable_officer_account" : "disable_officer_account",
      tableName: "officers",
      recordId: data.officer_id,
      reason: data.reason ?? null,
      oldValue: { status: off.status },
      newValue: { status: data.status },
    });

    return { ok: true as const };
  });

export const deleteOfficer = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => z.object({ officer_id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: off, error } = await supabaseAdmin
      .from("officers")
      .select("id, user_id, full_name, employee_id")
      .eq("id", data.officer_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!off) throw new Error("Officer not found");

    if (off.user_id) {
      const { data: targetRoles } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", off.user_id);
      if ((targetRoles ?? []).some((r) => r.role === "super_admin")) {
        throw new Error("Super administrator accounts cannot be deleted");
      }
    }

    const id = data.officer_id;
    await supabaseAdmin.from("payments").update({ officer_id: null } as never).eq("officer_id", id);
    await supabaseAdmin.from("bank_transfers").update({ officer_id: null } as never).eq("officer_id", id);
    await supabaseAdmin.from("cash_handovers").update({ officer_id: null } as never).eq("officer_id", id);
    await supabaseAdmin.from("pos_devices").update({ assigned_officer_id: null } as never).eq("assigned_officer_id", id);
    await supabaseAdmin.from("device_pairing_codes").update({ requested_by_officer_id: null } as never).eq("requested_by_officer_id", id);

    const { error: dErr } = await supabaseAdmin.from("officers").delete().eq("id", id);
    if (dErr) throw new Error(dErr.message);

    if (off.user_id) await supabaseAdmin.auth.admin.deleteUser(off.user_id).catch(() => {});

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "delete_officer",
      tableName: "officers",
      recordId: id,
      oldValue: { full_name: off.full_name, employee_id: off.employee_id, user_id: off.user_id },
    });

    return { ok: true as const };
  });
