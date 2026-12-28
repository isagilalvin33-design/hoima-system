/**
 * UGX money arithmetic, payment method normalization, device freshness,
 * and Africa/Kampala operational date helpers.
 * Never uses floating-point accumulation for currency totals.
 */

export const CURRENCY = "UGX" as const;
export const OPERATIONAL_TIMEZONE = "Africa/Kampala" as const;
/** Uganda (Africa/Kampala) is permanently UTC+03:00 with no DST. */
const KAMPALA_OFFSET_MS = 3 * 60 * 60 * 1000;

export const ALLOWED_TAX_TYPES = [
  "Business License",
  "Hotel Levy",
  "Service Levy",
  "Property Tax",
  "Signage Fee",
  "Market Fee",
  "Trading License",
  "Ground Rent",
  "Parking Fee",
  "Other Revenue",
] as const;

export const CANONICAL_PAYMENT_METHODS = ["cash", "mobile_money", "bank_transfer", "pos"] as const;
export type CanonicalPaymentMethod = (typeof CANONICAL_PAYMENT_METHODS)[number];

/** Converts a numeric UGX value to exact integer units (shillings). */
export function toUgxUnits(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const num = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(num)) {
    throw new Error("Invalid monetary amount");
  }
  return Math.round(num);
}

/** Validates and sums an array of UGX amounts without float drift. */
export function sumUgx(values: Array<number | string | null | undefined>): number {
  let total = 0;
  for (const val of values) {
    total += toUgxUnits(val);
  }
  return total;
}

/** Calculates invoice_total = base_amount + penalty - discount. */
export function calculateInvoiceTotal(input: {
  amount: number | string;
  penalty?: number | string | null;
  discount?: number | string | null;
}): number {
  const base = toUgxUnits(input.amount);
  const penalty = toUgxUnits(input.penalty ?? 0);
  const discount = toUgxUnits(input.discount ?? 0);
  if (base <= 0) throw new Error("Invoice amount must be greater than zero");
  if (penalty < 0) throw new Error("Penalty cannot be negative");
  if (discount < 0) throw new Error("Discount cannot be negative");
  const total = base + penalty - discount;
  if (total <= 0) throw new Error("Invoice total must be greater than zero");
  return total;
}

/** Calculates outstanding_balance = max(invoice_total - successful_paid_amount, 0). */
export function calculateOutstandingBalance(total: number, paidAmount: number | string | null | undefined): number {
  return Math.max(toUgxUnits(total) - toUgxUnits(paidAmount ?? 0), 0);
}

/** Normalizes payment method strings to canonical backend values. */
export function normalizePaymentMethod(method: string): CanonicalPaymentMethod {
  const cleaned = method.trim().toLowerCase();
  if (cleaned === "cash") return "cash";
  if (cleaned === "mobile_money" || cleaned === "momo") return "mobile_money";
  if (cleaned === "bank_transfer" || cleaned === "bank") return "bank_transfer";
  if (cleaned === "pos") return "pos";
  throw new Error(`Unsupported payment method: ${method}`);
}

export function isSuccessfulPaymentStatus(status: string | null | undefined): boolean {
  const norm = (status ?? "success").trim().toLowerCase();
  return norm === "success" || norm === "completed" || norm === "paid";
}

export function isCashPaymentMethod(method: string | null | undefined): boolean {
  return (method ?? "").trim().toLowerCase() === "cash";
}

/** Returns YYYY-MM-DD in Africa/Kampala for a given Date or ISO string. */
export function kampalaDateKey(input: Date | string = new Date()): string {
  const d = typeof input === "string" ? new Date(input) : input;
  const shifted = new Date(d.getTime() + KAMPALA_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

/** Returns YYYY-MM in Africa/Kampala for a given Date or ISO string. */
export function kampalaMonthKey(input: Date | string = new Date()): string {
  return kampalaDateKey(input).slice(0, 7);
}

/** Converts an Africa/Kampala YYYY-MM-DD date to UTC ISO [start, end] inclusive bounds. */
export function kampalaDayRangeIso(fromDateStr: string, toDateStr: string = fromDateStr): {
  fromIso: string;
  toIso: string;
} {
  const fromMs = Date.parse(`${fromDateStr}T00:00:00.000Z`) - KAMPALA_OFFSET_MS;
  const toMs = Date.parse(`${toDateStr}T23:59:59.999Z`) - KAMPALA_OFFSET_MS;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    throw new Error("Invalid date range");
  }
  return {
    fromIso: new Date(fromMs).toISOString(),
    toIso: new Date(toMs).toISOString(),
  };
}

export function kampalaPresetRange(
  preset: "today" | "week" | "month" | "quarter" | "year",
  now: Date = new Date(),
): { from: string; to: string } {
  const todayKey = kampalaDateKey(now);
  const [y, m, d] = todayKey.split("-").map(Number);
  const baseUtc = Date.UTC(y, m - 1, d);

  if (preset === "today") return { from: todayKey, to: todayKey };
  if (preset === "week") {
    return { from: new Date(baseUtc - 6 * 86_400_000).toISOString().slice(0, 10), to: todayKey };
  }
  if (preset === "month") {
    return { from: `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`, to: todayKey };
  }
  if (preset === "quarter") {
    const qMonth = Math.floor((m - 1) / 3) * 3 + 1;
    return { from: `${String(y).padStart(4, "0")}-${String(qMonth).padStart(2, "0")}-01`, to: todayKey };
  }
  return { from: `${String(y).padStart(4, "0")}-01-01`, to: todayKey };
}

export function defaultDueDateIso(issueDate: Date = new Date()): string {
  return new Date(issueDate.getTime() + 30 * 86_400_000).toISOString();
}

export const DEVICE_ONLINE_THRESHOLD_MS = 5 * 60_000;
export const DEVICE_STALE_THRESHOLD_MS = 30 * 60_000;

export type DevicePresence = "online" | "stale" | "offline";

export function classifyDevicePresence(
  lastSeen: string | null | undefined,
  reportedStatus?: string | null,
  nowMs: number = Date.now(),
): DevicePresence {
  if (!lastSeen) return "offline";
  const ageMs = nowMs - Date.parse(lastSeen);
  if (!Number.isFinite(ageMs) || ageMs < 0) return reportedStatus === "online" ? "online" : "stale";
  if (ageMs <= DEVICE_ONLINE_THRESHOLD_MS && reportedStatus !== "offline") return "online";
  if (ageMs <= DEVICE_STALE_THRESHOLD_MS) return "stale";
  return "offline";
}
