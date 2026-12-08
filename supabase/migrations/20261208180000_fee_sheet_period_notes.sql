-- Ganti fungsi fee_sheet yang sudah terpasang.
-- Pembukuan tetap pada rentang tanggal yang diminta.
-- Catatan internal "transaksi gagal tanpa potong saldo" tidak masuk laporan.
-- Kelompok yang hanya berisi transaksi gagal tidak ditampilkan.

-- Rekap fee per Mitra, Sub Mitra, Loket, dan produk.
-- Nama akun dibaca dari auth.users.raw_user_meta_data.full_name, lalu username.
-- Tabel profiles pada skema yang sedang dipakai tidak memiliki kolom full_name.

CREATE INDEX IF NOT EXISTS idx_transactions_production_created
  ON public.transactions (created_at DESC)
  WHERE COALESCE(channel, 'production') <> 'simulation';

CREATE OR REPLACE FUNCTION public.fee_sheet(
  p_start timestamptz,
  p_end timestamptz,
  p_query text DEFAULT ''
)
RETURNS TABLE (
  mitra_id uuid,
  mitra_name text,
  submitra_id uuid,
  submitra_name text,
  loket_id uuid,
  loket_name text,
  loket_code text,
  product text,
  sheets bigint,
  fee_each bigint,
  fee_total bigint,
  gross bigint,
  outstanding bigint,
  deducted bigint,
  note text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  code_expr text := '''''::text';
  name_expr text := '''''::text';
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'loket_code'
  ) THEN
    code_expr := 'MAX(NULLIF(btrim(tx.loket_code), ''''))';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'loket_name'
  ) THEN
    name_expr := 'MAX(NULLIF(btrim(tx.loket_name), ''''))';
  END IF;

  RETURN QUERY EXECUTE format($sql$
    WITH grouped AS (
      SELECT
        tx.mitra_id,
        tx.submitra_id,
        COALESCE(tx.loket_id, tx.user_id) AS account_id,
        COALESCE(NULLIF(btrim(tx.product_name_snapshot), ''), 'Tanpa produk') AS product_name,
        %1$s AS code_snapshot,
        %2$s AS name_snapshot,
        COUNT(*) FILTER (WHERE tx.status = 'success') AS sheets,
        COALESCE(SUM(tx.profit) FILTER (WHERE tx.status = 'success'), 0)::bigint AS fee_total,
        COALESCE(MIN(tx.profit) FILTER (WHERE tx.status = 'success'), 0)::bigint AS fee_min,
        COALESCE(MAX(tx.profit) FILTER (WHERE tx.status = 'success'), 0)::bigint AS fee_max,
        COALESCE(SUM(tx.amount) FILTER (WHERE tx.status = 'success'), 0)::bigint AS gross,
        COALESCE(SUM(tx.amount) FILTER (WHERE tx.status = 'pending'), 0)::bigint AS outstanding,
        COALESCE(SUM(tx.amount) FILTER (WHERE tx.status = 'refunded'), 0)::bigint AS deducted
      FROM public.transactions tx
      WHERE COALESCE(tx.channel, 'production') <> 'simulation'
        AND tx.created_at >= $1
        AND tx.created_at < $2
      GROUP BY 1, 2, 3, 4
    )
    SELECT
      g.mitra_id,
      COALESCE(NULLIF(btrim(mitra_auth.raw_user_meta_data->>'full_name'), ''), NULLIF(btrim(mitra.username), ''), '')::text,
      g.submitra_id,
      COALESCE(NULLIF(btrim(submitra_auth.raw_user_meta_data->>'full_name'), ''), NULLIF(btrim(submitra.username), ''), '')::text,
      g.account_id,
      COALESCE(NULLIF(btrim(loket_auth.raw_user_meta_data->>'full_name'), ''), NULLIF(btrim(g.name_snapshot), ''), NULLIF(btrim(loket.username), ''), '')::text,
      COALESCE(NULLIF(btrim(g.code_snapshot), ''), NULLIF(btrim(loket.username), ''), '')::text,
      g.product_name::text,
      g.sheets,
      CASE
        WHEN g.sheets = 0 THEN 0::bigint
        WHEN g.fee_min = g.fee_max THEN g.fee_min
        ELSE g.fee_total / NULLIF(g.sheets, 0)
      END,
      g.fee_total,
      g.gross,
      g.outstanding,
      g.deducted,
      concat_ws(' · ',
        CASE WHEN g.sheets > 0 AND g.fee_min IS DISTINCT FROM g.fee_max THEN 'Fee per lembar tidak seragam' END,
        CASE WHEN g.outstanding > 0 THEN 'OS belum menjadi fee' END,
        CASE WHEN g.deducted > 0 THEN 'Ada refund pada periode ini' END
      )::text
    FROM grouped g
    LEFT JOIN public.profiles mitra ON mitra.id = g.mitra_id
    LEFT JOIN public.profiles submitra ON submitra.id = g.submitra_id
    LEFT JOIN public.profiles loket ON loket.id = g.account_id
    LEFT JOIN auth.users mitra_auth ON mitra_auth.id = g.mitra_id
    LEFT JOIN auth.users submitra_auth ON submitra_auth.id = g.submitra_id
    LEFT JOIN auth.users loket_auth ON loket_auth.id = g.account_id
    WHERE (g.sheets > 0 OR g.outstanding > 0 OR g.deducted > 0)
      AND (
        btrim(COALESCE($3, '')) = ''
        OR g.product_name ILIKE '%%' || btrim($3) || '%%'
        OR COALESCE(mitra.username, '') ILIKE '%%' || btrim($3) || '%%'
        OR COALESCE(submitra.username, '') ILIKE '%%' || btrim($3) || '%%'
        OR COALESCE(loket.username, '') ILIKE '%%' || btrim($3) || '%%'
        OR COALESCE(mitra_auth.raw_user_meta_data->>'full_name', '') ILIKE '%%' || btrim($3) || '%%'
        OR COALESCE(submitra_auth.raw_user_meta_data->>'full_name', '') ILIKE '%%' || btrim($3) || '%%'
        OR COALESCE(loket_auth.raw_user_meta_data->>'full_name', '') ILIKE '%%' || btrim($3) || '%%'
        OR COALESCE(g.code_snapshot, '') ILIKE '%%' || btrim($3) || '%%'
        OR COALESCE(g.name_snapshot, '') ILIKE '%%' || btrim($3) || '%%'
      )
    ORDER BY 2, 4, 7, 8
  $sql$, code_expr, name_expr)
  USING p_start, p_end, p_query;
END;
$$;

REVOKE ALL ON FUNCTION public.fee_sheet(timestamptz, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fee_sheet(timestamptz, timestamptz, text) TO service_role;
