CREATE TABLE public.mobile_taxpayer_idempotency (
  created_by uuid NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (created_by, idempotency_key)
);

ALTER TABLE public.mobile_taxpayer_idempotency ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mobile_taxpayer_idempotency FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.mobile_taxpayer_idempotency TO service_role;

CREATE TRIGGER guard_mobile_taxpayer_idempotency_system_lock
  BEFORE INSERT OR UPDATE OR DELETE ON public.mobile_taxpayer_idempotency
  FOR EACH ROW EXECUTE FUNCTION public.guard_system_locked_write();

CREATE TABLE public.mobile_bank_transfer_idempotency (
  created_by uuid NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  transfer_id uuid NOT NULL REFERENCES public.bank_transfers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (created_by, idempotency_key)
);

ALTER TABLE public.mobile_bank_transfer_idempotency ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mobile_bank_transfer_idempotency FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.mobile_bank_transfer_idempotency TO service_role;

CREATE TRIGGER guard_mobile_bank_transfer_idempotency_system_lock
  BEFORE INSERT OR UPDATE OR DELETE ON public.mobile_bank_transfer_idempotency
  FOR EACH ROW EXECUTE FUNCTION public.guard_system_locked_write();

CREATE OR REPLACE FUNCTION private.assert_mobile_device_operational(
  p_caller uuid,
  p_device_id uuid,
  p_officer_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_device public.pos_devices%ROWTYPE;
BEGIN
  SELECT * INTO v_device
    FROM public.pos_devices
   WHERE id = p_device_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'POS device not found';
  END IF;
  IF v_device.status::text <> 'active' OR v_device.approved_at IS NULL THEN
    RAISE EXCEPTION 'Device is not approved' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_device.locked, false) THEN
    RAISE EXCEPTION 'POS device is locked: %', COALESCE(v_device.lock_reason, 'handover required')
      USING ERRCODE = '42501';
  END IF;
  IF v_device.assigned_officer_id IS DISTINCT FROM p_officer_id
     AND NOT private.is_admin_or_super(p_caller) THEN
    RAISE EXCEPTION 'Device is not assigned to the logged-in officer' USING ERRCODE = '42501';
  END IF;

  IF v_device.assigned_officer_id IS NOT NULL THEN
    PERFORM private.assert_officer_not_overdue(v_device.assigned_officer_id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.assert_mobile_device_operational(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.assert_mobile_device_operational(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_mobile_taxpayer_idempotent(
  p_caller uuid,
  p_idempotency_key text,
  p_request_hash text,
  p_business_name text,
  p_owner_name text DEFAULT NULL,
  p_tin text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_physical_address text DEFAULT NULL,
  p_division text DEFAULT NULL,
  p_category text DEFAULT NULL,
  p_gps_lat numeric DEFAULT NULL,
  p_gps_lng numeric DEFAULT NULL,
  p_device_id uuid DEFAULT NULL,
  p_correlation_id text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_business_id uuid;
  v_officer_id uuid;
  v_existing public.mobile_taxpayer_idempotency%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;
  IF p_caller IS NULL OR NOT private.is_operational_staff(p_caller) THEN
    RAISE EXCEPTION 'Only authorized staff can register taxpayers' USING ERRCODE = '42501';
  END IF;
  IF NULLIF(btrim(COALESCE(p_business_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Business name is required';
  END IF;
  IF NULLIF(btrim(COALESCE(p_idempotency_key, '')), '') IS NULL
     OR length(p_idempotency_key) > 128
     OR p_request_hash IS NULL
     OR p_request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A valid taxpayer idempotency key is required';
  END IF;

  PERFORM 1
    FROM public.system_control
   WHERE id = true AND NOT locked
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_officer_id
    FROM public.officers
   WHERE user_id = p_caller
   LIMIT 1;
  IF v_officer_id IS NOT NULL THEN
    PERFORM private.assert_officer_not_overdue(v_officer_id);
  END IF;
  IF p_device_id IS NOT NULL THEN
    PERFORM private.assert_mobile_device_operational(p_caller, p_device_id, v_officer_id);
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_caller::text || ':' || btrim(p_idempotency_key), 0)
  );

  SELECT * INTO v_existing
    FROM public.mobile_taxpayer_idempotency
   WHERE created_by = p_caller
     AND idempotency_key = btrim(p_idempotency_key)
   FOR UPDATE;
  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'Idempotency key was reused with a different taxpayer payload'
        USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.business_id;
  END IF;

  IF NULLIF(btrim(COALESCE(p_tin, '')), '') IS NOT NULL THEN
    SELECT id INTO v_business_id
      FROM public.businesses
     WHERE tin = btrim(p_tin)
       AND business_name = btrim(p_business_name)
     LIMIT 1
     FOR UPDATE;
  END IF;

  IF v_business_id IS NULL THEN
    INSERT INTO public.businesses (
      business_name, owner_name, tin, phone, email, physical_address,
      division, category, gps_lat, gps_lng, status
    )
    VALUES (
      btrim(p_business_name),
      NULLIF(btrim(COALESCE(p_owner_name, '')), ''),
      NULLIF(btrim(COALESCE(p_tin, '')), ''),
      NULLIF(btrim(COALESCE(p_phone, '')), ''),
      NULLIF(btrim(COALESCE(p_email, '')), ''),
      NULLIF(btrim(COALESCE(p_physical_address, '')), ''),
      NULLIF(btrim(COALESCE(p_division, '')), ''),
      NULLIF(btrim(COALESCE(p_category, '')), ''),
      p_gps_lat,
      p_gps_lng,
      'active'
    )
    RETURNING id INTO v_business_id;
  END IF;

  INSERT INTO public.mobile_taxpayer_idempotency (
    created_by, idempotency_key, request_hash, business_id
  )
  VALUES (p_caller, btrim(p_idempotency_key), p_request_hash, v_business_id);

  INSERT INTO public.audit_logs (
    user_id, action, table_name, record_id, correlation_id, new_value
  )
  VALUES (
    p_caller, 'create_taxpayer', 'businesses', v_business_id::text, p_correlation_id,
    jsonb_build_object('business_name', btrim(p_business_name), 'tin', NULLIF(btrim(COALESCE(p_tin, '')), ''))
  );

  RETURN v_business_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_mobile_taxpayer_idempotent(uuid, text, text, text, text, text, text, text, text, text, text, numeric, numeric, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_mobile_taxpayer_idempotent(uuid, text, text, text, text, text, text, text, text, text, text, numeric, numeric, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_bank_transfer_mobile_atomic(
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
  p_correlation_id text DEFAULT NULL,
  p_device_id uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_request_hash text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_officer_id uuid;
  v_existing public.mobile_bank_transfer_idempotency%ROWTYPE;
  v_result jsonb;
  v_payment_id uuid;
  v_receipt_number text;
  v_status text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service access required' USING ERRCODE = '42501';
  END IF;
  IF p_caller IS NULL OR NOT private.is_operational_staff(p_caller) THEN
    RAISE EXCEPTION 'Only authorized staff can submit bank transfers' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM public.system_control
   WHERE id = true AND NOT locked
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;

  IF NULLIF(btrim(COALESCE(p_idempotency_key, '')), '') IS NULL
     OR length(p_idempotency_key) > 128
     OR p_request_hash IS NULL
     OR p_request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A valid bank transfer idempotency key is required';
  END IF;

  SELECT id INTO v_officer_id
    FROM public.officers
   WHERE user_id = p_caller
   LIMIT 1;
  IF v_officer_id IS NOT NULL THEN
    PERFORM private.assert_officer_not_overdue(v_officer_id);
  END IF;
  IF p_device_id IS NOT NULL THEN
    PERFORM private.assert_mobile_device_operational(p_caller, p_device_id, v_officer_id);
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_caller::text || ':' || btrim(p_idempotency_key), 0)
  );
  SELECT * INTO v_existing
    FROM public.mobile_bank_transfer_idempotency
   WHERE created_by = p_caller
     AND idempotency_key = btrim(p_idempotency_key)
   FOR UPDATE;
  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'Idempotency key was reused with a different bank-transfer payload'
        USING ERRCODE = '23505';
    END IF;

    SELECT bt.payment_id, p.receipt_number, bt.status
      INTO v_payment_id, v_receipt_number, v_status
      FROM public.bank_transfers bt
      LEFT JOIN public.payments p ON p.id = bt.payment_id
     WHERE bt.id = v_existing.transfer_id;
    RETURN jsonb_build_object(
      'success', true,
      'transfer_id', v_existing.transfer_id,
      'payment_id', v_payment_id,
      'receipt_number', v_receipt_number,
      'status', v_status
    );
  END IF;

  v_result := public.submit_bank_transfer_atomic(
    p_caller,
    p_bank_name,
    p_amount,
    p_transaction_reference,
    p_invoice_id,
    p_business_id,
    p_account_name,
    p_account_number,
    p_bank_code,
    p_proof_document_url,
    p_notes,
    p_auto_confirm,
    p_correlation_id
  );

  INSERT INTO public.mobile_bank_transfer_idempotency (
    created_by, idempotency_key, request_hash, transfer_id
  )
  VALUES (
    p_caller, btrim(p_idempotency_key), p_request_hash, (v_result->>'transfer_id')::uuid
  );
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_bank_transfer_mobile_atomic(uuid, text, numeric, text, uuid, uuid, text, text, text, text, text, boolean, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_bank_transfer_mobile_atomic(uuid, text, numeric, text, uuid, uuid, text, text, text, text, text, boolean, text, uuid, text, text) TO service_role;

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
  IF v_officer_id IS NOT NULL THEN
    PERFORM private.assert_officer_not_overdue(v_officer_id);
  END IF;
  PERFORM private.assert_mobile_device_operational(p_caller, p_device_id, v_officer_id);
  SELECT * INTO v_dev FROM public.pos_devices WHERE id = p_device_id;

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
