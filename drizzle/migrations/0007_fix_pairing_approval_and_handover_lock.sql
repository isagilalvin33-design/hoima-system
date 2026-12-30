-- Fixes for device pairing and cash handover. Safe to run more than once.

-- 1. Approved devices must carry approved_at, otherwise every payment, invoice,
--    sync and handover from the phone is refused with "Device is not approved".
ALTER TABLE public.pos_devices ADD COLUMN IF NOT EXISTS approved_at timestamptz;

CREATE OR REPLACE FUNCTION public.tg_pos_devices_stamp_approval()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.status::text = 'active' AND NEW.approved_at IS NULL THEN
    NEW.approved_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pos_devices_stamp_approval ON public.pos_devices;
CREATE TRIGGER trg_pos_devices_stamp_approval
BEFORE INSERT ON public.pos_devices
FOR EACH ROW EXECUTE FUNCTION public.tg_pos_devices_stamp_approval();

-- Devices already approved through a pairing code, or registered by an admin.
UPDATE public.pos_devices
   SET approved_at = created_at
 WHERE approved_at IS NULL AND status::text = 'active';

-- 2. A passed handover deadline only locks an officer who still holds cash.
--    Before this, an officer with nothing to hand over could never be unlocked
--    from the phone, because a handover of zero is refused.
CREATE OR REPLACE FUNCTION private.assert_officer_not_overdue(_officer_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_deadline timestamptz;
BEGIN
  IF _officer_id IS NULL THEN
    RETURN;
  END IF;
  SELECT handover_deadline INTO v_deadline FROM public.officers WHERE id = _officer_id;
  IF v_deadline IS NOT NULL AND v_deadline < now() AND EXISTS (
    SELECT 1 FROM public.payments
     WHERE officer_id = _officer_id
       AND deleted_at IS NULL
       AND handover_id IS NULL
       AND lower(COALESCE(payment_method, '')) = 'cash'
       AND lower(COALESCE(status, 'success')) IN ('success', 'completed', 'paid')
       AND received_at <= v_deadline
  ) THEN
    RAISE EXCEPTION 'Handover deadline overdue: device collection operations are locked until handover is confirmed'
      USING ERRCODE = '42501';
  END IF;
END;
$$;
