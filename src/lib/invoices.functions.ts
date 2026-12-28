import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsAdmin, assertIsOperationalStaff } from "./admin-auth";
import { generateCorrelationId } from "./audit.server";
import { ALLOWED_TAX_TYPES, calculateInvoiceTotal, defaultDueDateIso, toUgxUnits } from "./money";

const CreateInvoiceSchema = z.object({
  business_id: z.string().uuid("Valid taxpayer is required"),
  tax_type: z.string().trim().min(1, "Tax type is required"),
  amount: z.number().positive("Amount must be greater than zero"),
  penalty: z.number().nonnegative().default(0),
  discount: z.number().nonnegative().default(0),
  due_date: z.string().optional().nullable(),
  financial_year: z.string().trim().optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  assessment_number: z.string().trim().max(100).optional().nullable(),
  device_id: z.string().uuid().optional().nullable(),
  idempotency_key: z.string().trim().min(1).max(128).optional().nullable(),
});

export const createInvoice = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => CreateInvoiceSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsOperationalStaff(context.supabase, context.userId);
    if (!ALLOWED_TAX_TYPES.includes(data.tax_type as (typeof ALLOWED_TAX_TYPES)[number])) {
      throw new Error(`Unauthorized tax type: ${data.tax_type}`);
    }

    calculateInvoiceTotal({
      amount: data.amount,
      penalty: data.penalty,
      discount: data.discount,
    });

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const correlationId = generateCorrelationId();
    const dueIso = data.due_date
      ? new Date(data.due_date.length === 10 ? `${data.due_date}T23:59:59.000Z` : data.due_date).toISOString()
      : defaultDueDateIso();

    const { data: invoice, error } = await (supabaseAdmin.rpc as Function)("issue_invoice_v2", {
      p_caller: context.userId,
      p_business_id: data.business_id,
      p_tax_type: data.tax_type,
      p_amount: toUgxUnits(data.amount),
      p_penalty: toUgxUnits(data.penalty),
      p_discount: toUgxUnits(data.discount),
      p_due_date: dueIso,
      p_financial_year: data.financial_year || null,
      p_notes: data.notes || null,
      p_assessment_number: data.assessment_number || null,
      p_device_id: data.device_id ?? null,
      p_idempotency_key: data.idempotency_key ?? null,
      p_correlation_id: correlationId,
    });

    if (error) throw new Error(error.message);
    return invoice;
  });

export const markOverdueInvoices = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .handler(async ({ context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("mark_overdue_invoices");
    if (error) throw new Error(error.message);
    return { count: Number(data ?? 0) };
  });
