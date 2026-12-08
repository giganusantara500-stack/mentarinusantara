-- Rekap fee per Mitra, Sub Mitra, Loket, dan produk.
-- Angka hanya dari transaksi yang bukan simulasi. Baris tanpa transaksi tidak dibuat.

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
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH grouped AS (
    SELECT
      tx.mitra_id,
      tx.submitra_id,
      COALESCE(tx.loket_id, tx.user_id) AS loket_id,
      COALESCE(NULLIF(btrim(tx.product_name_snapshot), ''), 'Tanpa produk') AS product,
      COUNT(*) FILTER (WHERE tx.status = 'success') AS sheets,
      COALESCE(SUM(tx.profit) FILTER (WHERE tx.status = 'success'), 0)::bigint AS fee_total,
      COALESCE(MIN(tx.profit) FILTER (WHERE tx.status = 'success'), 0)::bigint AS fee_min,
      COALESCE(MAX(tx.profit) FILTER (WHERE tx.status = 'success'), 0)::bigint AS fee_max,
      COALESCE(SUM(tx.amount) FILTER (WHERE tx.status = 'success'), 0)::bigint AS gross,
      COALESCE(SUM(tx.amount) FILTER (WHERE tx.status = 'pending'), 0)::bigint AS outstanding,
      COALESCE(SUM(tx.amount) FILTER (WHERE tx.status = 'refunded'), 0)::bigint AS deducted,
      COUNT(*) FILTER (WHERE tx.status = 'failed') AS failed_count
    FROM public.transactions tx
    WHERE COALESCE(tx.channel, 'production') <> 'simulation'
      AND tx.created_at >= p_start
      AND tx.created_at < p_end
    GROUP BY 1, 2, 3, 4
  )
  SELECT
    g.mitra_id,
    COALESCE(NULLIF(btrim(mitra.full_name), ''), NULLIF(btrim(mitra.username), ''), ''),
    g.submitra_id,
    COALESCE(NULLIF(btrim(submitra.full_name), ''), NULLIF(btrim(submitra.username), ''), ''),
    g.loket_id,
    COALESCE(NULLIF(btrim(loket.full_name), ''), NULLIF(btrim(loket.username), ''), ''),
    COALESCE(loket.loket_code, ''),
    g.product,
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
      CASE WHEN g.outstanding > 0 THEN 'Masih ada OS' END,
      CASE WHEN g.deducted > 0 THEN 'Ada refund' END,
      CASE WHEN g.failed_count > 0 THEN 'Ada transaksi gagal tanpa potong saldo' END
    )
  FROM grouped g
  LEFT JOIN public.profiles mitra ON mitra.id = g.mitra_id
  LEFT JOIN public.profiles submitra ON submitra.id = g.submitra_id
  LEFT JOIN public.profiles loket ON loket.id = g.loket_id
  WHERE (g.sheets > 0 OR g.outstanding > 0 OR g.deducted > 0 OR g.failed_count > 0)
    AND (
      btrim(COALESCE(p_query, '')) = ''
      OR g.product ILIKE '%' || btrim(p_query) || '%'
      OR COALESCE(mitra.full_name, '') ILIKE '%' || btrim(p_query) || '%'
      OR COALESCE(mitra.username, '') ILIKE '%' || btrim(p_query) || '%'
      OR COALESCE(submitra.full_name, '') ILIKE '%' || btrim(p_query) || '%'
      OR COALESCE(submitra.username, '') ILIKE '%' || btrim(p_query) || '%'
      OR COALESCE(loket.full_name, '') ILIKE '%' || btrim(p_query) || '%'
      OR COALESCE(loket.username, '') ILIKE '%' || btrim(p_query) || '%'
      OR COALESCE(loket.loket_code, '') ILIKE '%' || btrim(p_query) || '%'
    )
  ORDER BY 2, 4, 7, 8;
$$;

REVOKE ALL ON FUNCTION public.fee_sheet(timestamptz, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fee_sheet(timestamptz, timestamptz, text) TO service_role;
