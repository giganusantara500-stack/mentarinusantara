-- Hitung lembar fee dari periode tagihan.
-- Tagihan 2 bulan = 2 lembar, 3 bulan = 3 lembar, 1 bulan = 1 lembar.
-- Gagal dan nominal di bawah Rp1.000 tidak dihitung.
-- Fee uang tetap sekali per pembayaran. Lembar hanya menambah hitungan.

CREATE OR REPLACE FUNCTION public.bill_sheets(p_period text, p_amount bigint, p_status text)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  source text := lower(COALESCE(p_period, ''));
  token text;
  months text[] := ARRAY[]::text[];
  match text[];
  labeled int := 0;
  year_num int;
  month_num int;
BEGIN
  IF COALESCE(p_status, '') <> 'success' OR COALESCE(p_amount, 0) < 1000 THEN
    RETURN 0;
  END IF;

  FOR match IN
    SELECT regexp_matches(source, '(januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember)\s+(20\d{2})', 'g')
  LOOP
    year_num := match[2]::int;
    month_num := CASE match[1]
      WHEN 'januari' THEN 1 WHEN 'februari' THEN 2 WHEN 'maret' THEN 3 WHEN 'april' THEN 4
      WHEN 'mei' THEN 5 WHEN 'juni' THEN 6 WHEN 'juli' THEN 7 WHEN 'agustus' THEN 8
      WHEN 'september' THEN 9 WHEN 'oktober' THEN 10 WHEN 'november' THEN 11 ELSE 12
    END;
    token := year_num::text || lpad(month_num::text, 2, '0');
    IF NOT token = ANY (months) THEN months := months || token; END IF;
  END LOOP;

  FOR match IN
    SELECT regexp_matches(source, '\m(jan|feb|mar|apr|mei|jun|jul|agu|ags|sep|okt|nov|des)\M[\. ]*''?(\d{2})\M', 'g')
  LOOP
    year_num := CASE WHEN match[2]::int >= 70 THEN 1900 ELSE 2000 END + match[2]::int;
    month_num := CASE match[1]
      WHEN 'jan' THEN 1 WHEN 'feb' THEN 2 WHEN 'mar' THEN 3 WHEN 'apr' THEN 4
      WHEN 'mei' THEN 5 WHEN 'jun' THEN 6 WHEN 'jul' THEN 7
      WHEN 'agu' THEN 8 WHEN 'ags' THEN 8 WHEN 'sep' THEN 9 WHEN 'okt' THEN 10
      WHEN 'nov' THEN 11 ELSE 12
    END;
    token := year_num::text || lpad(month_num::text, 2, '0');
    IF NOT token = ANY (months) THEN months := months || token; END IF;
  END LOOP;

  FOR match IN
    SELECT regexp_matches(source, '\m(20\d{2})(0[1-9]|1[0-2])\M', 'g')
  LOOP
    token := match[1] || match[2];
    IF NOT token = ANY (months) THEN months := months || token; END IF;
  END LOOP;

  labeled := COALESCE((regexp_match(source, '(\d+)\s+lembar'))[1]::int, 0);
  IF labeled < 0 OR labeled > 24 THEN labeled := 0; END IF;
  IF cardinality(months) = 0 AND labeled = 0 THEN
    RETURN 1;
  END IF;
  RETURN GREATEST(cardinality(months), labeled, 1);
END;
$$;

REVOKE ALL ON FUNCTION public.bill_sheets(text, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bill_sheets(text, bigint, text) TO service_role;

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
        COALESCE(SUM(public.bill_sheets(COALESCE(NULLIF(btrim(tx.period), ''), tx.provider_response->>'period', ''), tx.amount, tx.status)), 0)::bigint AS sheets,
        COALESCE(SUM(tx.profit) FILTER (WHERE tx.status = 'success' AND tx.amount >= 1000), 0)::bigint AS fee_total,
        COALESCE(MIN(tx.profit) FILTER (WHERE tx.status = 'success' AND tx.amount >= 1000), 0)::bigint AS fee_min,
        COALESCE(MAX(tx.profit) FILTER (WHERE tx.status = 'success' AND tx.amount >= 1000), 0)::bigint AS fee_max,
        COALESCE(SUM(tx.amount) FILTER (WHERE tx.status = 'success' AND tx.amount >= 1000), 0)::bigint AS gross,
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
