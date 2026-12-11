import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsOperationalStaff } from "./admin-auth";
import { generateCorrelationId } from "./audit.server";
import { normalizePaymentMethod, toUgxUnits } from "./money";

const RecordPaymentSchema = z.object({
  invoice_id: z.string().uuid().optional().nullable(),
  business_id: z.string().uuid().optional().nullable(),
  device_id: z.string().uuid().optional().nullable(),
  amount: z.number().positive("Payment amount must be greater than zero"),
  payment_method: z.string().trim().min(1),
  reference_number: z.string().trim().max(128).optional().nullable(),
  receipt_number: z.string().trim().max(64).optional().nullable(),
  gps_lat: z.number().min(-90).max(90).optional().nullable(),
  gps_lng: z.number().min(-180).max(180).optional().nullable(),
  paid_at: z.string().datetime().optional().nullable(),
  idempotency_key: z.string().trim().min(1).max(128).optional().nullable(),
});

export const recordPayment = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => RecordPaymentSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsOperationalStaff(context.supabase, context.userId);
    const method = normalizePaymentMethod(data.payment_method);
    const amountUgx = toUgxUnits(data.amount);
    if (amountUgx <= 0) throw new Error("Payment amount must be greater than zero");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const correlationId = generateCorrelationId();

    const { data: payment, error } = await (supabaseAdmin.rpc as Function)("record_payment_v2", {
      p_caller: context.userId,
      p_amount: amountUgx,
      p_payment_method: method,
      p_invoice_id: data.invoice_id ?? null,
      p_business_id: data.business_id ?? null,
      p_device_id: data.device_id ?? null,
      p_reference_number: data.reference_number ?? null,
      p_receipt_number: data.receipt_number ?? null,
      p_gps_lat: data.gps_lat ?? null,
      p_gps_lng: data.gps_lng ?? null,
      p_paid_at: data.paid_at ?? null,
      p_idempotency_key: data.idempotency_key ?? null,
      p_correlation_id: correlationId,
    });

    if (error) throw new Error(error.message);
    return payment;
  });
