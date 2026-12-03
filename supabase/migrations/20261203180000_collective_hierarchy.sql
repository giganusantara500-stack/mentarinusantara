/*
  Grup kolektif menyimpan rantai Loket -> Sub Mitra -> Mitra.
  Browser tidak membaca tabel ini. API memakai service role dan memfilter sesuai peran.
*/

CREATE TABLE IF NOT EXISTS public.collective_groups (
  id uuid PRIMARY KEY,
  loket_id uuid NOT NULL,
  submitra_id uuid,
  mitra_id uuid,
  name text NOT NULL DEFAULT '',
  collector text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'aktif',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_collective_loket ON public.collective_groups (loket_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_collective_submitra ON public.collective_groups (submitra_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_collective_mitra ON public.collective_groups (mitra_id, updated_at DESC);

ALTER TABLE public.collective_groups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.collective_groups FROM anon, authenticated;
