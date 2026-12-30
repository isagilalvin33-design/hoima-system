ALTER TABLE public.bank_transfers
  ADD COLUMN IF NOT EXISTS officer_id uuid REFERENCES public.officers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS submitted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS admin_notes text,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.bank_transfers
  DROP CONSTRAINT IF EXISTS bank_transfers_payment_id_key,
  DROP CONSTRAINT IF EXISTS bank_transfers_payment_id_fkey,
  ADD CONSTRAINT bank_transfers_payment_id_fkey
    FOREIGN KEY (payment_id) REFERENCES public.payments(id) ON DELETE SET NULL,
  ALTER COLUMN transaction_reference SET NOT NULL,
  ADD CONSTRAINT bank_transfers_amount_check CHECK (amount > 0),
  ADD CONSTRAINT bank_transfers_status_check CHECK (status IN ('pending', 'confirmed', 'rejected'));

CREATE INDEX IF NOT EXISTS idx_bank_transfers_business ON public.bank_transfers(business_id);
CREATE INDEX IF NOT EXISTS idx_bank_transfers_submitted_at ON public.bank_transfers(submitted_at DESC);
