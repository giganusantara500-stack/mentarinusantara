-- Indeks untuk OS/pending dan laporan mitra tanpa memindai seluruh tabel.
-- Aman dijalankan ulang. Tidak mengubah saldo dan tidak membuat transaksi.

CREATE INDEX IF NOT EXISTS idx_transactions_open_owner
  ON public.transactions (user_id, created_at DESC)
  WHERE status IN ('pending', 'failed')
    AND COALESCE(channel, 'production') <> 'simulation';

CREATE INDEX IF NOT EXISTS idx_transactions_mitra_status
  ON public.transactions (mitra_id, status, created_at DESC)
  WHERE mitra_id IS NOT NULL
    AND COALESCE(channel, 'production') <> 'simulation';

CREATE INDEX IF NOT EXISTS idx_transactions_submitra_status
  ON public.transactions (submitra_id, status, created_at DESC)
  WHERE submitra_id IS NOT NULL
    AND COALESCE(channel, 'production') <> 'simulation';
