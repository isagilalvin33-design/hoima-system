INSERT INTO storage.buckets (id, name, public)
VALUES ('bank-slips', 'bank-slips', false)
ON CONFLICT (id) DO NOTHING;
