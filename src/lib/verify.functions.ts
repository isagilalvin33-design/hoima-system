import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getRequest } from "@tanstack/react-start/server";
import { checkRateLimit, clientIpKey } from "./rate-limit.server";

const VerifySchema = z.object({
  kind: z.enum(["invoice", "receipt"]),
  identifier: z.string().trim().min(1).max(128),
});

export interface PublicVerificationResult {
  verified: boolean;
  kind?: "invoice" | "receipt";
  document_number?: string;
  taxpayer_name?: string;
  tax_type?: string;
  financial_year?: string | null;
  total_amount?: number;
  paid_amount?: number;
  outstanding_balance?: number;
  amount?: number;
  payment_method?: string;
  status?: string;
  issued_at?: string;
  due_date?: string | null;
  paid_at?: string;
  currency?: string;
  error?: string;
}

export const verifyPublicDocumentFn = createServerFn({ method: "GET" })
  .inputValidator((data: unknown) => VerifySchema.parse(data))
  .handler(async ({ data }) => {
    const request = getRequest();
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const ip = request ? clientIpKey(request) : "internal";
    const allowed = await checkRateLimit(supabaseAdmin, `verify:${ip}`, 30, 60);
    if (!allowed) {
      throw new Error("Too many verification requests. Please try again in a minute.");
    }

    const { data: result, error } = await (supabaseAdmin.rpc as Function)("verify_public_document", {
      p_kind: data.kind,
      p_identifier: data.identifier,
    });
    if (error) throw new Error("Unable to verify document.");
    return result as PublicVerificationResult;
  });
