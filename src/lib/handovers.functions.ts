import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsAdmin } from "./admin-auth";
import { generateCorrelationId, recordAuditLog } from "./audit.server";
import { toUgxUnits } from "./money";

const DeadlineSchema = z.object({
  officer_id: z.string().uuid(),
  deadline: z.string().datetime().nullable(),
});

export const setOfficerHandoverDeadline = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => DeadlineSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("set_officer_handover_deadline" as never, {
      p_officer_id: data.officer_id,
      p_deadline: data.deadline,
    } as never);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

const ConfirmSchema = z.object({
  handover_id: z.string().uuid(),
  next_deadline: z.string().datetime().nullable(),
});

export const confirmHandover = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => ConfirmSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("confirm_handover_admin" as never, {
      p_handover_id: data.handover_id,
      p_next_deadline: data.next_deadline,
    } as never);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

const SubmitHandoverSchema = z.object({
  officer_id: z.string().uuid(),
  device_id: z.string().uuid(),
  opening_balance: z.number().nonnegative().default(0),
  collected_amount: z.number().nonnegative().optional(),
  expected_amount: z.number().nonnegative().optional(),
  actual_amount: z.number().nonnegative(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export const submitHandover = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => SubmitHandoverSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: dev, error: devErr } = await supabaseAdmin
      .from("pos_devices")
      .select("id, cash_balance")
      .eq("id", data.device_id)
      .maybeSingle();
    if (devErr) throw new Error(devErr.message);
    if (!dev) throw new Error("Device not found");

    const expected = data.expected_amount !== undefined ? toUgxUnits(data.expected_amount) : toUgxUnits(dev.cash_balance);
    const collected = data.collected_amount !== undefined ? toUgxUnits(data.collected_amount) : expected;
    const actual = toUgxUnits(data.actual_amount);

    const { data: inserted, error } = await supabaseAdmin
      .from("cash_handovers")
      .insert([{
        officer_id: data.officer_id,
        device_id: data.device_id,
        opening_balance: toUgxUnits(data.opening_balance),
        collected_amount: collected,
        expected_amount: expected,
        actual_amount: actual,
        status: "pending",
        supervisor_id: context.userId,
        notes: data.notes ?? null,
        settled_before: new Date().toISOString(),
      } as never])
      .select("id")
      .single();

    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "submit_handover",
      tableName: "cash_handovers",
      recordId: inserted.id,
      newValue: { officer_id: data.officer_id, device_id: data.device_id, expected, actual },
    });

    return { ok: true as const, handover_id: inserted.id };
  });

const AdminCollectSchema = z.object({
  device_id: z.string().uuid(),
  officer_id: z.string().uuid().nullable().optional(),
  actual_amount: z.number().nonnegative(),
  next_deadline: z.string().datetime().nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  idempotency_key: z.string().trim().min(1).max(128).optional().nullable(),
});

export const adminCollectFromOfficer = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => AdminCollectSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const correlationId = generateCorrelationId();

    const { data: result, error } = await (supabaseAdmin.rpc as Function)("admin_collect_handover_atomic", {
      p_caller: context.userId,
      p_device_id: data.device_id,
      p_officer_id: data.officer_id ?? null,
      p_actual_amount: toUgxUnits(data.actual_amount),
      p_next_deadline: data.next_deadline ?? null,
      p_notes: data.notes ?? "Admin-initiated collection",
      p_idempotency_key: data.idempotency_key ?? null,
      p_correlation_id: correlationId,
    });

    if (error) throw new Error(error.message);
    return result as {
      ok: true;
      idempotent_replay: boolean;
      handover_id: string;
      reset_amount: number;
      actual_amount: number;
      difference: number;
      settled_before: string;
    };
  });
