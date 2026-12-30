import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsAdmin, assertIsOperationalStaff } from "./admin-auth";
import { recordAuditLog } from "./audit.server";

const CreateTaxpayerSchema = z.object({
  business_name: z.string().trim().min(1, "Business name is required"),
  owner_name: z.string().trim().optional().nullable(),
  tin: z.string().trim().optional().nullable(),
  phone: z.string().trim().optional().nullable(),
  email: z.string().trim().email().optional().nullable().or(z.literal("")),
  physical_address: z.string().trim().optional().nullable(),
  division: z.string().trim().optional().nullable(),
  category: z.string().trim().optional().nullable(),
  status: z.enum(["active", "suspended", "inactive"]).default("active"),
  gps_lat: z.number().min(-90).max(90).optional().nullable(),
  gps_lng: z.number().min(-180).max(180).optional().nullable(),
});

export const createTaxpayer = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => CreateTaxpayerSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsOperationalStaff(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: created, error } = await supabaseAdmin
      .from("businesses")
      .insert([{
        business_name: data.business_name,
        owner_name: data.owner_name || null,
        tin: data.tin || null,
        phone: data.phone || null,
        email: data.email || null,
        physical_address: data.physical_address || null,
        division: data.division || null,
        category: data.category || null,
        status: data.status,
        gps_lat: data.gps_lat ?? null,
        gps_lng: data.gps_lng ?? null,
      }])
      .select("*")
      .single();

    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "create_taxpayer",
      tableName: "businesses",
      recordId: created.id,
      newValue: { business_name: created.business_name, tin: created.tin, division: created.division },
    });

    return created;
  });

export const deleteTaxpayer = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => z.object({ business_id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing } = await supabaseAdmin
      .from("businesses")
      .select("id, business_name, tin")
      .eq("id", data.business_id)
      .maybeSingle();
    if (!existing) throw new Error("Taxpayer not found");

    const { error } = await supabaseAdmin.from("businesses").delete().eq("id", data.business_id);
    if (error) throw new Error(error.message);

    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "delete_taxpayer",
      tableName: "businesses",
      recordId: data.business_id,
      oldValue: { business_name: existing.business_name, tin: existing.tin },
    });

    return { ok: true as const };
  });
