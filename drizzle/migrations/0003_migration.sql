DROP POLICY IF EXISTS "pairing lookup by code" ON public.device_pairing_codes;

CREATE OR REPLACE FUNCTION public.check_pairing_status(p_code text)
 RETURNS TABLE(status text, approved_device_id uuid, serial_number text, expires_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT dpc.status::text, dpc.approved_device_id, d.serial_number, dpc.expires_at
    FROM public.device_pairing_codes dpc
    LEFT JOIN public.pos_devices d ON d.id = dpc.approved_device_id
   WHERE p_code IS NOT NULL AND length(p_code) >= 4 AND dpc.code = p_code
     AND public.system_access_allowed()
   ORDER BY dpc.created_at DESC
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION public.check_pairing_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_pairing_status(text) TO anon, authenticated;

DROP POLICY IF EXISTS "System lock status is readable" ON public.system_control;
REVOKE SELECT ON public.system_control FROM anon;
CREATE POLICY "Signed-in users can read system lock status" ON public.system_control
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);