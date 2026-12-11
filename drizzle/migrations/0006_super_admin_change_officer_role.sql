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