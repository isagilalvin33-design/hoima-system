import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSystemAccess } from "./system-access-middleware";
import { assertIsAdmin, assertIsOperationalStaff } from "./admin-auth";
import { rowsToCsv } from "./csv";
import { recordAuditLog } from "./audit.server";
import {
  calculateInvoiceTotal,
  calculateOutstandingBalance,
  classifyDevicePresence,
  isCashPaymentMethod,
  isSuccessfulPaymentStatus,
  kampalaDateKey,
  kampalaDayRangeIso,
  kampalaMonthKey,
  sumUgx,
  toUgxUnits,
} from "./money";

async function fetchAllPaged<T>(
  queryFactory: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
): Promise<T[]> {
  const results: T[] = [];
  for (let page = 0; ; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await queryFactory(from, to);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    results.push(...batch);
    if (batch.length < pageSize) break;
  }
  return results;
}

const DIVISIONS = ["Central Division", "Kahoora Division", "Mparo Division", "Busiisi Division"] as const;

export const getDashboardStats = createServerFn({ method: "GET" })
  .middleware([requireSystemAccess])
  .handler(async ({ context }) => {
    await assertIsOperationalStaff(context.supabase, context.userId);
    const todayKey = kampalaDateKey();
    const yesterdayKey = kampalaDateKey(new Date(Date.now() - 86_400_000));
    const sevenDaysAgoKey = kampalaDateKey(new Date(Date.now() - 6 * 86_400_000));
    const { fromIso: weekFromIso } = kampalaDayRangeIso(sevenDaysAgoKey, todayKey);
    const { fromIso: monthStartIso } = kampalaDayRangeIso(`${todayKey.slice(0, 7)}-01`, todayKey);

    const [payments, officers, devices, businesses, invoices] = await Promise.all([
      fetchAllPaged<any>((from, to) =>
        context.supabase
          .from("payments")
          .select("id, amount, paid_at, payment_method, officer_id, device_id, status, sync_status")
          .is("deleted_at", null)
          .gte("paid_at", monthStartIso < weekFromIso ? monthStartIso : weekFromIso)
          .order("paid_at", { ascending: false })
          .range(from, to),
      ),
      fetchAllPaged<any>((from, to) =>
        context.supabase
          .from("officers")
          .select("id, full_name, status, monthly_target, division")
          .order("full_name")
          .range(from, to),
      ),
      fetchAllPaged<any>((from, to) =>
        context.supabase
          .from("pos_devices")
          .select("id, serial_number, online_status, last_seen, battery_level, cash_balance, locked")
          .range(from, to),
      ),
      fetchAllPaged<any>((from, to) =>
        context.supabase.from("businesses").select("id, division, category").range(from, to),
      ),
      fetchAllPaged<any>((from, to) =>
        context.supabase
          .from("invoices")
          .select("id, amount, penalty, discount, paid_amount, status, tax_type")
          .is("deleted_at", null)
          .range(from, to),
      ),
    ]);

    const successful = payments.filter((p) => isSuccessfulPaymentStatus(p.status));
    const todayTotal = sumUgx(
      successful.filter((p) => kampalaDateKey(p.paid_at) === todayKey).map((p) => p.amount),
    );
    const yesterdayTotal = sumUgx(
      successful.filter((p) => kampalaDateKey(p.paid_at) === yesterdayKey).map((p) => p.amount),
    );
    const weekTotal = sumUgx(
      successful.filter((p) => kampalaDateKey(p.paid_at) >= sevenDaysAgoKey).map((p) => p.amount),
    );

    const todayAll = payments.filter((p) => kampalaDateKey(p.paid_at) === todayKey);
    const todaySynced = todayAll.filter((p) => p.sync_status === "synced").length;
    const syncRatePercent = todayAll.length > 0 ? Math.round((todaySynced / todayAll.length) * 100) : 100;
    const failedSyncCount = payments.filter((p) => p.sync_status === "failed").length;

    const onlineDevices = devices.filter(
      (d) => classifyDevicePresence(d.last_seen, d.online_status) === "online",
    ).length;

    const trend = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(Date.now() - (6 - i) * 86_400_000);
      const key = kampalaDateKey(d);
      const revenue = sumUgx(
        successful.filter((p) => kampalaDateKey(p.paid_at) === key).map((p) => p.amount),
      );
      return {
        dateKey: key,
        day: new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
        revenue,
      };
    });

    const officerById = new Map(officers.map((o) => [o.id, o]));
    const divisionRevenue = DIVISIONS.map((name) => {
      const revenue = sumUgx(
        successful
          .filter((p) => {
            const off = p.officer_id ? officerById.get(p.officer_id) : null;
            return off?.division === name;
          })
          .map((p) => p.amount),
      );
      return { name, revenue };
    });

    const officerPerformance = officers
      .map((o) => {
        const collected = sumUgx(
          successful.filter((p) => p.officer_id === o.id).map((p) => p.amount),
        );
        const target = toUgxUnits(o.monthly_target) || 5_000_000;
        const efficiency = target > 0 ? Math.min(100, Math.round((collected / target) * 100)) : 0;
        return { id: o.id, name: o.full_name, collected, target, efficiency };
      })
      .sort((a, b) => b.collected - a.collected)
      .slice(0, 6)
      .map((item, idx) => ({ ...item, rank: idx + 1 }));

    const activeZones = DIVISIONS.map((div) => {
      const count = successful.filter((p) => {
        const off = p.officer_id ? officerById.get(p.officer_id) : null;
        return off?.division === div && kampalaDateKey(p.paid_at) === todayKey;
      }).length;
      return { name: div, active: count > 0 || businesses.some((b) => b.division === div), todayTxns: count };
    });

    const deltaPercent =
      yesterdayTotal > 0
        ? Math.round(((todayTotal - yesterdayTotal) / yesterdayTotal) * 1000) / 10
        : null;

    return {
      todayTotal,
      yesterdayTotal,
      deltaPercent,
      weekTotal,
      totalDevices: devices.length,
      onlineDevices,
      offlineDevices: Math.max(devices.length - onlineDevices, 0),
      activeOfficersCount: officers.filter((o) => o.status === "active").length,
      syncRatePercent,
      failedSyncCount,
      totalInvoiceDemand: sumUgx(
        invoices.map((i) => (toUgxUnits(i.amount) + toUgxUnits(i.penalty) - toUgxUnits(i.discount))),
      ),
      totalOutstanding: sumUgx(
        invoices.map((i) =>
          calculateOutstandingBalance(
            toUgxUnits(i.amount) + toUgxUnits(i.penalty) - toUgxUnits(i.discount),
            i.paid_amount,
          ),
        ),
      ),
      trend,
      divisionRevenue,
      officerPerformance,
      activeZones,
    };
  });

const ReportFilterSchema = z.object({
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  taxType: z.string().default("all"),
  paymentMethod: z.string().default("all"),
  division: z.string().default("all"),
  officerId: z.string().default("all"),
  deviceId: z.string().default("all"),
  taxpayerId: z.string().default("all"),
  status: z.string().default("success"),
  archiveState: z.enum(["active", "archived", "all"]).default("active"),
  financialYear: z.string().default("all"),
});

export type ReportFilterInput = z.infer<typeof ReportFilterSchema>;

export async function queryFilteredReportData(
  supabase: any,
  filters: ReportFilterInput,
) {
  const { fromIso, toIso } = kampalaDayRangeIso(filters.fromDate, filters.toDate);

  const [payments, invoices, businesses, officers, devices, handovers] = await Promise.all([
    fetchAllPaged<any>((from, to) => {
      let q = supabase
        .from("payments")
        .select("id, receipt_number, amount, paid_at, payment_method, status, sync_status, business_id, officer_id, device_id, invoice_id, reference_number, deleted_at, handover_id")
        .gte("paid_at", fromIso)
        .lte("paid_at", toIso)
        .order("paid_at", { ascending: false })
        .range(from, to);
      if (filters.archiveState === "active") q = q.is("deleted_at", null);
      else if (filters.archiveState === "archived") q = q.not("deleted_at", "is", null);
      if (filters.status !== "all") q = q.eq("status", filters.status);
      if (filters.paymentMethod !== "all") q = q.eq("payment_method", filters.paymentMethod);
      if (filters.officerId !== "all") q = q.eq("officer_id", filters.officerId);
      if (filters.deviceId !== "all") q = q.eq("device_id", filters.deviceId);
      if (filters.taxpayerId !== "all") q = q.eq("business_id", filters.taxpayerId);
      return q;
    }),
    fetchAllPaged<any>((from, to) => {
      let q = supabase
        .from("invoices")
        .select("id, invoice_number, amount, penalty, discount, paid_amount, status, tax_type, issue_date, due_date, financial_year, business_id, issued_by, deleted_at")
        .gte("issue_date", fromIso)
        .lte("issue_date", toIso)
        .order("issue_date", { ascending: false })
        .range(from, to);
      if (filters.archiveState === "active") q = q.is("deleted_at", null);
      else if (filters.archiveState === "archived") q = q.not("deleted_at", "is", null);
      if (filters.taxType !== "all") q = q.eq("tax_type", filters.taxType);
      if (filters.taxpayerId !== "all") q = q.eq("business_id", filters.taxpayerId);
      if (filters.financialYear !== "all") q = q.eq("financial_year", filters.financialYear);
      return q;
    }),
    fetchAllPaged<any>((from, to) =>
      supabase.from("businesses").select("id, business_name, tin, division, category").range(from, to),
    ),
    fetchAllPaged<any>((from, to) =>
      supabase.from("officers").select("id, full_name, employee_id, division").range(from, to),
    ),
    fetchAllPaged<any>((from, to) =>
      supabase
        .from("pos_devices")
        .select("id, serial_number, cash_balance, online_status, last_seen, current_lat, current_lng, assigned_officer_id, locked")
        .range(from, to),
    ),
    fetchAllPaged<any>((from, to) => {
      let q = supabase
        .from("cash_handovers")
        .select("id, officer_id, device_id, expected_amount, actual_amount, difference, status, handover_date")
        .gte("handover_date", fromIso)
        .lte("handover_date", toIso)
        .order("handover_date", { ascending: false })
        .range(from, to);
      if (filters.officerId !== "all") q = q.eq("officer_id", filters.officerId);
      if (filters.deviceId !== "all") q = q.eq("device_id", filters.deviceId);
      return q;
    }),
  ]);

  const bizById = new Map(businesses.map((b) => [b.id, b]));
  const offById = new Map(officers.map((o) => [o.id, o]));
  const devById = new Map(devices.map((d) => [d.id, d]));

  let filteredPayments = payments;
  let filteredInvoices = invoices;

  if (filters.division !== "all") {
    filteredPayments = filteredPayments.filter((p) => {
      const biz = p.business_id ? bizById.get(p.business_id) : null;
      const off = p.officer_id ? offById.get(p.officer_id) : null;
      return biz?.division === filters.division || off?.division === filters.division;
    });
    filteredInvoices = filteredInvoices.filter((inv) => {
      const biz = inv.business_id ? bizById.get(inv.business_id) : null;
      return biz?.division === filters.division;
    });
  }

  if (filters.taxType !== "all") {
    const invIds = new Set(filteredInvoices.map((inv) => inv.id));
    filteredPayments = filteredPayments.filter((p) => !p.invoice_id || invIds.has(p.invoice_id));
  }

  const successfulPayments = filteredPayments.filter(
    (p) => !p.deleted_at && isSuccessfulPaymentStatus(p.status),
  );

  const totalCollected = sumUgx(successfulPayments.map((p) => p.amount));
  const totalCashCollected = sumUgx(
    successfulPayments.filter((p) => isCashPaymentMethod(p.payment_method)).map((p) => p.amount),
  );
  const totalMobileMoney = sumUgx(
    successfulPayments.filter((p) => p.payment_method === "mobile_money").map((p) => p.amount),
  );
  const totalBankTransfer = sumUgx(
    successfulPayments.filter((p) => p.payment_method === "bank_transfer" || p.payment_method === "bank").map((p) => p.amount),
  );

  const activeInvoices = filteredInvoices.filter((i) => !i.deleted_at);
  const totalDemand = sumUgx(
    activeInvoices.map((i) => toUgxUnits(i.amount) + toUgxUnits(i.penalty) - toUgxUnits(i.discount)),
  );
  const totalInvoicePaid = sumUgx(activeInvoices.map((i) => i.paid_amount));
  const totalOutstanding = sumUgx(
    activeInvoices.map((i) =>
      calculateOutstandingBalance(
        toUgxUnits(i.amount) + toUgxUnits(i.penalty) - toUgxUnits(i.discount),
        i.paid_amount,
      ),
    ),
  );

  const totalCashHeld = sumUgx(devices.map((d) => d.cash_balance));
  const totalHandedOver = sumUgx(
    handovers.filter((h) => h.status === "approved").map((h) => h.actual_amount),
  );
  const totalHandoverVariance = sumUgx(
    handovers.filter((h) => h.status === "approved").map((h) => h.difference),
  );

  const dailyMap = new Map<string, number>();
  const monthlyMap = new Map<string, number>();
  for (const p of successfulPayments) {
    const dk = kampalaDateKey(p.paid_at);
    const mk = kampalaMonthKey(p.paid_at);
    dailyMap.set(dk, (dailyMap.get(dk) ?? 0) + toUgxUnits(p.amount));
    monthlyMap.set(mk, (monthlyMap.get(mk) ?? 0) + toUgxUnits(p.amount));
  }

  return {
    payments: filteredPayments.map((p) => ({
      ...p,
      business_name: bizById.get(p.business_id)?.business_name ?? "Walk-in",
      tin: bizById.get(p.business_id)?.tin ?? "",
      officer_name: offById.get(p.officer_id)?.full_name ?? "System",
      device_serial: devById.get(p.device_id)?.serial_number ?? "",
    })),
    invoices: filteredInvoices.map((inv) => {
      const total = toUgxUnits(inv.amount) + toUgxUnits(inv.penalty) - toUgxUnits(inv.discount);
      return {
        ...inv,
        total,
        outstanding_balance: calculateOutstandingBalance(total, inv.paid_amount),
        business_name: bizById.get(inv.business_id)?.business_name ?? "—",
        tin: bizById.get(inv.business_id)?.tin ?? "",
      };
    }),
    handovers,
    devices: devices.map((d) => ({
      ...d,
      presence: classifyDevicePresence(d.last_seen, d.online_status),
      officer_name: offById.get(d.assigned_officer_id)?.full_name ?? "Unassigned",
    })),
    summary: {
      totalCollected,
      totalCashCollected,
      totalMobileMoney,
      totalBankTransfer,
      totalDemand,
      totalInvoicePaid,
      totalOutstanding,
      totalCashHeld,
      totalHandedOver,
      totalHandoverVariance,
      invoiceCount: filteredInvoices.length,
      paymentCount: filteredPayments.length,
      overdueInvoiceCount: activeInvoices.filter((i) => i.status === "overdue").length,
    },
    daily: Array.from(dailyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, total]) => ({ date, total })),
    monthly: Array.from(monthlyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, total]) => ({ month, total })),
  };
}

export const getReportSummary = createServerFn({ method: "GET" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => ReportFilterSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsOperationalStaff(context.supabase, context.userId);
    return await queryFilteredReportData(context.supabase, data);
  });

const ExportCsvSchema = ReportFilterSchema.extend({
  dataset: z.enum(["payments", "invoices", "handovers", "monthly", "daily"]).default("payments"),
});

export const exportReportCsv = createServerFn({ method: "POST" })
  .middleware([requireSystemAccess])
  .inputValidator((data: unknown) => ExportCsvSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertIsAdmin(context.supabase, context.userId);
    const report = await queryFilteredReportData(context.supabase, data);

    let csv = "";
    let rowCount = 0;

    if (data.dataset === "payments") {
      rowCount = report.payments.length;
      csv = rowsToCsv(
        report.payments.map((p: any) => ({
          receipt_number: p.receipt_number,
          paid_at: p.paid_at,
          taxpayer: p.business_name,
          tin: p.tin,
          officer: p.officer_name,
          device: p.device_serial,
          payment_method: p.payment_method,
          status: p.status,
          amount_ugx: p.amount,
          reference_number: p.reference_number ?? "",
          archived: p.deleted_at ? "yes" : "no",
        })),
      );
    } else if (data.dataset === "invoices") {
      rowCount = report.invoices.length;
      csv = rowsToCsv(
        report.invoices.map((i: any) => ({
          invoice_number: i.invoice_number,
          issue_date: i.issue_date,
          due_date: i.due_date ?? "",
          taxpayer: i.business_name,
          tin: i.tin,
          tax_type: i.tax_type,
          financial_year: i.financial_year ?? "",
          status: i.status,
          total_ugx: i.total,
          paid_ugx: i.paid_amount,
          outstanding_ugx: i.outstanding_balance,
          archived: i.deleted_at ? "yes" : "no",
        })),
      );
    } else if (data.dataset === "handovers") {
      rowCount = report.handovers.length;
      csv = rowsToCsv(report.handovers);
    } else if (data.dataset === "daily") {
      rowCount = report.daily.length;
      csv = rowsToCsv(report.daily, ["date", "total"]);
    } else {
      rowCount = report.monthly.length;
      csv = rowsToCsv(report.monthly, ["month", "total"]);
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await recordAuditLog(supabaseAdmin, {
      userId: context.userId,
      action: "export_report_csv",
      tableName: data.dataset,
      newValue: {
        dataset: data.dataset,
        fromDate: data.fromDate,
        toDate: data.toDate,
        rowCount,
      },
    });

    return {
      filename: `hoima_${data.dataset}_${data.fromDate}_to_${data.toDate}.csv`,
      rowCount,
      csv,
    };
  });
