-- Carry forward the existing Drizzle system-lock migrations into the Supabase
-- migration chain so a fresh Supabase project receives the full backend schema.

CREATE TABLE public.system_control (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  locked boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 0,
  revoked_before timestamptz,
  changed_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.system_control TO anon, authenticated;
GRANT ALL ON public.system_control TO service_role;
ALTER TABLE public.system_control ENABLE ROW LEVEL SECURITY;
CREATE POLICY "System lock status is readable" ON public.system_control FOR SELECT TO anon, authenticated USING (true);

CREATE OR REPLACE FUNCTION public.get_system_access()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_locked boolean := false;
  v_version bigint := 0;
  v_cutoff timestamptz;
  v_uid uuid := auth.uid();
  v_manage boolean := false;
  v_revoked boolean := false;
  v_session_created timestamptz;
  v_session text := auth.jwt()->>'session_id';
BEGIN
  SELECT locked, version, revoked_before INTO v_locked, v_version, v_cutoff
    FROM public.system_control WHERE id = true;
  v_locked := coalesce(v_locked, false);
  v_version := coalesce(v_version, 0);
  IF v_uid IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = v_uid AND role::text = 'super_admin') INTO v_manage;
    IF NOT v_manage AND v_cutoff IS NOT NULL THEN
      SELECT created_at INTO v_session_created FROM auth.sessions
        WHERE id::text = v_session AND user_id = v_uid;
      v_revoked := v_session_created IS NULL OR v_session_created <= v_cutoff;
    END IF;
  END IF;
  RETURN jsonb_build_object('locked', v_locked, 'version', v_version,
    'can_manage', v_manage, 'session_revoked', v_revoked,
    'allowed', v_uid IS NOT NULL AND (v_manage OR (NOT v_locked AND NOT v_revoked)));
END;
$function$;
REVOKE ALL ON FUNCTION public.get_system_access() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_system_access() TO anon, authenticated, service_role;
COMMENT ON FUNCTION public.get_system_access() IS 'Intentional public status lookup: returns only global lock state and the authenticated caller own access. No personal or operational data.';

CREATE OR REPLACE FUNCTION public.system_access_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $function$
  SELECT CASE WHEN auth.uid() IS NULL
    THEN NOT (public.get_system_access()->>'locked')::boolean
    ELSE (public.get_system_access()->>'allowed')::boolean END;
$function$;
REVOKE ALL ON FUNCTION public.system_access_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.system_access_allowed() TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.set_system_lock(p_locked boolean, p_expected_version bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_before public.system_control%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = v_uid AND role::text = 'super_admin'
  ) THEN
    RAISE EXCEPTION 'Only the super administrator can lock or reopen the system' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.system_control (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
  SELECT * INTO v_before FROM public.system_control WHERE id = true FOR UPDATE;
  IF v_before.version <> p_expected_version THEN
    RAISE EXCEPTION 'System access changed. Refresh and try again.';
  END IF;
  IF v_before.locked IS DISTINCT FROM p_locked THEN
    UPDATE public.system_control SET locked = p_locked, version = version + 1,
      revoked_before = clock_timestamp(), changed_at = clock_timestamp() WHERE id = true;
    INSERT INTO public.audit_logs (user_id, role, action, table_name, record_id, old_value, new_value)
    VALUES (v_uid, 'super_admin', CASE WHEN p_locked THEN 'system_locked' ELSE 'system_reopened' END,
      'system_control', 'true', jsonb_build_object('locked', v_before.locked, 'version', v_before.version),
      jsonb_build_object('locked', p_locked, 'version', v_before.version + 1));
  END IF;
  RETURN public.get_system_access();
END;
$function$;
REVOKE ALL ON FUNCTION private.set_system_lock(boolean, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.set_system_lock(boolean, bigint) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_system_lock(p_locked boolean, p_expected_version bigint)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $function$
  SELECT private.set_system_lock(p_locked, p_expected_version);
$function$;
REVOKE ALL ON FUNCTION public.set_system_lock(boolean, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_system_lock(boolean, bigint) TO authenticated;

DO $block$
DECLARE v_table text;
BEGIN
  FOR v_table IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'system_control'
  LOOP
    EXECUTE format('CREATE POLICY system_access_gate ON public.%I AS RESTRICTIVE FOR ALL TO anon, authenticated USING ((SELECT public.system_access_allowed())) WITH CHECK ((SELECT public.system_access_allowed()))', v_table);
  END LOOP;
END;
$block$;

ALTER TABLE public.system_control REPLICA IDENTITY FULL;
DO $block$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'system_control'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.system_control;
  END IF;
END;
$block$;

CREATE TABLE public.system_lock_accounts (
  user_id uuid PRIMARY KEY,
  original_banned_until timestamptz,
  applied_banned_until timestamptz,
  restored_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.system_lock_accounts TO service_role;
ALTER TABLE public.system_lock_accounts ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.system_lock_accounts IS 'Service-only snapshots used to restore account restrictions after a global system lock without removing independent bans.';

CREATE OR REPLACE FUNCTION public.system_access_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $function$
  SELECT NOT (public.get_system_access()->>'locked')::boolean
    AND CASE WHEN auth.uid() IS NULL THEN true ELSE (public.get_system_access()->>'allowed')::boolean END;
$function$;
REVOKE ALL ON FUNCTION public.system_access_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.system_access_allowed() TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.set_system_lock_for_caller(p_caller uuid, p_locked boolean, p_expected_version bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_before public.system_control%ROWTYPE;
BEGIN
  IF p_caller IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = p_caller AND role::text = 'super_admin'
  ) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.system_control (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
  SELECT * INTO v_before FROM public.system_control WHERE id = true FOR UPDATE;
  IF v_before.version <> p_expected_version THEN RAISE EXCEPTION 'System access changed. Refresh and try again.'; END IF;
  IF v_before.locked IS DISTINCT FROM p_locked THEN
    UPDATE public.system_control SET locked = p_locked, version = version + 1,
      revoked_before = clock_timestamp(), changed_at = clock_timestamp() WHERE id = true;
    INSERT INTO public.audit_logs (user_id, role, action, table_name, record_id, old_value, new_value)
    VALUES (p_caller, 'super_admin', CASE WHEN p_locked THEN 'system_locked' ELSE 'system_reopened' END,
      'system_control', 'true', jsonb_build_object('locked', v_before.locked, 'version', v_before.version),
      jsonb_build_object('locked', p_locked, 'version', v_before.version + 1));
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION private.set_system_lock_for_caller(uuid, boolean, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.set_system_lock_for_caller(uuid, boolean, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.set_system_lock_service(p_caller uuid, p_locked boolean, p_expected_version bigint)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $function$
  SELECT private.set_system_lock_for_caller(p_caller, p_locked, p_expected_version);
$function$;
REVOKE ALL ON FUNCTION public.set_system_lock_service(uuid, boolean, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_system_lock_service(uuid, boolean, bigint) TO service_role;
REVOKE EXECUTE ON FUNCTION public.set_system_lock(boolean, bigint) FROM authenticated;
REVOKE EXECUTE ON FUNCTION private.set_system_lock(boolean, bigint) FROM authenticated;
COMMENT ON FUNCTION public.set_system_lock(boolean, bigint) IS 'DEPRECATED: use the verified application lock action so login restrictions are applied and restored before reopening.';

CREATE OR REPLACE FUNCTION public.guard_system_locked_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_locked boolean;
BEGIN
  SELECT locked INTO v_locked FROM public.system_control WHERE id = true FOR SHARE;
  IF coalesce(v_locked, false) THEN
    RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_system_locked_write() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guard_system_locked_write() TO service_role;
DO $block$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['bank_transfers','businesses','cash_handovers','device_pairing_codes','invoices','notifications','officers','payments','pos_devices']
  LOOP
    EXECUTE format('CREATE TRIGGER guard_global_system_lock BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.guard_system_locked_write()', v_table);
  END LOOP;
END;
$block$;
COMMENT ON FUNCTION public.guard_system_locked_write() IS 'Blocks operational writes for every role including service-role work while the global lock is active, and serializes writes against lock state changes.';

CREATE OR REPLACE FUNCTION public.change_officer_role_admin(p_caller uuid, p_officer_id uuid, p_role public.app_role)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_user uuid; v_old jsonb;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service access required'; END IF;
 PERFORM 1 FROM public.system_control WHERE id = true AND NOT locked FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'The system licence has expired. Pay 60 USD to renew.'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_caller AND role = 'super_admin') THEN RAISE EXCEPTION 'Only super administrators can change officer roles'; END IF;
 IF p_role IS NULL OR p_role NOT IN ('revenue_officer', 'supervisor', 'device_user_admin', 'administrator') THEN RAISE EXCEPTION 'Choose a supported officer role'; END IF;
 SELECT user_id INTO v_user FROM public.officers WHERE id = p_officer_id FOR UPDATE;
 IF NOT FOUND OR v_user IS NULL THEN RAISE EXCEPTION 'Officer has no linked sign-in account'; END IF;
 IF v_user = p_caller OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = v_user AND role = 'super_admin') THEN RAISE EXCEPTION 'Super administrator access cannot be changed here'; END IF;
 SELECT coalesce(jsonb_agg(role), '[]'::jsonb) INTO v_old FROM public.user_roles WHERE user_id = v_user;
 DELETE FROM public.user_roles WHERE user_id = v_user;
 INSERT INTO public.user_roles(user_id, role) VALUES(v_user, p_role);
 INSERT INTO public.audit_logs(user_id, action, table_name, record_id, old_value, new_value) VALUES(p_caller, 'change_officer_role', 'user_roles', v_user::text, jsonb_build_object('roles', v_old), jsonb_build_object('role', p_role, 'officer_id', p_officer_id));
END;
$$;
REVOKE ALL ON FUNCTION public.change_officer_role_admin(uuid,uuid,public.app_role) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_officer_role_admin(uuid,uuid,public.app_role) TO service_role;
