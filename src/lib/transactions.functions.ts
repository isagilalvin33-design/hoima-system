import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsSuperAdmin } from "@/lib/admin-auth";
import { generateCorrelationId, recordAuditLog } from "./audit.server";

const TransactionRefSchema = z.object({
  transaction_id: z.string().uuid(),
  kind: z.enum(["receipt", "invoice"]),
  reason: z.string().trim().max(500).optional().nullable(),
});

/** Archive (soft-delete) a transaction (super admin only). Reversible via restoreTransaction. */
export const deleteTransaction = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => TransactionRefSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsSuperAdmin(context.supabase, context.userId);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const table = data.kind === "receipt" ? "payments" : "invoices";
    const correlationId = generateCorrelationId();

    const { data: before, error: readErr } = await supabaseAdmin
      .from(table)
      .select("*")
      .eq("id", data.transaction_id)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!before) throw new Error("Transaction not found");
    if (before.deleted_at) {
      return { ok: true as const, soft_deleted: true as const };
    }

    const deletedAt = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from(table)
      .update({ deleted_at: deletedAt, deleted_by: context.userId })
      .eq("id", data.transaction_id)
      .is("deleted_at", null);

    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "archive_transaction",
      tableName: table,
      recordId: data.transaction_id,
      reason: data.reason ?? null,
      correlationId,
      oldValue: { deleted_at: null, status: before.status, amount: before.amount },
      newValue: { deleted_at: deletedAt, deleted_by: context.userId },
    });

    return { ok: true as const, soft_deleted: true as const };
  });

/** Restore an archived transaction (super admin only). */
export const restoreTransaction = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => TransactionRefSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsSuperAdmin(context.supabase, context.userId);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const table = data.kind === "receipt" ? "payments" : "invoices";
    const correlationId = generateCorrelationId();

    const { data: before, error: readErr } = await supabaseAdmin
      .from(table)
      .select("*")
      .eq("id", data.transaction_id)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!before) throw new Error("Transaction not found");

    const { error } = await supabaseAdmin
      .from(table)
      .update({ deleted_at: null, deleted_by: null })
      .eq("id", data.transaction_id);
    if (error) throw new Error(error.message);

    if (data.kind === "invoice") {
      await supabaseAdmin.rpc("recalc_invoice_totals", { p_invoice_id: data.transaction_id });
    }

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "restore_transaction",
      tableName: table,
      recordId: data.transaction_id,
      reason: data.reason ?? null,
      correlationId,
      oldValue: { deleted_at: before.deleted_at, deleted_by: before.deleted_by },
      newValue: { deleted_at: null, deleted_by: null },
    });

    return { ok: true as const, restored: true as const };
  });
