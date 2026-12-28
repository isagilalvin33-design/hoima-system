-- Production Backend Hardening Migration
-- Additive, idempotent migration preserving existing records and RPC contracts.

-- ============================================================================
-- 1. ADDITIVE SCHEMA ENHANCEMENTS & CONSTRAINTS
-- ============================================================================

-- user_roles timestamps
ALTER TABLE public.user_roles
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- officers explicit supervisor assignment & updated_at
ALTER TABLE public.officers
  ADD COLUMN IF NOT EXISTS supervisor_id uuid REFERENCES public.officers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_officers_supervisor_id ON public.officers(supervisor_id) WHERE supervisor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_officers_user_id ON public.officers(user_id) WHERE user_id IS NOT NULL;

-- profiles case-insensitive unique username policy
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_lower
  ON public.profiles(lower(username))
  WHERE username IS NOT NULL;

-- pos_devices approval, heartbeat & location telemetry
ALTER TABLE public.pos_devices
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS location_accuracy numeric,
  ADD COLUMN IF NOT EXISTS location_timestamp timestamptz,
  ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_sync_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Backfill approval metadata for already-paired devices
UPDATE public.pos_devices d
   SET approved_at = COALESCE(d.approved_at, dpc.approved_at, d.created_at),
       approved_by = COALESCE(d.approved_by, dpc.approved_by)
  FROM public.device_pairing_codes dpc
 WHERE dpc.approved_device_id = d.id
   AND dpc.status = 'approved'
   AND d.approved_at IS NULL;

-- Manually registered devices without a pairing row are marked approved at creation time
UPDATE public.pos_devices
   SET approved_at = COALESCE(approved_at, created_at)
 WHERE approved_at IS NULL
   AND status = 'active';

-- invoices verification token, idempotency, updated_at & numeric safety constraints
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS verification_token text,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE public.invoices
   SET verification_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
 WHERE verification_token IS NULL;

ALTER TABLE public.invoices
  ALTER COLUMN verification_token SET DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_verification_token
  ON public.invoices(verification_token)
  WHERE verification_token IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_idempotency_key
  ON public.invoices(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_amount_positive') THEN
    ALTER TABLE public.invoices ADD CONSTRAINT invoices_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_penalty_nonneg') THEN
    ALTER TABLE public.invoices ADD CONSTRAINT invoices_penalty_nonneg CHECK (penalty >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_discount_nonneg') THEN
    ALTER TABLE public.invoices ADD CONSTRAINT invoices_discount_nonneg CHECK (discount >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_total_nonneg') THEN
    ALTER TABLE public.invoices ADD CONSTRAINT invoices_total_nonneg CHECK ((amount + penalty - discount) >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invoices_paid_nonneg') THEN
    ALTER TABLE public.invoices ADD CONSTRAINT invoices_paid_nonneg CHECK (paid_amount >= 0) NOT VALID;
  END IF;
END $$;

-- cash_handovers settlement boundary & metadata
ALTER TABLE public.cash_handovers
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS settled_before timestamptz,
  ADD COLUMN IF NOT EXISTS settled_payment_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS confirmed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_deadline timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_handovers_idempotency_key
  ON public.cash_handovers(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- payments idempotency, verification token, server receipt time, handover settlement link
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS verification_token text,
  ADD COLUMN IF NOT EXISTS received_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS handover_id uuid REFERENCES public.cash_handovers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE public.payments
   SET verification_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
 WHERE verification_token IS NULL;

ALTER TABLE public.payments
  ALTER COLUMN verification_token SET DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_verification_token
  ON public.payments(verification_token)
  WHERE verification_token IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency_key
  ON public.payments(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_device_unsettled
  ON public.payments(device_id, received_at)
  WHERE deleted_at IS NULL AND handover_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_payments_handover_id
  ON public.payments(handover_id)
  WHERE handover_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_amount_positive') THEN
    ALTER TABLE public.payments ADD CONSTRAINT payments_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
END $$;

-- audit_logs correlation_id & reason
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS correlation_id text,
  ADD COLUMN IF NOT EXISTS reason text;

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_correlation_id ON public.audit_logs(correlation_id) WHERE correlation_id IS NOT NULL;

-- Durable rate-limiting table (service-role only)
CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  bucket text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  hits integer NOT NULL DEFAULT 1
);
ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.api_rate_limits TO service_role;

-- Generic updated_at trigger function
CREATE OR REPLACE FUNCTION public.tg_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_roles_touch ON public.user_roles;
CREATE TRIGGER trg_user_roles_touch BEFORE UPDATE ON public.user_roles FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

DROP TRIGGER IF EXISTS trg_officers_touch ON public.officers;
CREATE TRIGGER trg_officers_touch BEFORE UPDATE ON public.officers FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

DROP TRIGGER IF EXISTS trg_pos_devices_touch ON public.pos_devices;
CREATE TRIGGER trg_pos_devices_touch BEFORE UPDATE ON public.pos_devices FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

DROP TRIGGER IF EXISTS trg_invoices_touch ON public.invoices;
CREATE TRIGGER trg_invoices_touch BEFORE UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

DROP TRIGGER IF EXISTS trg_payments_touch ON public.payments;
CREATE TRIGGER trg_payments_touch BEFORE UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION public.tg_touch_updated_at();

-- ============================================================================
-- 2. PRIVATE AUTHORIZATION & RATE-LIMIT HELPERS
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS private;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.is_admin_or_super(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT _user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = _user_id
       AND role::text IN ('administrator', 'super_admin')
  );
$$;

CREATE OR REPLACE FUNCTION private.is_staff(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT _user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = _user_id
       AND role::text IN ('super_admin', 'administrator', 'device_user_admin', 'supervisor', 'revenue_officer')
  );
$$;

CREATE OR REPLACE FUNCTION private.is_operational_staff(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT _user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = _user_id
       AND role::text IN ('super_admin', 'administrator', 'supervisor', 'revenue_officer')
  );
$$;

CREATE OR REPLACE FUNCTION private.supervisor_can_access_officer(_user_id uuid, _officer_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT _user_id IS NOT NULL
     AND _officer_id IS NOT NULL
     AND private.has_role(_user_id, 'supervisor'::public.app_role)
     AND EXISTS (
       SELECT 1
         FROM public.officers target
         JOIN public.officers sup ON sup.user_id = _user_id
        WHERE target.id = _officer_id
          AND (target.user_id = _user_id OR target.supervisor_id = sup.id)
     );
$$;

CREATE OR REPLACE FUNCTION private.supervisor_can_access_device(_user_id uuid, _device_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT _user_id IS NOT NULL
     AND _device_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.pos_devices d
        WHERE d.id = _device_id
          AND private.supervisor_can_access_officer(_user_id, d.assigned_officer_id)
     );
$$;

CREATE OR REPLACE FUNCTION private.assert_officer_not_overdue(_officer_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deadline timestamptz;
BEGIN
  IF _officer_id IS NULL THEN
    RETURN;
  END IF;
  SELECT handover_deadline INTO v_deadline FROM public.officers WHERE id = _officer_id;
  IF v_deadline IS NOT NULL AND v_deadline < now() THEN
    RAISE EXCEPTION 'Handover deadline overdue: device collection operations are locked until handover is confirmed'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_rate_limit(
  p_bucket text,
  p_max_hits integer,
  p_window_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.api_rate_limits%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_window interval := make_interval(secs => GREATEST(p_window_seconds, 1));
BEGIN
  IF p_bucket IS NULL OR btrim(p_bucket) = '' THEN
    RETURN true;
  END IF;

  INSERT INTO public.api_rate_limits (bucket, window_start, hits)
  VALUES (p_bucket, v_now, 1)
  ON CONFLICT (bucket) DO UPDATE
    SET hits = CASE
          WHEN public.api_rate_limits.window_start + v_window <= v_now THEN 1
          ELSE public.api_rate_limits.hits + 1
        END,
        window_start = CASE
          WHEN public.api_rate_limits.window_start + v_window <= v_now THEN v_now
          ELSE public.api_rate_limits.window_start
        END
  RETURNING * INTO v_row;

  RETURN v_row.hits <= GREATEST(p_max_hits, 1);
END;
$$;

REVOKE ALL ON FUNCTION private.is_admin_or_super(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.is_admin_or_super(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.is_staff(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.is_staff(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.is_operational_staff(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.is_operational_staff(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.supervisor_can_access_officer(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.supervisor_can_access_officer(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.supervisor_can_access_device(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.supervisor_can_access_device(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.assert_officer_not_overdue(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.assert_officer_not_overdue(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role;

-- Remove hardcoded admin email assignments in handle_new_user()
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_username text;
BEGIN
  v_username := COALESCE(
    NULLIF(btrim(NEW.raw_user_meta_data->>'username'), ''),
    NULLIF(btrim(NEW.raw_user_meta_data->>'full_name'), ''),
    split_part(NEW.email, '@', 1)
  );

  INSERT INTO public.profiles (id, full_name, username)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(btrim(NEW.raw_user_meta_data->>'full_name'), ''), v_username),
    v_username
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'revenue_officer'::public.app_role)
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 3. ACCOUNTING & LEDGER TRIGGER FIXES (NO DOUBLE COUNT, CASH-ONLY LEDGER)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.recalc_invoice_totals(p_invoice_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_total   numeric;
  v_due     numeric;
  v_due_dt  timestamptz;
  v_status  text;
  v_cur_status text;
BEGIN
  IF p_invoice_id IS NULL THEN
    RETURN;
  END IF;

  -- Only count successful, non-deleted payments (never pending bank transfers or voided/failed)
  SELECT COALESCE(SUM(amount), 0)
    INTO v_total
    FROM public.payments
   WHERE invoice_id = p_invoice_id
     AND deleted_at IS NULL
     AND lower(COALESCE(status, 'success')) IN ('success', 'completed', 'paid');

  SELECT (COALESCE(amount, 0) + COALESCE(penalty, 0) - COALESCE(discount, 0)), due_date, status
    INTO v_due, v_due_dt, v_cur_status
    FROM public.invoices
   WHERE id = p_invoice_id
   FOR UPDATE;

  IF v_due IS NULL THEN
    RETURN;
  END IF;

  IF v_cur_status = 'voided' THEN
    UPDATE public.invoices SET paid_amount = v_total WHERE id = p_invoice_id;
    RETURN;
  END IF;

  IF v_total >= v_due AND v_due > 0 THEN
    v_status := 'paid';
  ELSIF v_total > 0 THEN
    v_status := CASE WHEN v_due_dt IS NOT NULL AND v_due_dt < now() THEN 'overdue' ELSE 'partial' END;
  ELSE
    v_status := CASE WHEN v_due_dt IS NOT NULL AND v_due_dt < now() THEN 'overdue' ELSE 'pending' END;
  END IF;

  UPDATE public.invoices
     SET paid_amount = v_total,
         status = v_status
   WHERE id = p_invoice_id;
END;
$$;

-- Single authoritative device cash ledger recalculation from unsettled cash payments
CREATE OR REPLACE FUNCTION public.recalc_device_cash(p_device_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cash numeric := 0;
  v_tx   integer := 0;
BEGIN
  IF p_device_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM 1 FROM public.pos_devices WHERE id = p_device_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(SUM(amount), 0)
    INTO v_cash
    FROM public.payments
   WHERE device_id = p_device_id
     AND deleted_at IS NULL
     AND handover_id IS NULL
     AND lower(COALESCE(payment_method, '')) = 'cash'
     AND lower(COALESCE(status, 'success')) IN ('success', 'completed', 'paid');

  SELECT COUNT(*)::integer
    INTO v_tx
    FROM public.payments
   WHERE device_id = p_device_id
     AND deleted_at IS NULL
     AND lower(COALESCE(status, 'success')) IN ('success', 'completed', 'paid');

  UPDATE public.pos_devices
     SET cash_balance = v_cash,
         total_transactions = v_tx,
         sync_status = 'synced'
   WHERE id = p_device_id;
END;
$$;

REVOKE ALL ON FUNCTION public.recalc_device_cash(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalc_device_cash(uuid) TO service_role;

-- Update tg_invoices_set_defaults: generate verification_token, enforce Africa/Kampala FY & 30-day due date
CREATE OR REPLACE FUNCTION public.tg_invoices_set_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_kampala_date date;
BEGIN
  IF NEW.issued_by IS NULL THEN
    NEW.issued_by := auth.uid();
  END IF;

  IF NEW.issue_date IS NULL THEN
    NEW.issue_date := now();
  END IF;

  IF NEW.due_date IS NULL THEN
    NEW.due_date := COALESCE(NEW.issue_date, now()) + interval '30 days';
  END IF;

  IF NEW.financial_year IS NULL THEN
    v_kampala_date := (COALESCE(NEW.issue_date, now()) AT TIME ZONE 'Africa/Kampala')::date;
    NEW.financial_year := to_char(v_kampala_date, 'YYYY');
  END IF;

  IF NEW.status IS NULL THEN
    NEW.status := 'pending';
  END IF;

  IF NEW.verification_token IS NULL OR btrim(NEW.verification_token) = '' THEN
    NEW.verification_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  END IF;

  IF NEW.qr_code IS NULL OR btrim(NEW.qr_code) = '' THEN
    NEW.qr_code := NEW.verification_token;
  END IF;

  NEW.amount := COALESCE(NEW.amount, 0);
  NEW.penalty := COALESCE(NEW.penalty, 0);
  NEW.discount := COALESCE(NEW.discount, 0);
  NEW.paid_amount := COALESCE(NEW.paid_amount, 0);

  IF NEW.amount <= 0 THEN
    RAISE EXCEPTION 'Invoice amount must be greater than zero';
  END IF;
  IF NEW.penalty < 0 THEN
    RAISE EXCEPTION 'Penalty cannot be negative';
  END IF;
  IF NEW.discount < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;
  IF (NEW.amount + NEW.penalty - NEW.discount) < 0 THEN
    RAISE EXCEPTION 'Invoice total cannot be negative';
  END IF;

  RETURN NEW;
END;
$$;

-- Fix tg_payments_prepare_mobile_sync: normalize payment_method, set verification_token, enforce deadline at request time
CREATE OR REPLACE FUNCTION public.tg_payments_prepare_mobile_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_officer_id uuid;
  v_device public.pos_devices%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' AND TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;

  IF NEW.payment_method IS NOT NULL THEN
    NEW.payment_method := lower(btrim(NEW.payment_method));
    IF NEW.payment_method = 'bank' THEN
      NEW.payment_method := 'bank_transfer';
    END IF;
  END IF;

  IF NEW.verification_token IS NULL OR btrim(NEW.verification_token) = '' THEN
    NEW.verification_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  END IF;

  IF NEW.received_at IS NULL THEN
    NEW.received_at := now();
  END IF;

  IF NEW.officer_id IS NULL AND v_uid IS NOT NULL THEN
    SELECT id INTO v_officer_id
      FROM public.officers
     WHERE user_id = v_uid
     LIMIT 1;
    NEW.officer_id := v_officer_id;
  ELSE
    v_officer_id := NEW.officer_id;
  END IF;

  IF NEW.business_id IS NULL AND NEW.invoice_id IS NOT NULL THEN
    SELECT business_id INTO NEW.business_id
      FROM public.invoices
     WHERE id = NEW.invoice_id;
  END IF;

  -- On new payment insertion, enforce device approval, lock, assignment, and request-time handover deadline
  IF TG_OP = 'INSERT' THEN
    IF NEW.amount IS NULL OR NEW.amount <= 0 THEN
      RAISE EXCEPTION 'Payment amount must be greater than zero';
    END IF;

    IF v_officer_id IS NOT NULL THEN
      PERFORM private.assert_officer_not_overdue(v_officer_id);
    END IF;

    IF NEW.device_id IS NOT NULL THEN
      SELECT * INTO v_device
        FROM public.pos_devices
       WHERE id = NEW.device_id
       LIMIT 1;

      IF v_device.id IS NULL THEN
        RAISE EXCEPTION 'POS device not found';
      END IF;

      IF v_device.status <> 'active' OR v_device.approved_at IS NULL THEN
        RAISE EXCEPTION 'Device is not approved or active';
      END IF;

      IF COALESCE(v_device.locked, false) THEN
        RAISE EXCEPTION 'POS device is locked: %', COALESCE(v_device.lock_reason, 'handover required');
      END IF;

      IF v_device.assigned_officer_id IS NOT NULL THEN
        PERFORM private.assert_officer_not_overdue(v_device.assigned_officer_id);
      END IF;

      IF v_uid IS NOT NULL
         AND v_device.assigned_officer_id IS NOT NULL
         AND v_officer_id IS NOT NULL
         AND v_device.assigned_officer_id IS DISTINCT FROM v_officer_id
         AND NOT private.is_admin_or_super(v_uid) THEN
        RAISE EXCEPTION 'This POS device is not assigned to the logged-in officer';
      END IF;

      NEW.sync_status := COALESCE(NULLIF(NEW.sync_status, ''), 'synced');
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Fix tg_payments_sync_invoice: ONLY recalculate invoice totals (no duplicate device cash updates!)
CREATE OR REPLACE FUNCTION public.tg_payments_sync_invoice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.invoice_id IS NOT NULL THEN
      PERFORM public.recalc_invoice_totals(OLD.invoice_id);
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.invoice_id IS NOT NULL THEN
    PERFORM public.recalc_invoice_totals(NEW.invoice_id);
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.invoice_id IS DISTINCT FROM NEW.invoice_id AND OLD.invoice_id IS NOT NULL THEN
    PERFORM public.recalc_invoice_totals(OLD.invoice_id);
  END IF;

  RETURN NEW;
END;
$$;

-- Fix tg_payments_update_device_cash: recalculate device cash ledger cleanly from unsettled cash payments
CREATE OR REPLACE FUNCTION public.tg_payments_update_device_cash()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.device_id IS NOT NULL THEN
    IF TG_OP = 'DELETE' OR OLD.device_id IS DISTINCT FROM NEW.device_id THEN
      PERFORM public.recalc_device_cash(OLD.device_id);
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.device_id IS NOT NULL THEN
    PERFORM public.recalc_device_cash(NEW.device_id);
    IF TG_OP = 'INSERT' THEN
      UPDATE public.pos_devices
         SET last_seen = now(),
             online_status = 'online',
             current_lat = COALESCE(NEW.gps_lat, current_lat),
             current_lng = COALESCE(NEW.gps_lng, current_lng)
       WHERE id = NEW.device_id;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Remove duplicate soft-delete trigger now handled uniformly by tg_payments_sync_invoice + tg_payments_update_device_cash
DROP TRIGGER IF EXISTS payments_soft_delete_sync ON public.payments;

-- Reattach payment & invoice triggers cleanly
DROP TRIGGER IF EXISTS trg_invoices_set_defaults ON public.invoices;
CREATE TRIGGER trg_invoices_set_defaults
BEFORE INSERT OR UPDATE ON public.invoices
FOR EACH ROW EXECUTE FUNCTION public.tg_invoices_set_defaults();

DROP TRIGGER IF EXISTS trg_payments_prepare_mobile_sync ON public.payments;
CREATE TRIGGER trg_payments_prepare_mobile_sync
BEFORE INSERT OR UPDATE ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.tg_payments_prepare_mobile_sync();

DROP TRIGGER IF EXISTS trg_payments_autolink_invoice ON public.payments;
CREATE TRIGGER trg_payments_autolink_invoice
BEFORE INSERT OR UPDATE ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.tg_payments_autolink_invoice();

DROP TRIGGER IF EXISTS trg_payments_sync_invoice ON public.payments;
CREATE TRIGGER trg_payments_sync_invoice
AFTER INSERT OR UPDATE OR DELETE ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.tg_payments_sync_invoice();

DROP TRIGGER IF EXISTS trg_payments_update_device_cash ON public.payments;
CREATE TRIGGER trg_payments_update_device_cash
AFTER INSERT OR UPDATE OR DELETE ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.tg_payments_update_device_cash();

-- ============================================================================
-- 4. PRESERVED & HARDENED RPCs + ATOMIC V2 OPERATIONS
-- ============================================================================

-- Fix set_officer_handover_deadline (allow super_admin + administrator, audit log)
CREATE OR REPLACE FUNCTION public.set_officer_handover_deadline(p_officer_id uuid, p_deadline timestamptz)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old timestamptz;
BEGIN
  IF v_uid IS NOT NULL AND NOT private.is_admin_or_super(v_uid) THEN
    RAISE EXCEPTION 'Only administrators can set handover deadlines' USING ERRCODE = '42501';
  END IF;

  SELECT handover_deadline INTO v_old FROM public.officers WHERE id = p_officer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Officer not found';
  END IF;

  UPDATE public.officers SET handover_deadline = p_deadline WHERE id = p_officer_id;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, old_value, new_value)
  VALUES (
    v_uid,
    'set_handover_deadline',
    'officers',
    p_officer_id::text,
    jsonb_build_object('handover_deadline', v_old),
    jsonb_build_object('handover_deadline', p_deadline)
  );
END;
$$;

-- Fix unlock_device_admin (allow super_admin + administrator, audit log)
CREATE OR REPLACE FUNCTION public.unlock_device_admin(p_device_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_dev public.pos_devices%ROWTYPE;
BEGIN
  IF v_uid IS NOT NULL AND NOT private.is_admin_or_super(v_uid) THEN
    RAISE EXCEPTION 'Only administrators can unlock devices' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_dev FROM public.pos_devices WHERE id = p_device_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Device not found';
  END IF;

  UPDATE public.pos_devices
     SET locked = false, lock_reason = NULL, locked_at = NULL
   WHERE id = p_device_id;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, old_value, new_value)
  VALUES (
    v_uid,
    'unlock_device',
    'pos_devices',
    p_device_id::text,
    jsonb_build_object('locked', v_dev.locked, 'lock_reason', v_dev.lock_reason),
    jsonb_build_object('locked', false, 'lock_reason', null)
  );
END;
$$;

-- Fix confirm_handover_admin: settlement boundary ledger (never wipes concurrent new payments!), idempotent, allows super_admin
CREATE OR REPLACE FUNCTION public.confirm_handover_admin(p_handover_id uuid, p_next_deadline timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ho public.cash_handovers%ROWTYPE;
  v_cutoff timestamptz;
  v_settled_sum numeric := 0;
  v_settled_count integer := 0;
BEGIN
  IF v_uid IS NOT NULL AND NOT private.is_admin_or_super(v_uid) THEN
    RAISE EXCEPTION 'Only administrators can confirm handovers' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ho FROM public.cash_handovers WHERE id = p_handover_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Handover record not found';
  END IF;

  -- Idempotent guard: already confirmed handovers must not double-settle
  IF v_ho.status = 'approved' THEN
    RETURN;
  END IF;

  v_cutoff := COALESCE(v_ho.settled_before, clock_timestamp());

  IF v_ho.device_id IS NOT NULL THEN
    PERFORM 1 FROM public.pos_devices WHERE id = v_ho.device_id FOR UPDATE;

    WITH settled AS (
      UPDATE public.payments
         SET handover_id = v_ho.id
       WHERE device_id = v_ho.device_id
         AND deleted_at IS NULL
         AND handover_id IS NULL
         AND lower(COALESCE(payment_method, '')) = 'cash'
         AND lower(COALESCE(status, 'success')) IN ('success', 'completed', 'paid')
         AND received_at <= v_cutoff
       RETURNING amount
    )
    SELECT COALESCE(SUM(amount), 0), COUNT(*)::integer
      INTO v_settled_sum, v_settled_count
      FROM settled;

    UPDATE public.pos_devices
       SET locked = false, lock_reason = NULL, locked_at = NULL
     WHERE id = v_ho.device_id;

    PERFORM public.recalc_device_cash(v_ho.device_id);
  END IF;

  UPDATE public.cash_handovers
     SET status = 'approved',
         supervisor_id = COALESCE(v_uid, supervisor_id),
         confirmed_by = COALESCE(v_uid, supervisor_id),
         confirmed_at = clock_timestamp(),
         settled_before = v_cutoff,
         settled_payment_count = v_settled_count,
         next_deadline = p_next_deadline
   WHERE id = p_handover_id;

  IF v_ho.officer_id IS NOT NULL THEN
    UPDATE public.officers
       SET handover_deadline = p_next_deadline
     WHERE id = v_ho.officer_id;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, old_value, new_value)
  VALUES (
    v_uid,
    'confirm_handover',
    'cash_handovers',
    p_handover_id::text,
    jsonb_build_object('status', v_ho.status, 'expected_amount', v_ho.expected_amount),
    jsonb_build_object(
      'status', 'approved',
      'actual_amount', v_ho.actual_amount,
      'settled_cash', v_settled_sum,
      'settled_payment_count', v_settled_count,
      'settled_before', v_cutoff,
      'next_deadline', p_next_deadline
    )
  );

  INSERT INTO public.notifications (title, message, category, is_read)
  VALUES (
    'Handover confirmed',
    'Cash received (UGX ' || to_char(COALESCE(v_ho.actual_amount, 0), 'FM999,999,999') || '); settled period cleared and device unlocked.',
    'handover',
    false
  );
END;
$$;

-- Atomic admin collect & confirm handover (with idempotency key and settlement boundary)
CREATE OR REPLACE FUNCTION public.admin_collect_handover_atomic(
  p_caller uuid,
  p_device_id uuid,
  p_officer_id uuid DEFAULT NULL,
  p_actual_amount numeric DEFAULT 0,
  p_next_deadline timestamptz DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_correlation_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_dev public.pos_devices%ROWTYPE;
  v_officer_id uuid;
  v_existing public.cash_handovers%ROWTYPE;
  v_cutoff timestamptz := clock_timestamp();
  v_expected numeric := 0;
  v_handover public.cash_handovers%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;

  IF NOT private.is_admin_or_super(p_caller) THEN
    RAISE EXCEPTION 'Only administrators can collect cash handovers' USING ERRCODE = '42501';
  END IF;

  IF p_actual_amount IS NULL OR p_actual_amount < 0 THEN
    RAISE EXCEPTION 'Actual amount cannot be negative';
  END IF;

  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    SELECT * INTO v_existing
      FROM public.cash_handovers
     WHERE idempotency_key = btrim(p_idempotency_key)
     LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotent_replay', true,
        'handover_id', v_existing.id,
        'reset_amount', v_existing.expected_amount,
        'actual_amount', v_existing.actual_amount,
        'difference', v_existing.difference,
        'settled_before', v_existing.settled_before
      );
    END IF;
  END IF;

  SELECT * INTO v_dev FROM public.pos_devices WHERE id = p_device_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Device not found';
  END IF;

  v_officer_id := COALESCE(p_officer_id, v_dev.assigned_officer_id);
  IF v_officer_id IS NULL THEN
    RAISE EXCEPTION 'Device is not assigned to an officer';
  END IF;

  -- Compute unsettled cash strictly up to v_cutoff
  SELECT COALESCE(SUM(amount), 0)
    INTO v_expected
    FROM public.payments
   WHERE device_id = p_device_id
     AND deleted_at IS NULL
     AND handover_id IS NULL
     AND lower(COALESCE(payment_method, '')) = 'cash'
     AND lower(COALESCE(status, 'success')) IN ('success', 'completed', 'paid')
     AND received_at <= v_cutoff;

  INSERT INTO public.cash_handovers (
    officer_id,
    device_id,
    opening_balance,
    collected_amount,
    expected_amount,
    actual_amount,
    status,
    supervisor_id,
    notes,
    settled_before,
    idempotency_key
  )
  VALUES (
    v_officer_id,
    p_device_id,
    0,
    v_expected,
    v_expected,
    p_actual_amount,
    'pending',
    p_caller,
    COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), 'Admin-initiated collection'),
    v_cutoff,
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), '')
  )
  RETURNING * INTO v_handover;

  PERFORM public.confirm_handover_admin(v_handover.id, p_next_deadline);

  SELECT * INTO v_handover FROM public.cash_handovers WHERE id = v_handover.id;

  IF p_correlation_id IS NOT NULL THEN
    UPDATE public.audit_logs
       SET correlation_id = p_correlation_id
     WHERE table_name = 'cash_handovers'
       AND record_id = v_handover.id::text
       AND correlation_id IS NULL;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent_replay', false,
    'handover_id', v_handover.id,
    'reset_amount', v_expected,
    'actual_amount', v_handover.actual_amount,
    'difference', v_handover.difference,
    'settled_before', v_cutoff
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_collect_handover_atomic(uuid, uuid, uuid, numeric, timestamptz, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_collect_handover_atomic(uuid, uuid, uuid, numeric, timestamptz, text, text, text) TO service_role;

-- Harden mobile_issue_invoice (preserve exact 9-arg signature)
CREATE OR REPLACE FUNCTION public.mobile_issue_invoice(
  p_business_id uuid,
  p_tax_type text,
  p_amount numeric,
  p_penalty numeric DEFAULT 0,
  p_discount numeric DEFAULT 0,
  p_due_date timestamp with time zone DEFAULT NULL,
  p_financial_year text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_assessment_number text DEFAULT NULL
)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_officer_id uuid;
  v_biz public.businesses%ROWTYPE;
  v_invoice public.invoices;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Login required to issue invoice';
  END IF;

  IF NOT private.is_operational_staff(v_uid) THEN
    RAISE EXCEPTION 'Only authorized staff can issue invoices';
  END IF;

  IF NOT public.system_access_allowed() THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_officer_id FROM public.officers WHERE user_id = v_uid LIMIT 1;
  IF v_officer_id IS NOT NULL THEN
    PERFORM private.assert_officer_not_overdue(v_officer_id);
  END IF;

  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'Taxpayer/business is required';
  END IF;

  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Taxpayer/business not found';
  END IF;

  IF p_tax_type IS NULL OR btrim(p_tax_type) = '' THEN
    RAISE EXCEPTION 'Tax type is required';
  END IF;

  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Invoice amount must be greater than zero';
  END IF;
  IF COALESCE(p_penalty, 0) < 0 OR COALESCE(p_discount, 0) < 0 THEN
    RAISE EXCEPTION 'Penalty and discount cannot be negative';
  END IF;
  IF (p_amount + COALESCE(p_penalty, 0) - COALESCE(p_discount, 0)) <= 0 THEN
    RAISE EXCEPTION 'Invoice total must be greater than zero';
  END IF;

  INSERT INTO public.invoices (
    business_id,
    tax_type,
    amount,
    penalty,
    discount,
    due_date,
    financial_year,
    notes,
    assessment_number,
    issued_by
  )
  VALUES (
    p_business_id,
    btrim(p_tax_type),
    p_amount,
    COALESCE(p_penalty, 0),
    COALESCE(p_discount, 0),
    p_due_date,
    p_financial_year,
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    NULLIF(btrim(COALESCE(p_assessment_number, '')), ''),
    v_uid
  )
  RETURNING * INTO v_invoice;

  RETURN v_invoice;
END;
$$;

-- Harden mobile_record_payment (preserve exact 10-arg signature)
CREATE OR REPLACE FUNCTION public.mobile_record_payment(
  p_amount numeric,
  p_payment_method text,
  p_invoice_id uuid DEFAULT NULL,
  p_business_id uuid DEFAULT NULL,
  p_device_id uuid DEFAULT NULL,
  p_reference_number text DEFAULT NULL,
  p_receipt_number text DEFAULT NULL,
  p_gps_lat numeric DEFAULT NULL,
  p_gps_lng numeric DEFAULT NULL,
  p_paid_at timestamp with time zone DEFAULT NULL
)
RETURNS public.payments
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_officer_id uuid;
  v_business_id uuid;
  v_invoice public.invoices%ROWTYPE;
  v_device public.pos_devices%ROWTYPE;
  v_payment public.payments;
  v_receipt text;
  v_method text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Login required to record payment';
  END IF;

  IF NOT private.is_operational_staff(v_uid) THEN
    RAISE EXCEPTION 'Not authorized to record payments' USING ERRCODE = '42501';
  END IF;

  IF NOT public.system_access_allowed() THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero';
  END IF;

  IF p_payment_method IS NULL OR btrim(p_payment_method) = '' THEN
    RAISE EXCEPTION 'Payment method is required';
  END IF;

  v_method := lower(btrim(p_payment_method));
  IF v_method = 'bank' THEN
    v_method := 'bank_transfer';
  END IF;
  IF v_method NOT IN ('cash', 'mobile_money', 'bank_transfer', 'card', 'pos') THEN
    RAISE EXCEPTION 'Unsupported payment method: %', p_payment_method;
  END IF;

  SELECT id INTO v_officer_id FROM public.officers WHERE user_id = v_uid LIMIT 1;
  IF v_officer_id IS NULL AND NOT private.is_admin_or_super(v_uid) THEN
    RAISE EXCEPTION 'This login is not linked to an officer profile';
  END IF;

  IF v_officer_id IS NOT NULL THEN
    PERFORM private.assert_officer_not_overdue(v_officer_id);
  END IF;

  IF p_device_id IS NOT NULL THEN
    SELECT * INTO v_device FROM public.pos_devices WHERE id = p_device_id LIMIT 1;
    IF v_device.id IS NULL THEN
      RAISE EXCEPTION 'POS device not found';
    END IF;
    IF v_device.status <> 'active' OR v_device.approved_at IS NULL THEN
      RAISE EXCEPTION 'POS device is not approved';
    END IF;
    IF v_device.assigned_officer_id IS DISTINCT FROM v_officer_id
       AND NOT private.is_admin_or_super(v_uid) THEN
      RAISE EXCEPTION 'This POS device is not assigned to the logged-in officer';
    END IF;
    IF COALESCE(v_device.locked, false) THEN
      RAISE EXCEPTION 'POS device is locked: %', COALESCE(v_device.lock_reason, 'handover required');
    END IF;
  END IF;

  IF p_invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice not found';
    END IF;
    IF p_business_id IS NOT NULL AND v_invoice.business_id IS DISTINCT FROM p_business_id THEN
      RAISE EXCEPTION 'Invoice does not belong to the specified taxpayer';
    END IF;
  END IF;

  v_business_id := COALESCE(p_business_id, v_invoice.business_id);
  v_receipt := NULLIF(btrim(COALESCE(p_receipt_number, '')), '');
  IF v_receipt IS NULL THEN
    v_receipt := 'RC-' || to_char(now() AT TIME ZONE 'Africa/Kampala', 'YYYY') || '-' || lpad(nextval('public.receipt_seq')::text, 6, '0');
  END IF;

  INSERT INTO public.payments (
    receipt_number, invoice_id, business_id, officer_id, device_id,
    amount, payment_method, reference_number, gps_lat, gps_lng,
    status, sync_status, paid_at
  )
  VALUES (
    v_receipt, p_invoice_id, v_business_id, v_officer_id, p_device_id,
    p_amount, v_method,
    NULLIF(btrim(COALESCE(p_reference_number, '')), ''),
    p_gps_lat, p_gps_lng, 'success', 'synced',
    COALESCE(p_paid_at, now())
  )
  RETURNING * INTO v_payment;

  RETURN v_payment;
END;
$$;

-- Service-role atomic invoice issuance v2 with durable idempotency & device/deadline verification
CREATE OR REPLACE FUNCTION public.issue_invoice_v2(
  p_caller uuid,
  p_business_id uuid,
  p_tax_type text,
  p_amount numeric,
  p_penalty numeric DEFAULT 0,
  p_discount numeric DEFAULT 0,
  p_due_date timestamptz DEFAULT NULL,
  p_financial_year text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_assessment_number text DEFAULT NULL,
  p_device_id uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_correlation_id text DEFAULT NULL
)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.invoices%ROWTYPE;
  v_officer_id uuid;
  v_device public.pos_devices%ROWTYPE;
  v_biz public.businesses%ROWTYPE;
  v_invoice public.invoices%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;

  IF p_caller IS NULL OR NOT private.is_operational_staff(p_caller) THEN
    RAISE EXCEPTION 'Only authorized staff can issue invoices' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.system_control WHERE id = true AND NOT locked FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    SELECT * INTO v_existing
      FROM public.invoices
     WHERE idempotency_key = btrim(p_idempotency_key)
     LIMIT 1;
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  SELECT id INTO v_officer_id FROM public.officers WHERE user_id = p_caller LIMIT 1;
  IF v_officer_id IS NOT NULL THEN
    PERFORM private.assert_officer_not_overdue(v_officer_id);
  END IF;

  IF p_device_id IS NOT NULL THEN
    SELECT * INTO v_device FROM public.pos_devices WHERE id = p_device_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'POS device not found';
    END IF;
    IF v_device.status <> 'active' OR v_device.approved_at IS NULL THEN
      RAISE EXCEPTION 'Device is not approved';
    END IF;
    IF COALESCE(v_device.locked, false) THEN
      RAISE EXCEPTION 'Device is locked: %', COALESCE(v_device.lock_reason, 'handover required');
    END IF;
    IF v_device.assigned_officer_id IS DISTINCT FROM v_officer_id AND NOT private.is_admin_or_super(p_caller) THEN
      RAISE EXCEPTION 'Device is not assigned to this officer';
    END IF;
  END IF;

  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Taxpayer not found';
  END IF;

  IF p_tax_type IS NULL OR btrim(p_tax_type) = '' THEN
    RAISE EXCEPTION 'Tax type is required';
  END IF;
  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Invoice amount must be greater than zero';
  END IF;
  IF COALESCE(p_penalty, 0) < 0 OR COALESCE(p_discount, 0) < 0 THEN
    RAISE EXCEPTION 'Penalty and discount cannot be negative';
  END IF;
  IF (p_amount + COALESCE(p_penalty, 0) - COALESCE(p_discount, 0)) <= 0 THEN
    RAISE EXCEPTION 'Invoice total must be greater than zero';
  END IF;

  INSERT INTO public.invoices (
    business_id, tax_type, amount, penalty, discount,
    due_date, financial_year, notes, assessment_number,
    issued_by, idempotency_key
  )
  VALUES (
    p_business_id,
    btrim(p_tax_type),
    p_amount,
    COALESCE(p_penalty, 0),
    COALESCE(p_discount, 0),
    p_due_date,
    p_financial_year,
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    NULLIF(btrim(COALESCE(p_assessment_number, '')), ''),
    p_caller,
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), '')
  )
  RETURNING * INTO v_invoice;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, correlation_id, new_value)
  VALUES (
    p_caller,
    'issue_invoice',
    'invoices',
    v_invoice.id::text,
    p_correlation_id,
    jsonb_build_object(
      'invoice_number', v_invoice.invoice_number,
      'business_id', v_invoice.business_id,
      'tax_type', v_invoice.tax_type,
      'amount', v_invoice.amount,
      'penalty', v_invoice.penalty,
      'discount', v_invoice.discount,
      'device_id', p_device_id
    )
  );

  RETURN v_invoice;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_invoice_v2(uuid, uuid, text, numeric, numeric, numeric, timestamptz, text, text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_invoice_v2(uuid, uuid, text, numeric, numeric, numeric, timestamptz, text, text, text, uuid, text, text) TO service_role;

-- Service-role atomic payment recording v2 with durable idempotency & strict validation
CREATE OR REPLACE FUNCTION public.record_payment_v2(
  p_caller uuid,
  p_amount numeric,
  p_payment_method text,
  p_invoice_id uuid DEFAULT NULL,
  p_business_id uuid DEFAULT NULL,
  p_device_id uuid DEFAULT NULL,
  p_reference_number text DEFAULT NULL,
  p_receipt_number text DEFAULT NULL,
  p_gps_lat numeric DEFAULT NULL,
  p_gps_lng numeric DEFAULT NULL,
  p_paid_at timestamptz DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_correlation_id text DEFAULT NULL
)
RETURNS public.payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.payments%ROWTYPE;
  v_officer_id uuid;
  v_device public.pos_devices%ROWTYPE;
  v_invoice public.invoices%ROWTYPE;
  v_business_id uuid;
  v_method text;
  v_receipt text;
  v_payment public.payments%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;

  IF p_caller IS NULL OR NOT private.is_operational_staff(p_caller) THEN
    RAISE EXCEPTION 'Not authorized to record payments' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.system_control WHERE id = true AND NOT locked FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    SELECT * INTO v_existing
      FROM public.payments
     WHERE idempotency_key = btrim(p_idempotency_key)
     LIMIT 1;
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero';
  END IF;

  v_method := lower(btrim(COALESCE(p_payment_method, '')));
  IF v_method = 'bank' THEN
    v_method := 'bank_transfer';
  END IF;
  IF v_method NOT IN ('cash', 'mobile_money', 'bank_transfer', 'card', 'pos') THEN
    RAISE EXCEPTION 'Unsupported payment method';
  END IF;

  SELECT id INTO v_officer_id FROM public.officers WHERE user_id = p_caller LIMIT 1;
  IF v_officer_id IS NULL AND NOT private.is_admin_or_super(p_caller) THEN
    RAISE EXCEPTION 'This login is not linked to an officer profile';
  END IF;

  IF v_officer_id IS NOT NULL THEN
    PERFORM private.assert_officer_not_overdue(v_officer_id);
  END IF;

  IF p_device_id IS NOT NULL THEN
    SELECT * INTO v_device FROM public.pos_devices WHERE id = p_device_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'POS device not found';
    END IF;
    IF v_device.status <> 'active' OR v_device.approved_at IS NULL THEN
      RAISE EXCEPTION 'Device is not approved';
    END IF;
    IF COALESCE(v_device.locked, false) THEN
      RAISE EXCEPTION 'POS device is locked: %', COALESCE(v_device.lock_reason, 'handover required');
    END IF;
    IF v_device.assigned_officer_id IS DISTINCT FROM v_officer_id AND NOT private.is_admin_or_super(p_caller) THEN
      RAISE EXCEPTION 'This POS device is not assigned to the logged-in officer';
    END IF;
    IF v_device.assigned_officer_id IS NOT NULL THEN
      PERFORM private.assert_officer_not_overdue(v_device.assigned_officer_id);
    END IF;
  END IF;

  IF p_invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice not found';
    END IF;
    IF v_invoice.status = 'voided' THEN
      RAISE EXCEPTION 'Cannot record payment against a voided invoice';
    END IF;
    IF p_business_id IS NOT NULL AND v_invoice.business_id IS DISTINCT FROM p_business_id THEN
      RAISE EXCEPTION 'Invoice does not belong to the specified taxpayer';
    END IF;
  END IF;

  v_business_id := COALESCE(p_business_id, v_invoice.business_id);

  v_receipt := NULLIF(btrim(COALESCE(p_receipt_number, '')), '');
  IF v_receipt IS NULL THEN
    v_receipt := 'RC-' || to_char(now() AT TIME ZONE 'Africa/Kampala', 'YYYY') || '-' || lpad(nextval('public.receipt_seq')::text, 6, '0');
  END IF;

  INSERT INTO public.payments (
    receipt_number, invoice_id, business_id, officer_id, device_id,
    amount, payment_method, reference_number, gps_lat, gps_lng,
    status, sync_status, paid_at, idempotency_key
  )
  VALUES (
    v_receipt,
    p_invoice_id,
    v_business_id,
    v_officer_id,
    p_device_id,
    p_amount,
    v_method,
    NULLIF(btrim(COALESCE(p_reference_number, '')), ''),
    p_gps_lat,
    p_gps_lng,
    'success',
    'synced',
    COALESCE(p_paid_at, now()),
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), '')
  )
  RETURNING * INTO v_payment;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, correlation_id, new_value)
  VALUES (
    p_caller,
    'record_payment',
    'payments',
    v_payment.id::text,
    p_correlation_id,
    jsonb_build_object(
      'receipt_number', v_payment.receipt_number,
      'invoice_id', v_payment.invoice_id,
      'amount', v_payment.amount,
      'payment_method', v_payment.payment_method,
      'device_id', v_payment.device_id
    )
  );

  RETURN v_payment;
END;
$$;

REVOKE ALL ON FUNCTION public.record_payment_v2(uuid, numeric, text, uuid, uuid, uuid, text, text, numeric, numeric, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_v2(uuid, numeric, text, uuid, uuid, uuid, text, text, numeric, numeric, timestamptz, text, text) TO service_role;

-- Atomic bank transfer submission, confirmation, and rejection
CREATE OR REPLACE FUNCTION public.submit_bank_transfer_atomic(
  p_caller uuid,
  p_bank_name text,
  p_amount numeric,
  p_transaction_reference text DEFAULT NULL,
  p_invoice_id uuid DEFAULT NULL,
  p_business_id uuid DEFAULT NULL,
  p_account_name text DEFAULT '—',
  p_account_number text DEFAULT '—',
  p_bank_code text DEFAULT NULL,
  p_proof_document_url text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_auto_confirm boolean DEFAULT false,
  p_correlation_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_officer_id uuid;
  v_invoice public.invoices%ROWTYPE;
  v_business_id uuid;
  v_payment public.payments%ROWTYPE;
  v_transfer public.bank_transfers%ROWTYPE;
  v_pay_status text;
  v_tr_status text;
  v_confirmed_at timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;

  IF p_caller IS NULL OR NOT private.is_operational_staff(p_caller) THEN
    RAISE EXCEPTION 'Only authorized staff can submit bank transfers' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.system_control WHERE id = true AND NOT locked FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive';
  END IF;

  IF p_invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice not found';
    END IF;
    IF p_business_id IS NOT NULL AND v_invoice.business_id IS DISTINCT FROM p_business_id THEN
      RAISE EXCEPTION 'Invoice does not belong to specified taxpayer';
    END IF;
  END IF;

  v_business_id := COALESCE(p_business_id, v_invoice.business_id);
  SELECT id INTO v_officer_id FROM public.officers WHERE user_id = p_caller LIMIT 1;

  IF p_auto_confirm AND private.is_admin_or_super(p_caller) THEN
    v_pay_status := 'success';
    v_tr_status := 'confirmed';
    v_confirmed_at := now();
  ELSE
    v_pay_status := 'pending';
    v_tr_status := 'pending';
    v_confirmed_at := NULL;
  END IF;

  INSERT INTO public.payments (
    invoice_id, business_id, officer_id, amount,
    payment_method, reference_number, status, sync_status, paid_at
  )
  VALUES (
    p_invoice_id,
    v_business_id,
    v_officer_id,
    p_amount,
    'bank_transfer',
    NULLIF(btrim(COALESCE(p_transaction_reference, '')), ''),
    v_pay_status,
    'synced',
    now()
  )
  RETURNING * INTO v_payment;

  INSERT INTO public.bank_transfers (
    payment_id, invoice_id, business_id, officer_id, submitted_by,
    account_name, account_number, bank_name, bank_code,
    transaction_reference, amount, proof_document_url, notes,
    status, confirmed_at
  )
  VALUES (
    v_payment.id,
    COALESCE(p_invoice_id, v_payment.invoice_id),
    COALESCE(v_business_id, v_payment.business_id),
    v_officer_id,
    p_caller,
    COALESCE(NULLIF(btrim(COALESCE(p_account_name, '')), ''), '—'),
    COALESCE(NULLIF(btrim(COALESCE(p_account_number, '')), ''), '—'),
    btrim(p_bank_name),
    NULLIF(btrim(COALESCE(p_bank_code, '')), ''),
    COALESCE(NULLIF(btrim(COALESCE(p_transaction_reference, '')), ''), v_payment.receipt_number),
    p_amount,
    NULLIF(btrim(COALESCE(p_proof_document_url, '')), ''),
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    v_tr_status,
    v_confirmed_at
  )
  RETURNING * INTO v_transfer;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, correlation_id, new_value)
  VALUES (
    p_caller,
    'submit_bank_transfer',
    'bank_transfers',
    v_transfer.id::text,
    p_correlation_id,
    jsonb_build_object('transfer_id', v_transfer.id, 'payment_id', v_payment.id, 'amount', p_amount, 'status', v_tr_status)
  );

  RETURN jsonb_build_object(
    'success', true,
    'transfer_id', v_transfer.id,
    'payment_id', v_payment.id,
    'receipt_number', v_payment.receipt_number,
    'status', v_tr_status
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_bank_transfer_atomic(
  p_caller uuid,
  p_transfer_id uuid,
  p_transaction_reference text DEFAULT NULL,
  p_proof_document_url text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_correlation_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tr public.bank_transfers%ROWTYPE;
  v_payment public.payments%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;

  IF NOT private.is_admin_or_super(p_caller) THEN
    RAISE EXCEPTION 'Only administrators can confirm bank transfers' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_tr FROM public.bank_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bank transfer not found';
  END IF;

  IF v_tr.status = 'rejected' THEN
    RAISE EXCEPTION 'Rejected bank transfer cannot be confirmed';
  END IF;

  IF v_tr.status = 'confirmed' AND v_tr.payment_id IS NOT NULL THEN
    SELECT * INTO v_payment FROM public.payments WHERE id = v_tr.payment_id;
    RETURN jsonb_build_object('success', true, 'receipt_number', v_payment.receipt_number);
  END IF;

  UPDATE public.bank_transfers
     SET status = 'confirmed',
         confirmed_at = COALESCE(confirmed_at, now()),
         reviewed_by = p_caller,
         transaction_reference = COALESCE(NULLIF(btrim(COALESCE(p_transaction_reference, '')), ''), transaction_reference),
         proof_document_url = COALESCE(NULLIF(btrim(COALESCE(p_proof_document_url, '')), ''), proof_document_url),
         admin_notes = COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), admin_notes),
         notes = COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), notes)
   WHERE id = p_transfer_id
   RETURNING * INTO v_tr;

  IF v_tr.payment_id IS NOT NULL THEN
    UPDATE public.payments
       SET status = 'success',
           payment_method = 'bank_transfer',
           reference_number = COALESCE(v_tr.transaction_reference, reference_number)
     WHERE id = v_tr.payment_id
     RETURNING * INTO v_payment;
  ELSE
    INSERT INTO public.payments (
      invoice_id, business_id, officer_id, amount,
      payment_method, reference_number, status, sync_status, paid_at
    )
    VALUES (
      v_tr.invoice_id, v_tr.business_id, v_tr.officer_id, v_tr.amount,
      'bank_transfer', v_tr.transaction_reference, 'success', 'synced', now()
    )
    RETURNING * INTO v_payment;

    UPDATE public.bank_transfers SET payment_id = v_payment.id WHERE id = v_tr.id;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, correlation_id, new_value)
  VALUES (
    p_caller,
    'confirm_bank_transfer',
    'bank_transfers',
    v_tr.id::text,
    p_correlation_id,
    jsonb_build_object('payment_id', v_payment.id, 'receipt_number', v_payment.receipt_number, 'amount', v_tr.amount)
  );

  RETURN jsonb_build_object('success', true, 'receipt_number', v_payment.receipt_number);
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_bank_transfer_atomic(
  p_caller uuid,
  p_transfer_id uuid,
  p_notes text DEFAULT NULL,
  p_correlation_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tr public.bank_transfers%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;

  IF NOT private.is_admin_or_super(p_caller) THEN
    RAISE EXCEPTION 'Only administrators can reject bank transfers' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_tr FROM public.bank_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bank transfer not found';
  END IF;

  UPDATE public.bank_transfers
     SET status = 'rejected',
         reviewed_by = p_caller,
         admin_notes = COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), admin_notes),
         notes = COALESCE(NULLIF(btrim(COALESCE(p_notes, '')), ''), notes)
   WHERE id = p_transfer_id;

  IF v_tr.payment_id IS NOT NULL THEN
    UPDATE public.payments
       SET status = 'failed'
     WHERE id = v_tr.payment_id;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, correlation_id, reason, new_value)
  VALUES (
    p_caller,
    'reject_bank_transfer',
    'bank_transfers',
    v_tr.id::text,
    p_correlation_id,
    p_notes,
    jsonb_build_object('status', 'rejected', 'payment_id', v_tr.payment_id)
  );

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.submit_bank_transfer_atomic(uuid, text, numeric, text, uuid, uuid, text, text, text, text, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_bank_transfer_atomic(uuid, text, numeric, text, uuid, uuid, text, text, text, text, text, boolean, text) TO service_role;

REVOKE ALL ON FUNCTION public.confirm_bank_transfer_atomic(uuid, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_bank_transfer_atomic(uuid, uuid, text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.reject_bank_transfer_atomic(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reject_bank_transfer_atomic(uuid, uuid, text, text) TO service_role;

-- Device heartbeat with coordinate range checks & anti-stale-location ordering
CREATE OR REPLACE FUNCTION public.device_heartbeat_atomic(
  p_caller uuid,
  p_device_id uuid,
  p_latitude numeric DEFAULT NULL,
  p_longitude numeric DEFAULT NULL,
  p_accuracy numeric DEFAULT NULL,
  p_location_time timestamptz DEFAULT NULL,
  p_battery_level integer DEFAULT NULL,
  p_network_strength text DEFAULT NULL,
  p_app_version text DEFAULT NULL,
  p_sync_status text DEFAULT NULL
)
RETURNS public.pos_devices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_officer_id uuid;
  v_dev public.pos_devices%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_loc_ts timestamptz;
  v_accept_loc boolean := false;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;

  IF p_caller IS NULL OR NOT private.is_operational_staff(p_caller) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.system_control WHERE id = true AND NOT locked FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_officer_id FROM public.officers WHERE user_id = p_caller LIMIT 1;

  SELECT * INTO v_dev FROM public.pos_devices WHERE id = p_device_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'POS device not found';
  END IF;

  IF v_dev.status <> 'active' OR v_dev.approved_at IS NULL THEN
    RAISE EXCEPTION 'Device is not approved';
  END IF;

  IF v_dev.assigned_officer_id IS DISTINCT FROM v_officer_id AND NOT private.is_admin_or_super(p_caller) THEN
    RAISE EXCEPTION 'Device is not assigned to the logged-in officer';
  END IF;

  IF (p_latitude IS NOT NULL AND (p_latitude < -90 OR p_latitude > 90))
     OR (p_longitude IS NOT NULL AND (p_longitude < -180 OR p_longitude > 180)) THEN
    RAISE EXCEPTION 'Invalid GPS coordinates';
  END IF;

  IF p_accuracy IS NOT NULL AND p_accuracy < 0 THEN
    RAISE EXCEPTION 'Location accuracy cannot be negative';
  END IF;

  IF p_battery_level IS NOT NULL AND (p_battery_level < 0 OR p_battery_level > 100) THEN
    RAISE EXCEPTION 'Battery level must be between 0 and 100';
  END IF;

  IF p_latitude IS NOT NULL AND p_longitude IS NOT NULL THEN
    v_loc_ts := COALESCE(p_location_time, v_now);
    IF v_dev.location_timestamp IS NULL OR v_loc_ts >= v_dev.location_timestamp THEN
      v_accept_loc := true;
    END IF;
  END IF;

  UPDATE public.pos_devices
     SET battery_level = COALESCE(p_battery_level, battery_level),
         network_strength = COALESCE(NULLIF(btrim(COALESCE(p_network_strength, '')), ''), network_strength),
         app_version = COALESCE(NULLIF(btrim(COALESCE(p_app_version, '')), ''), app_version),
         sync_status = COALESCE(NULLIF(btrim(COALESCE(p_sync_status, '')), ''), sync_status),
         online_status = 'online',
         last_seen = v_now,
         last_heartbeat_at = v_now,
         current_lat = CASE WHEN v_accept_loc THEN p_latitude ELSE current_lat END,
         current_lng = CASE WHEN v_accept_loc THEN p_longitude ELSE current_lng END,
         location_accuracy = CASE WHEN v_accept_loc THEN COALESCE(p_accuracy, location_accuracy) ELSE location_accuracy END,
         location_timestamp = CASE WHEN v_accept_loc THEN v_loc_ts ELSE location_timestamp END
   WHERE id = p_device_id
   RETURNING * INTO v_dev;

  RETURN v_dev;
END;
$$;

REVOKE ALL ON FUNCTION public.device_heartbeat_atomic(uuid, uuid, numeric, numeric, numeric, timestamptz, integer, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.device_heartbeat_atomic(uuid, uuid, numeric, numeric, numeric, timestamptz, integer, text, text, text) TO service_role;

-- Update approve_pairing_code_admin to stamp approved_at/approved_by and prevent double approval cleanly
CREATE OR REPLACE FUNCTION public.approve_pairing_code_admin(
  p_caller uuid,
  p_code text,
  p_serial_number text,
  p_assigned_officer_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_pair public.device_pairing_codes%ROWTYPE;
  v_device_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required';
  END IF;
  IF EXISTS (SELECT 1 FROM public.system_control WHERE locked) THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
     WHERE user_id = p_caller
       AND role::text IN ('administrator', 'super_admin', 'device_user_admin')
  ) THEN
    RAISE EXCEPTION 'Only device approval administrators can approve devices';
  END IF;
  IF nullif(trim(p_serial_number), '') IS NULL THEN
    RAISE EXCEPTION 'Serial number is required';
  END IF;

  SELECT * INTO v_pair
    FROM public.device_pairing_codes
   WHERE code = p_code
   ORDER BY created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pairing code invalid or expired';
  END IF;
  IF v_pair.status <> 'pending' THEN
    RAISE EXCEPTION 'Pairing code has already been %', v_pair.status;
  END IF;
  IF v_pair.expires_at <= now() THEN
    UPDATE public.device_pairing_codes SET status = 'expired' WHERE id = v_pair.id;
    RAISE EXCEPTION 'Pairing code expired';
  END IF;

  INSERT INTO public.pos_devices (
    serial_number, imei, model, manufacturer, android_version, device_type,
    assigned_officer_id, status, online_status, sync_status, locked,
    approved_at, approved_by
  )
  VALUES (
    trim(p_serial_number), v_pair.imei, v_pair.model, v_pair.manufacturer,
    v_pair.android_version, v_pair.device_type,
    COALESCE(p_assigned_officer_id, v_pair.requested_by_officer_id),
    'active', 'offline', 'idle', false,
    now(), p_caller
  )
  RETURNING id INTO v_device_id;

  UPDATE public.device_pairing_codes
     SET status = 'approved',
         approved_device_id = v_device_id,
         approved_by = p_caller,
         approved_at = now()
   WHERE id = v_pair.id;

  INSERT INTO public.audit_logs (user_id, action, table_name, record_id, new_value)
  VALUES (
    p_caller,
    'approve_pairing',
    'pos_devices',
    v_device_id::text,
    jsonb_build_object('code', p_code, 'serial', trim(p_serial_number), 'assigned_officer_id', COALESCE(p_assigned_officer_id, v_pair.requested_by_officer_id))
  );

  RETURN v_device_id;
END;
$$;

-- Tighten get_paired_device: require authenticated staff (admin, device_user_admin, or assigned officer)
CREATE OR REPLACE FUNCTION public.get_paired_device(p_device_id uuid)
RETURNS TABLE(id uuid, serial_number text, assigned_officer_id uuid, status text, locked boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.id, d.serial_number, d.assigned_officer_id, d.status::text, d.locked
    FROM public.pos_devices d
   WHERE d.id = p_device_id
     AND public.system_access_allowed()
     AND (
       auth.role() = 'service_role'
       OR private.is_admin_or_super(auth.uid())
       OR private.has_role(auth.uid(), 'device_user_admin'::public.app_role)
       OR d.assigned_officer_id = private.current_officer_id()
     )
   LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_paired_device(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_paired_device(uuid) TO authenticated, service_role;

-- Public minimal QR verification lookup (no PII, no secrets, respects system lock)
CREATE OR REPLACE FUNCTION public.verify_public_document(
  p_kind text,
  p_identifier text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ident text := btrim(COALESCE(p_identifier, ''));
  v_inv public.invoices%ROWTYPE;
  v_pay public.payments%ROWTYPE;
  v_biz_name text;
  v_total numeric;
  v_outstanding numeric;
BEGIN
  IF NOT public.system_access_allowed() THEN
    RETURN jsonb_build_object('verified', false, 'error', 'SYSTEM_LOCKED');
  END IF;

  IF v_ident = '' OR length(v_ident) > 128 THEN
    RETURN jsonb_build_object('verified', false, 'error', 'INVALID_IDENTIFIER');
  END IF;

  IF lower(COALESCE(p_kind, '')) = 'invoice' THEN
    SELECT * INTO v_inv
      FROM public.invoices
     WHERE deleted_at IS NULL
       AND (verification_token = v_ident OR invoice_number = v_ident)
     LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('verified', false);
    END IF;

    SELECT business_name INTO v_biz_name FROM public.businesses WHERE id = v_inv.business_id;
    v_total := COALESCE(v_inv.amount, 0) + COALESCE(v_inv.penalty, 0) - COALESCE(v_inv.discount, 0);
    v_outstanding := GREATEST(v_total - COALESCE(v_inv.paid_amount, 0), 0);

    RETURN jsonb_build_object(
      'verified', true,
      'kind', 'invoice',
      'document_number', v_inv.invoice_number,
      'taxpayer_name', COALESCE(v_biz_name, 'Registered Taxpayer'),
      'tax_type', v_inv.tax_type,
      'financial_year', v_inv.financial_year,
      'total_amount', v_total,
      'paid_amount', COALESCE(v_inv.paid_amount, 0),
      'outstanding_balance', v_outstanding,
      'status', v_inv.status,
      'issued_at', v_inv.issue_date,
      'due_date', v_inv.due_date,
      'currency', 'UGX'
    );
  ELSIF lower(COALESCE(p_kind, '')) = 'receipt' THEN
    SELECT * INTO v_pay
      FROM public.payments
     WHERE deleted_at IS NULL
       AND (verification_token = v_ident OR receipt_number = v_ident)
     LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('verified', false);
    END IF;

    SELECT business_name INTO v_biz_name FROM public.businesses WHERE id = v_pay.business_id;

    RETURN jsonb_build_object(
      'verified', true,
      'kind', 'receipt',
      'document_number', v_pay.receipt_number,
      'taxpayer_name', COALESCE(v_biz_name, 'Walk-in Taxpayer'),
      'payment_method', v_pay.payment_method,
      'amount', v_pay.amount,
      'status', v_pay.status,
      'paid_at', v_pay.paid_at,
      'currency', 'UGX'
    );
  END IF;

  RETURN jsonb_build_object('verified', false, 'error', 'INVALID_KIND');
END;
$$;

REVOKE ALL ON FUNCTION public.verify_public_document(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_public_document(text, text) TO service_role;

-- ============================================================================
-- 5. HARDEN RLS POLICIES (SUPER_ADMIN + SCOPED SUPERVISOR + NO BROAD USING(true))
-- ============================================================================

-- Remove anonymous table SELECT grants left by earlier migrations
REVOKE SELECT ON public.device_pairing_codes FROM anon;
REVOKE SELECT ON public.pos_devices FROM anon;
DROP POLICY IF EXISTS "device lookup via approved pairing" ON public.pos_devices;
DROP POLICY IF EXISTS "pairing lookup by code" ON public.device_pairing_codes;

-- profiles
DROP POLICY IF EXISTS "profiles readable by authenticated" ON public.profiles;
DROP POLICY IF EXISTS "profiles readable by self or admin" ON public.profiles;
CREATE POLICY "profiles readable by self or admin" ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR private.is_admin_or_super(auth.uid())
    OR private.has_role(auth.uid(), 'device_user_admin'::public.app_role)
  );

-- user_roles
DROP POLICY IF EXISTS "roles readable by authenticated" ON public.user_roles;
DROP POLICY IF EXISTS "roles readable by self or admin" ON public.user_roles;
CREATE POLICY "roles readable by self or admin" ON public.user_roles
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR private.is_admin_or_super(auth.uid())
    OR private.has_role(auth.uid(), 'device_user_admin'::public.app_role)
  );

-- officers
DROP POLICY IF EXISTS "admin manage officers" ON public.officers;
DROP POLICY IF EXISTS "admins manage officers" ON public.officers;
DROP POLICY IF EXISTS "officers readable by admin or self" ON public.officers;
DROP POLICY IF EXISTS "Device user admins read officers" ON public.officers;
CREATE POLICY "admins manage officers" ON public.officers
  FOR ALL TO authenticated
  USING (private.is_admin_or_super(auth.uid()))
  WITH CHECK (private.is_admin_or_super(auth.uid()));
CREATE POLICY "officers readable by authorized roles" ON public.officers
  FOR SELECT TO authenticated
  USING (
    private.is_admin_or_super(auth.uid())
    OR private.has_role(auth.uid(), 'device_user_admin'::public.app_role)
    OR user_id = auth.uid()
    OR private.supervisor_can_access_officer(auth.uid(), id)
  );

-- pos_devices
DROP POLICY IF EXISTS "admin manage devices" ON public.pos_devices;
DROP POLICY IF EXISTS "admins manage devices" ON public.pos_devices;
DROP POLICY IF EXISTS "admin or assigned officer update devices" ON public.pos_devices;
DROP POLICY IF EXISTS "devices readable by admin supervisor or assignee" ON public.pos_devices;
DROP POLICY IF EXISTS "Device user admins read devices" ON public.pos_devices;
CREATE POLICY "admins manage devices" ON public.pos_devices
  FOR ALL TO authenticated
  USING (private.is_admin_or_super(auth.uid()))
  WITH CHECK (private.is_admin_or_super(auth.uid()));
CREATE POLICY "devices readable by authorized roles" ON public.pos_devices
  FOR SELECT TO authenticated
  USING (
    private.is_admin_or_super(auth.uid())
    OR private.has_role(auth.uid(), 'device_user_admin'::public.app_role)
    OR assigned_officer_id = private.current_officer_id()
    OR private.supervisor_can_access_device(auth.uid(), id)
  );
CREATE POLICY "assigned officer updates own device telemetry" ON public.pos_devices
  FOR UPDATE TO authenticated
  USING (assigned_officer_id = private.current_officer_id())
  WITH CHECK (assigned_officer_id = private.current_officer_id());

-- device_pairing_codes
DROP POLICY IF EXISTS "pairing readable by admin or requester" ON public.device_pairing_codes;
DROP POLICY IF EXISTS "pairing updatable by admin or requester" ON public.device_pairing_codes;
DROP POLICY IF EXISTS "staff can request device pairing" ON public.device_pairing_codes;
DROP POLICY IF EXISTS "Device user admins read pairing requests" ON public.device_pairing_codes;
CREATE POLICY "pairing readable by authorized roles" ON public.device_pairing_codes
  FOR SELECT TO authenticated
  USING (
    private.is_admin_or_super(auth.uid())
    OR private.has_role(auth.uid(), 'device_user_admin'::public.app_role)
    OR requested_by_user_id = auth.uid()
    OR (requested_by_officer_id IS NOT NULL AND requested_by_officer_id = private.current_officer_id())
  );
CREATE POLICY "staff can request device pairing" ON public.device_pairing_codes
  FOR INSERT TO authenticated
  WITH CHECK (
    requested_by_user_id = auth.uid()
    AND status = 'pending'
    AND private.is_operational_staff(auth.uid())
  );
CREATE POLICY "pairing updatable by admin or requester" ON public.device_pairing_codes
  FOR UPDATE TO authenticated
  USING (
    private.is_admin_or_super(auth.uid())
    OR requested_by_user_id = auth.uid()
  )
  WITH CHECK (
    private.is_admin_or_super(auth.uid())
    OR requested_by_user_id = auth.uid()
  );

-- businesses
DROP POLICY IF EXISTS "admin manage businesses" ON public.businesses;
DROP POLICY IF EXISTS "businesses readable by staff" ON public.businesses;
DROP POLICY IF EXISTS "staff can create businesses" ON public.businesses;
CREATE POLICY "admins manage businesses" ON public.businesses
  FOR ALL TO authenticated
  USING (private.is_admin_or_super(auth.uid()))
  WITH CHECK (private.is_admin_or_super(auth.uid()));
CREATE POLICY "businesses readable by operational staff" ON public.businesses
  FOR SELECT TO authenticated
  USING (private.is_operational_staff(auth.uid()));
CREATE POLICY "operational staff create businesses" ON public.businesses
  FOR INSERT TO authenticated
  WITH CHECK (private.is_operational_staff(auth.uid()));

-- invoices
DROP POLICY IF EXISTS "admin manage invoices" ON public.invoices;
DROP POLICY IF EXISTS "admin or issuer update invoices" ON public.invoices;
DROP POLICY IF EXISTS "invoices readable by staff" ON public.invoices;
DROP POLICY IF EXISTS "invoices readable by staff or issuer" ON public.invoices;
DROP POLICY IF EXISTS "staff can create invoices" ON public.invoices;
CREATE POLICY "admins manage invoices" ON public.invoices
  FOR ALL TO authenticated
  USING (private.is_admin_or_super(auth.uid()))
  WITH CHECK (private.is_admin_or_super(auth.uid()));
CREATE POLICY "invoices readable by authorized staff" ON public.invoices
  FOR SELECT TO authenticated
  USING (
    private.is_admin_or_super(auth.uid())
    OR issued_by = auth.uid()
    OR EXISTS (
      SELECT 1
        FROM public.officers sup
        JOIN public.officers sub ON sub.supervisor_id = sup.id
       WHERE sup.user_id = auth.uid()
         AND sub.user_id = invoices.issued_by
    )
    OR (
      private.has_role(auth.uid(), 'revenue_officer'::public.app_role)
      AND business_id IN (
        SELECT b.id
          FROM public.businesses b
          JOIN public.officers o ON o.user_id = auth.uid()
         WHERE o.division IS NULL OR b.division IS NULL OR b.division = o.division OR b.division = o.collection_area
      )
    )
  );
CREATE POLICY "operational staff create invoices" ON public.invoices
  FOR INSERT TO authenticated
  WITH CHECK (
    private.is_operational_staff(auth.uid())
    AND (issued_by IS NULL OR issued_by = auth.uid() OR private.is_admin_or_super(auth.uid()))
  );

-- payments
DROP POLICY IF EXISTS "admin delete payments" ON public.payments;
DROP POLICY IF EXISTS "admin manage payments" ON public.payments;
DROP POLICY IF EXISTS "payments readable by staff" ON public.payments;
DROP POLICY IF EXISTS "payments readable by admin or own officer" ON public.payments;
DROP POLICY IF EXISTS "staff can create payments" ON public.payments;
CREATE POLICY "admins manage payments" ON public.payments
  FOR ALL TO authenticated
  USING (private.is_admin_or_super(auth.uid()))
  WITH CHECK (private.is_admin_or_super(auth.uid()));
CREATE POLICY "payments readable by authorized staff" ON public.payments
  FOR SELECT TO authenticated
  USING (
    private.is_admin_or_super(auth.uid())
    OR officer_id = private.current_officer_id()
    OR private.supervisor_can_access_officer(auth.uid(), officer_id)
  );
CREATE POLICY "operational staff create payments" ON public.payments
  FOR INSERT TO authenticated
  WITH CHECK (
    private.is_operational_staff(auth.uid())
    AND (
      private.is_admin_or_super(auth.uid())
      OR officer_id IS NULL
      OR officer_id = private.current_officer_id()
    )
  );

-- cash_handovers
DROP POLICY IF EXISTS "admin delete handovers" ON public.cash_handovers;
DROP POLICY IF EXISTS "admin manage handovers" ON public.cash_handovers;
DROP POLICY IF EXISTS "admins update handovers" ON public.cash_handovers;
DROP POLICY IF EXISTS "admins and supervisors update handovers" ON public.cash_handovers;
DROP POLICY IF EXISTS "handovers readable by admin or own officer" ON public.cash_handovers;
DROP POLICY IF EXISTS "staff can create handovers" ON public.cash_handovers;
CREATE POLICY "admins manage handovers" ON public.cash_handovers
  FOR ALL TO authenticated
  USING (private.is_admin_or_super(auth.uid()))
  WITH CHECK (private.is_admin_or_super(auth.uid()));
CREATE POLICY "handovers readable by authorized staff" ON public.cash_handovers
  FOR SELECT TO authenticated
  USING (
    private.is_admin_or_super(auth.uid())
    OR officer_id = private.current_officer_id()
    OR private.supervisor_can_access_officer(auth.uid(), officer_id)
  );
CREATE POLICY "operational staff create pending handovers" ON public.cash_handovers
  FOR INSERT TO authenticated
  WITH CHECK (
    private.is_operational_staff(auth.uid())
    AND status = 'pending'
    AND (
      private.is_admin_or_super(auth.uid())
      OR officer_id = private.current_officer_id()
    )
  );

-- bank_transfers
DROP POLICY IF EXISTS "Staff can submit bank transfers" ON public.bank_transfers;
DROP POLICY IF EXISTS "Staff can view bank transfers" ON public.bank_transfers;
DROP POLICY IF EXISTS "Admins can update bank transfers" ON public.bank_transfers;
DROP POLICY IF EXISTS "bank_transfers readable by staff" ON public.bank_transfers;
DROP POLICY IF EXISTS "bank_transfers insertable by staff" ON public.bank_transfers;
DROP POLICY IF EXISTS "bank_transfers updatable by admin" ON public.bank_transfers;
DROP POLICY IF EXISTS "bank_transfers deletable by admin" ON public.bank_transfers;
CREATE POLICY "admins manage bank transfers" ON public.bank_transfers
  FOR ALL TO authenticated
  USING (private.is_admin_or_super(auth.uid()))
  WITH CHECK (private.is_admin_or_super(auth.uid()));
CREATE POLICY "bank transfers readable by authorized staff" ON public.bank_transfers
  FOR SELECT TO authenticated
  USING (
    private.is_admin_or_super(auth.uid())
    OR submitted_by = auth.uid()
    OR officer_id = private.current_officer_id()
    OR private.supervisor_can_access_officer(auth.uid(), officer_id)
  );
CREATE POLICY "operational staff submit bank transfers" ON public.bank_transfers
  FOR INSERT TO authenticated
  WITH CHECK (
    private.is_operational_staff(auth.uid())
    AND (submitted_by IS NULL OR submitted_by = auth.uid() OR private.is_admin_or_super(auth.uid()))
  );

-- audit_logs
DROP POLICY IF EXISTS "audit readable by admins" ON public.audit_logs;
DROP POLICY IF EXISTS "staff can write audit logs" ON public.audit_logs;
CREATE POLICY "audit readable by admins" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (private.is_admin_or_super(auth.uid()));
CREATE POLICY "staff write own audit logs" ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    private.is_staff(auth.uid())
    AND (user_id IS NULL OR user_id = auth.uid())
  );

-- notifications
DROP POLICY IF EXISTS "admins manage broadcast notifications" ON public.notifications;
DROP POLICY IF EXISTS "authenticated read notifications" ON public.notifications;
DROP POLICY IF EXISTS "authenticated update notifications" ON public.notifications;
DROP POLICY IF EXISTS "authenticated delete notifications" ON public.notifications;
DROP POLICY IF EXISTS "broadcast notifications readable" ON public.notifications;
DROP POLICY IF EXISTS "own notifications" ON public.notifications;
CREATE POLICY "own notifications" ON public.notifications
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
CREATE POLICY "admins manage broadcast notifications" ON public.notifications
  FOR ALL TO authenticated
  USING (user_id IS NULL AND private.is_admin_or_super(auth.uid()))
  WITH CHECK (user_id IS NULL AND private.is_admin_or_super(auth.uid()));
CREATE POLICY "staff read broadcast notifications" ON public.notifications
  FOR SELECT TO authenticated
  USING (user_id IS NULL AND private.is_staff(auth.uid()));

-- Ensure restrictive system_access_gate exists on api_rate_limits as well
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'api_rate_limits'
       AND policyname = 'system_access_gate'
  ) THEN
    CREATE POLICY system_access_gate ON public.api_rate_limits
      AS RESTRICTIVE FOR ALL TO anon, authenticated
      USING ((SELECT public.system_access_allowed()))
      WITH CHECK ((SELECT public.system_access_allowed()));
  END IF;
END $$;

-- ============================================================================
-- 6. REALTIME PUBLICATION COMPLETENESS
-- ============================================================================

ALTER TABLE public.bank_transfers REPLICA IDENTITY FULL;
ALTER TABLE public.cash_handovers REPLICA IDENTITY FULL;
ALTER TABLE public.invoices REPLICA IDENTITY FULL;
ALTER TABLE public.payments REPLICA IDENTITY FULL;
ALTER TABLE public.notifications REPLICA IDENTITY FULL;

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['bank_transfers', 'audit_logs', 'officers', 'device_pairing_codes']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
       AND NOT EXISTS (
         SELECT 1 FROM pg_publication_tables
          WHERE pubname = 'supabase_realtime'
            AND schemaname = 'public'
            AND tablename = v_table
       ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
    END IF;
  END LOOP;
END $$;
