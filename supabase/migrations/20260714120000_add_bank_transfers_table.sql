-- Bank Transfers Table
CREATE TABLE public.bank_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID UNIQUE REFERENCES public.payments ON DELETE CASCADE,
  invoice_id UUID REFERENCES public.invoices ON DELETE SET NULL,
  business_id UUID REFERENCES public.businesses ON DELETE SET NULL,
  account_name TEXT NOT NULL,
  account_number TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  bank_code TEXT,
  transaction_reference TEXT,
  amount NUMERIC NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  proof_document_url TEXT,
  notes TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.bank_transfers TO authenticated;
GRANT ALL ON public.bank_transfers TO service_role;
ALTER TABLE public.bank_transfers ENABLE ROW LEVEL SECURITY;

-- Bank transfer submissions readable by staff
CREATE POLICY "bank_transfers readable by staff" ON public.bank_transfers
  FOR SELECT
  TO authenticated
  USING (
    private.has_role(auth.uid(), 'administrator'::app_role)
    OR private.has_role(auth.uid(), 'supervisor'::app_role)
    OR private.has_role(auth.uid(), 'revenue_officer'::app_role)
  );

-- Staff can insert their own bank transfers
CREATE POLICY "bank_transfers insertable by staff" ON public.bank_transfers
  FOR INSERT
  TO authenticated
  WITH CHECK (
    private.has_role(auth.uid(), 'administrator'::app_role)
    OR private.has_role(auth.uid(), 'supervisor'::app_role)
    OR private.has_role(auth.uid(), 'revenue_officer'::app_role)
  );

-- Admins can update bank transfers
CREATE POLICY "bank_transfers updatable by admin" ON public.bank_transfers
  FOR UPDATE
  TO authenticated
  USING (private.has_role(auth.uid(), 'administrator'::app_role));

-- Admins can delete bank transfers
CREATE POLICY "bank_transfers deletable by admin" ON public.bank_transfers
  FOR DELETE
  TO authenticated
  USING (private.has_role(auth.uid(), 'administrator'::app_role));

-- Add trigger for updated_at
CREATE OR REPLACE FUNCTION public.tg_bank_transfers_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER bank_transfers_updated_at
  BEFORE UPDATE ON public.bank_transfers
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_bank_transfers_updated_at();

-- Create index for faster queries
CREATE INDEX idx_bank_transfers_payment_id ON public.bank_transfers(payment_id);
CREATE INDEX idx_bank_transfers_invoice_id ON public.bank_transfers(invoice_id);
CREATE INDEX idx_bank_transfers_status ON public.bank_transfers(status);
