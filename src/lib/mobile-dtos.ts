import { calculateOutstandingBalance, toUgxUnits } from "./money";

export interface InvoiceDto {
  id: string;
  invoice_number: string;
  business_id: string | null;
  business_name: string | null;
  tax_type: string;
  base_amount: number;
  penalty: number;
  discount: number;
  total: number;
  paid_amount: number;
  outstanding_balance: number;
  status: string;
  financial_year: string | null;
  assessment_number: string | null;
  notes: string | null;
  verification_token: string | null;
  issue_date: string;
  due_date: string | null;
  created_at: string;
}

export interface PaymentDto {
  id: string;
  receipt_number: string;
  invoice_id: string | null;
  business_id: string | null;
  officer_id: string | null;
  device_id: string | null;
  amount: number;
  payment_method: string;
  reference_number: string | null;
  status: string;
  sync_status: string;
<<<<<<< HEAD
  handover_id: string | null;
=======
>>>>>>> 1d74da5e38e0815dd014cda0af37aedc4dcf4698
  gps_lat: number | null;
  gps_lng: number | null;
  verification_token: string | null;
  paid_at: string;
  received_at: string;
  created_at: string;
}

export interface DeviceDto {
  id: string;
  serial_number: string;
  device_type: string;
  model: string | null;
  manufacturer: string | null;
  assigned_officer_id: string | null;
  status: string;
  locked: boolean;
  lock_reason: string | null;
  online_status: string;
  sync_status: string;
  battery_level: number | null;
  network_strength: string | null;
  app_version: string | null;
  cash_balance: number;
  current_lat: number | null;
  current_lng: number | null;
  location_accuracy: number | null;
  location_timestamp: string | null;
  last_seen: string | null;
  approved_at: string | null;
}

export function toInvoiceDto(row: any, businessName?: string | null): InvoiceDto {
  const base = toUgxUnits(row.amount);
  const penalty = toUgxUnits(row.penalty);
  const discount = toUgxUnits(row.discount);
  const total = Math.max(base + penalty - discount, 0);
  const paid = toUgxUnits(row.paid_amount);
  return {
    id: String(row.id),
    invoice_number: String(row.invoice_number),
    business_id: row.business_id ?? null,
    business_name: businessName ?? row.businesses?.business_name ?? null,
    tax_type: String(row.tax_type),
    base_amount: base,
    penalty,
    discount,
    total,
    paid_amount: paid,
    outstanding_balance: calculateOutstandingBalance(total, paid),
    status: String(row.status),
    financial_year: row.financial_year ?? null,
    assessment_number: row.assessment_number ?? null,
    notes: row.notes ?? null,
    verification_token: row.verification_token ?? row.qr_code ?? null,
    issue_date: String(row.issue_date),
    due_date: row.due_date ?? null,
    created_at: String(row.created_at),
  };
}

export function toPaymentDto(row: any): PaymentDto {
  return {
    id: String(row.id),
    receipt_number: String(row.receipt_number),
    invoice_id: row.invoice_id ?? null,
    business_id: row.business_id ?? null,
    officer_id: row.officer_id ?? null,
    device_id: row.device_id ?? null,
    amount: toUgxUnits(row.amount),
    payment_method: String(row.payment_method),
    reference_number: row.reference_number ?? null,
    status: String(row.status),
    sync_status: String(row.sync_status),
<<<<<<< HEAD
    handover_id: row.handover_id ?? null,
=======
>>>>>>> 1d74da5e38e0815dd014cda0af37aedc4dcf4698
    gps_lat: row.gps_lat != null ? Number(row.gps_lat) : null,
    gps_lng: row.gps_lng != null ? Number(row.gps_lng) : null,
    verification_token: row.verification_token ?? null,
    paid_at: String(row.paid_at),
    received_at: String(row.received_at ?? row.created_at),
    created_at: String(row.created_at),
  };
}

export function toDeviceDto(row: any): DeviceDto {
  return {
    id: String(row.id),
    serial_number: String(row.serial_number),
    device_type: String(row.device_type ?? "android_pos"),
    model: row.model ?? null,
    manufacturer: row.manufacturer ?? null,
    assigned_officer_id: row.assigned_officer_id ?? null,
    status: String(row.status),
    locked: Boolean(row.locked),
    lock_reason: row.lock_reason ?? null,
    online_status: String(row.online_status ?? "offline"),
    sync_status: String(row.sync_status ?? "idle"),
    battery_level: row.battery_level != null ? Number(row.battery_level) : null,
    network_strength: row.network_strength ?? null,
    app_version: row.app_version ?? null,
    cash_balance: toUgxUnits(row.cash_balance),
    current_lat: row.current_lat != null ? Number(row.current_lat) : null,
    current_lng: row.current_lng != null ? Number(row.current_lng) : null,
    location_accuracy: row.location_accuracy != null ? Number(row.location_accuracy) : null,
    location_timestamp: row.location_timestamp ?? null,
    last_seen: row.last_seen ?? null,
    approved_at: row.approved_at ?? null,
  };
}
