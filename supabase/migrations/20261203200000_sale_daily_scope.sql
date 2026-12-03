/*
  Rekap harian per jenjang: Loket, Sub Mitra, Mitra, Super Admin.
  Satu transaksi sukses menambah paling banyak empat baris, bukan seluruh tabel.
  Kurva membaca sekitar seratus hari untuk satu akun, tetap cepat pada 100.000 loket.
  Browser tidak membaca tabel ini. API memakai service role.
*/

CREATE TABLE IF NOT EXISTS public.sale_daily_scope (
  day date NOT NULL,
  scope_role text NOT NULL,
  scope_id uuid NOT NULL,
  success_count integer NOT NULL DEFAULT 0,
  success_amount bigint NOT NULL DEFAULT 0,
  pending_count integer NOT NULL DEFAULT 0,
  pending_amount bigint NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, scope_role, scope_id)
);

CREATE INDEX IF NOT EXISTS idx_sale_daily_scope_reader
  ON public.sale_daily_scope (scope_role, scope_id, day DESC);

ALTER TABLE public.sale_daily_scope ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sale_daily_scope FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.apply_sale_bucket(
  p_day date,
  p_role text,
  p_id uuid,
  p_status text,
  p_amount bigint,
  p_sign integer
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  qty integer := CASE WHEN p_status IN ('success', 'pending', 'failed') THEN p_sign ELSE 0 END;
  money bigint := CASE WHEN p_status IN ('success', 'pending') THEN p_sign * COALESCE(p_amount, 0) ELSE 0 END;
BEGIN
  IF p_day IS NULL OR p_id IS NULL OR p_role IS NULL OR qty = 0 THEN
    RETURN;
  END IF;
  INSERT INTO public.sale_daily_scope AS bucket (
    day, scope_role, scope_id,
    success_count, success_amount,
    pending_count, pending_amount,
    failed_count
  ) VALUES (
    p_day, p_role, p_id,
    CASE WHEN p_status = 'success' THEN GREATEST(qty, 0) ELSE 0 END,
    CASE WHEN p_status = 'success' THEN GREATEST(money, 0) ELSE 0 END,
    CASE WHEN p_status = 'pending' THEN GREATEST(qty, 0) ELSE 0 END,
    CASE WHEN p_status = 'pending' THEN GREATEST(money, 0) ELSE 0 END,
    CASE WHEN p_status = 'failed' THEN GREATEST(qty, 0) ELSE 0 END
  )
  ON CONFLICT (day, scope_role, scope_id) DO UPDATE SET
    success_count = GREATEST(0, bucket.success_count + CASE WHEN p_status = 'success' THEN qty ELSE 0 END),
    success_amount = GREATEST(0, bucket.success_amount + CASE WHEN p_status = 'success' THEN money ELSE 0 END),
    pending_count = GREATEST(0, bucket.pending_count + CASE WHEN p_status = 'pending' THEN qty ELSE 0 END),
    pending_amount = GREATEST(0, bucket.pending_amount + CASE WHEN p_status = 'pending' THEN money ELSE 0 END),
    failed_count = GREATEST(0, bucket.failed_count + CASE WHEN p_status = 'failed' THEN qty ELSE 0 END),
    updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_sale_row(
  p_at timestamptz,
  p_loket uuid,
  p_user uuid,
  p_submitra uuid,
  p_mitra uuid,
  p_super uuid,
  p_status text,
  p_amount bigint,
  p_channel text,
  p_sign integer
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner uuid := COALESCE(p_loket, p_user);
  book date := (COALESCE(p_at, now()) AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
  IF COALESCE(p_channel, 'production') = 'simulation' OR owner IS NULL THEN
    RETURN;
  END IF;
  PERFORM public.apply_sale_bucket(book, 'loket', owner, p_status, p_amount, p_sign);
  IF p_submitra IS NOT NULL THEN
    PERFORM public.apply_sale_bucket(book, 'submitra', p_submitra, p_status, p_amount, p_sign);
  END IF;
  IF p_mitra IS NOT NULL THEN
    PERFORM public.apply_sale_bucket(book, 'mitra', p_mitra, p_status, p_amount, p_sign);
  END IF;
  IF p_super IS NOT NULL THEN
    PERFORM public.apply_sale_bucket(book, 'super_admin', p_super, p_status, p_amount, p_sign);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_sale_daily_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.apply_sale_row(OLD.created_at, OLD.loket_id, OLD.user_id, OLD.submitra_id, OLD.mitra_id, OLD.super_admin_id, OLD.status, OLD.amount, OLD.channel, -1);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM public.apply_sale_row(NEW.created_at, NEW.loket_id, NEW.user_id, NEW.submitra_id, NEW.mitra_id, NEW.super_admin_id, NEW.status, NEW.amount, NEW.channel, 1);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS transactions_sync_sale_daily ON public.transactions;
CREATE TRIGGER transactions_sync_sale_daily
  AFTER INSERT OR UPDATE OF status, amount, channel, loket_id, user_id, submitra_id, mitra_id, super_admin_id OR DELETE
  ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.sync_sale_daily_scope();

CREATE OR REPLACE FUNCTION public.sale_curve(p_actor uuid, p_role text, p_since date)
RETURNS TABLE(day date, success_count integer, success_amount bigint, pending_count integer, pending_amount bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  scope text := CASE
    WHEN replace(lower(COALESCE(p_role, '')), '-', '_') IN ('super_admin', 'superadmin') THEN 'super_admin'
    WHEN replace(lower(COALESCE(p_role, '')), '-', '_') = 'mitra' THEN 'mitra'
    WHEN replace(lower(COALESCE(p_role, '')), '-', '_') IN ('submitra', 'sub_mitra') THEN 'submitra'
    WHEN replace(lower(COALESCE(p_role, '')), '-', '_') = 'loket' THEN 'loket'
    ELSE ''
  END;
  start_day date := COALESCE(p_since, (timezone('Asia/Jakarta', now()))::date - 100);
BEGIN
  IF p_actor IS NULL OR scope = '' THEN
    RETURN;
  END IF;
  IF scope = 'super_admin' THEN
    RETURN QUERY
    SELECT bucket.day,
           SUM(bucket.success_count)::integer,
           SUM(bucket.success_amount)::bigint,
           SUM(bucket.pending_count)::integer,
           SUM(bucket.pending_amount)::bigint
    FROM public.sale_daily_scope bucket
    WHERE bucket.scope_role = 'super_admin'
      AND bucket.day >= start_day
    GROUP BY bucket.day
    ORDER BY bucket.day;
    RETURN;
  END IF;
  RETURN QUERY
  SELECT bucket.day, bucket.success_count, bucket.success_amount, bucket.pending_count, bucket.pending_amount
  FROM public.sale_daily_scope bucket
  WHERE bucket.scope_role = scope
    AND bucket.scope_id = p_actor
    AND bucket.day >= start_day
  ORDER BY bucket.day;
END;
$$;

INSERT INTO public.sale_daily_scope (day, scope_role, scope_id, success_count, success_amount, pending_count, pending_amount, failed_count)
SELECT book, 'loket', owner,
       COUNT(*) FILTER (WHERE status = 'success'),
       COALESCE(SUM(amount) FILTER (WHERE status = 'success'), 0),
       COUNT(*) FILTER (WHERE status = 'pending'),
       COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0),
       COUNT(*) FILTER (WHERE status = 'failed')
FROM (
  SELECT (created_at AT TIME ZONE 'Asia/Jakarta')::date AS book,
         COALESCE(loket_id, user_id) AS owner,
         status,
         COALESCE(amount, 0) AS amount
  FROM public.transactions
  WHERE COALESCE(channel, 'production') <> 'simulation'
    AND status IN ('success', 'pending', 'failed')
    AND COALESCE(loket_id, user_id) IS NOT NULL
) AS sourced
GROUP BY book, owner
ON CONFLICT (day, scope_role, scope_id) DO UPDATE SET
  success_count = EXCLUDED.success_count,
  success_amount = EXCLUDED.success_amount,
  pending_count = EXCLUDED.pending_count,
  pending_amount = EXCLUDED.pending_amount,
  failed_count = EXCLUDED.failed_count,
  updated_at = now();

INSERT INTO public.sale_daily_scope (day, scope_role, scope_id, success_count, success_amount, pending_count, pending_amount, failed_count)
SELECT book, scope_role, scope_id,
       COUNT(*) FILTER (WHERE status = 'success'),
       COALESCE(SUM(amount) FILTER (WHERE status = 'success'), 0),
       COUNT(*) FILTER (WHERE status = 'pending'),
       COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0),
       COUNT(*) FILTER (WHERE status = 'failed')
FROM (
  SELECT (created_at AT TIME ZONE 'Asia/Jakarta')::date AS book,
         scope.scope_role,
         scope.scope_id,
         status,
         COALESCE(amount, 0) AS amount
  FROM public.transactions
  CROSS JOIN LATERAL (
    VALUES
      ('submitra', submitra_id),
      ('mitra', mitra_id),
      ('super_admin', super_admin_id)
  ) AS scope(scope_role, scope_id)
  WHERE COALESCE(channel, 'production') <> 'simulation'
    AND status IN ('success', 'pending', 'failed')
    AND scope.scope_id IS NOT NULL
) AS sourced
GROUP BY book, scope_role, scope_id
ON CONFLICT (day, scope_role, scope_id) DO UPDATE SET
  success_count = EXCLUDED.success_count,
  success_amount = EXCLUDED.success_amount,
  pending_count = EXCLUDED.pending_count,
  pending_amount = EXCLUDED.pending_amount,
  failed_count = EXCLUDED.failed_count,
  updated_at = now();

REVOKE ALL ON FUNCTION public.apply_sale_bucket(date, text, uuid, text, bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_sale_row(timestamptz, uuid, uuid, uuid, uuid, uuid, text, bigint, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_sale_daily_scope() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sale_curve(uuid, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sale_curve(uuid, text, date) TO service_role;
