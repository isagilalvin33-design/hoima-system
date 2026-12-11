import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsAdmin, assertIsOperationalStaff } from "@/lib/admin-auth";
import { generateCorrelationId } from "./audit.server";
import { toUgxUnits } from "./money";

const SubmitBankTransferSchema = z.object({
  invoice_id: z.string().uuid().optional().nullable(),
  business_id: z.string().uuid().optional().nullable(),
  account_name: z.string().trim().optional().nullable(),
  account_number: z.string().trim().optional().nullable(),
  bank_name: z.string().trim().min(1, "Bank name is required"),
  bank_code: z.string().trim().optional().nullable(),
  transaction_reference: z.string().trim().optional().nullable(),
  amount: z.number().positive("Amount must be positive"),
  proof_document_url: z.string().trim().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
});

export type BankTransferSubmission = z.infer<typeof SubmitBankTransferSchema>;

const ConfirmBankTransferSchema = z.object({
  transfer_id: z.string().uuid(),
  transaction_reference: z.string().trim().optional().nullable(),
  proof_document_url: z.string().trim().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
});

const RejectBankTransferSchema = z.object({
  transfer_id: z.string().uuid(),
  status: z.literal("rejected").optional(),
  notes: z.string().trim().optional().nullable(),
});

/**
 * Submit a bank transfer payment atomically.
 * Creates a pending bank_transfers row + pending payments row in one DB transaction.
 * Proof image is optional.
 */
export const submitBankTransfer = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => SubmitBankTransferSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsOperationalStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const correlationId = generateCorrelationId();

    const { data: result, error } = await (supabaseAdmin.rpc as Function)("submit_bank_transfer_atomic", {
      p_caller: context.userId,
      p_bank_name: data.bank_name,
      p_amount: toUgxUnits(data.amount),
      p_transaction_reference: data.transaction_reference ?? null,
      p_invoice_id: data.invoice_id ?? null,
      p_business_id: data.business_id ?? null,
      p_account_name: data.account_name || "—",
      p_account_number: data.account_number || "—",
      p_bank_code: data.bank_code ?? null,
      p_proof_document_url: data.proof_document_url ?? null,
      p_notes: data.notes ?? null,
      p_auto_confirm: false,
      p_correlation_id: correlationId,
    });

    if (error) throw new Error(error.message);
    return result as {
      success: true;
      transfer_id: string;
      payment_id: string;
      receipt_number: string;
      status: string;
    };
  });

/**
 * Confirm a pending bank transfer atomically (administrator or super_admin only).
 */
export const confirmBankTransfer = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => ConfirmBankTransferSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const correlationId = generateCorrelationId();

    const { data: result, error } = await (supabaseAdmin.rpc as Function)("confirm_bank_transfer_atomic", {
      p_caller: context.userId,
      p_transfer_id: data.transfer_id,
      p_transaction_reference: data.transaction_reference ?? null,
      p_proof_document_url: data.proof_document_url ?? null,
      p_notes: data.notes ?? null,
      p_correlation_id: correlationId,
    });

    if (error) throw new Error(error.message);
    return result as { success: true; receipt_number: string };
  });

/**
 * Reject a bank transfer atomically (administrator or super_admin only).
 */
export const rejectBankTransfer = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => RejectBankTransferSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const correlationId = generateCorrelationId();

    const { data: result, error } = await (supabaseAdmin.rpc as Function)("reject_bank_transfer_atomic", {
      p_caller: context.userId,
      p_transfer_id: data.transfer_id,
      p_notes: data.notes ?? null,
      p_correlation_id: correlationId,
    });

    if (error) throw new Error(error.message);
    return result as { success: true };
  });

/**
 * Get bank transfer details (scoped by caller RLS via context.supabase).
 */
export const getBankTransfer = createServerFn({ method: "GET" })
  .middleware([requireSystemAccess])
  .handler(async ({ context }) => {
    await assertIsOperationalStaff(context.supabase, context.userId);
    const { data: transfers, error } = await context.supabase
      .from("bank_transfers")
      .select(`
        *,
        payment:payment_id(receipt_number, amount, status)
      `)
      .order("created_at", { ascending: false });

    if (error) throw new Error(`Failed to fetch transfers: ${error.message}`);
    return transfers ?? [];
  });

/**
 * Get pending bank transfers (administrator or super_admin only).
 */
export const getPendingBankTransfers = createServerFn({ method: "GET" })
  .middleware([requireSystemAccess])
  .handler(async ({ context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: transfers, error } = await supabaseAdmin
      .from("bank_transfers")
      .select(`
        *,
        payment:payment_id(receipt_number, amount, status),
        invoice:invoice_id(invoice_number),
        business:business_id(business_name)
      `)
      .eq("status", "pending")
      .order("submitted_at", { ascending: true });

    if (error) throw new Error(`Failed to fetch pending transfers: ${error.message}`);
    return transfers ?? [];
  });
