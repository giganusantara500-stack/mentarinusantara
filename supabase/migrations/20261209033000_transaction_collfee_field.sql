-- ledger_stamp_sale_mutation menyimpan transaksi di record sale
-- (transactions%ROWTYPE) lalu membaca sale.collfee.
-- Tabel transactions dari skema awal tidak punya kolom collfee, jadi
-- Postgres mengembalikan 42703: record "sale" has no field "collfee".
-- Kolom ditambahkan bila belum ada. Pembacaan memakai to_jsonb agar
-- nama field yang belum ada menjadi 0, bukan error. Saldo tidak diubah.
-- Aman dijalankan dua kali.

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS tagihan bigint,
  ADD COLUMN IF NOT EXISTS denda bigint,
  ADD COLUMN IF NOT EXISTS admin_fee bigint,
  ADD COLUMN IF NOT EXISTS collfee bigint,
  ADD COLUMN IF NOT EXISTS period text;

ALTER TABLE public.fund_entries
  ADD COLUMN IF NOT EXISTS balance_before bigint,
  ADD COLUMN IF NOT EXISTS cost_price bigint,
  ADD COLUMN IF NOT EXISTS collfee bigint,
  ADD COLUMN IF NOT EXISTS profit bigint,
  ADD COLUMN IF NOT EXISTS reference_no text;

DO $sim$
BEGIN
  IF to_regclass('public.payment_simulations') IS NOT NULL THEN
    ALTER TABLE public.payment_simulations
      ADD COLUMN IF NOT EXISTS tagihan bigint,
      ADD COLUMN IF NOT EXISTS denda bigint,
      ADD COLUMN IF NOT EXISTS admin_fee bigint,
      ADD COLUMN IF NOT EXISTS collfee bigint,
      ADD COLUMN IF NOT EXISTS period text;
  END IF;
END
$sim$;

UPDATE public.transactions
SET collfee = (provider_response->>'collfee')::bigint
WHERE collfee IS NULL
  AND COALESCE(provider_response->>'collfee', '') ~ '^[0-9]+$';

CREATE OR REPLACE FUNCTION public.ledger_stamp_sale_mutation(
  p_key text,
  p_sale uuid,
  p_collfee bigint DEFAULT 0
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  entry public.fund_entries%ROWTYPE;
  sale public.transactions%ROWTYPE;
  v_before bigint;
  v_cost bigint;
  v_collfee bigint;
  v_stored_collfee bigint;
  v_profit bigint;
  v_ref text;
  v_note text;
  fee_key text;
BEGIN
  IF p_key IS NULL OR p_key = '' OR p_sale IS NULL THEN
    RAISE EXCEPTION 'SALDO:Mutasi saldo tidak tercatat. Transaksi tidak ditandai sukses.';
  END IF;
  SELECT * INTO entry FROM public.fund_entries WHERE idempotency_key = p_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SALDO:Mutasi saldo tidak tercatat. Transaksi tidak ditandai sukses.';
  END IF;
  SELECT * INTO sale FROM public.transactions WHERE id = p_sale;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SALDO:Transaksi tidak ditemukan. Mutasi tidak ditutup.';
  END IF;

  v_before := entry.balance_after + entry.amount;
  v_cost := GREATEST(0, COALESCE(sale.cost_price, 0));
  v_stored_collfee := COALESCE((to_jsonb(sale)->>'collfee')::bigint, 0);
  v_collfee := GREATEST(COALESCE(p_collfee, 0), v_stored_collfee);
  v_profit := GREATEST(0, COALESCE(sale.profit, 0));
  v_ref := COALESCE(NULLIF(sale.invoice_code, ''), sale.id::text);
  fee_key := regexp_replace(p_key, ':debit$', ':admin');
  IF v_profit > 0 AND NOT EXISTS (
    SELECT 1 FROM public.fund_entries
    WHERE idempotency_key IN (fee_key, regexp_replace(p_key, ':debit$', ':fee'))
  ) THEN
    RAISE EXCEPTION 'SALDO:Mutasi fee tidak tercatat. Transaksi tidak ditandai sukses.';
  END IF;

  v_note := left(
    'Potong saldo ' || COALESCE(sale.product_name_snapshot, 'transaksi')
    || '. Ref ' || v_ref
    || '. Harga dasar ' || v_cost::text
    || '. Collfee ' || v_collfee::text
    || '. Fee ' || v_profit::text
    || '. Saldo sebelum ' || v_before::text
    || '. Saldo sesudah ' || entry.balance_after::text
    || '.',
    500
  );

  UPDATE public.fund_entries
  SET balance_before = v_before,
      cost_price = v_cost,
      collfee = v_collfee,
      profit = v_profit,
      reference_no = v_ref,
      ticket_id = COALESCE(ticket_id, p_sale),
      note = v_note
  WHERE id = entry.id;

  UPDATE public.fund_entries
  SET cost_price = v_cost,
      collfee = v_collfee,
      profit = v_profit,
      reference_no = v_ref
  WHERE idempotency_key IN (fee_key, regexp_replace(p_key, ':debit$', ':fee'));

  UPDATE public.wallet_ledger
  SET description = v_note
  WHERE reference_id = p_sale
    AND entry_type = 'debit'
    AND reference_type = 'transaction';

  IF v_collfee > 0 AND v_stored_collfee = 0 THEN
    UPDATE public.transactions SET collfee = v_collfee WHERE id = p_sale;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.ledger_stamp_sale_mutation(text, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_stamp_sale_mutation(text, uuid, bigint) TO service_role;

DO $repair_collfee$
DECLARE
  fn record;
  src text;
  original text;
  safe text := 'COALESCE((to_jsonb(sale)->>''collfee'')::bigint, 0)';
  changed integer := 0;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
      AND p.prosrc ~ '(^|[^[:alnum:]_])sale\.collfee([^[:alnum:]_]|$)'
  LOOP
    src := replace(pg_get_functiondef(fn.sig), chr(13), '');
    original := src;
    src := regexp_replace(src, '(^|[^[:alnum:]_])sale\.collfee([^[:alnum:]_]|$)', '\1' || safe || '\2', 'g');
    IF src ~ '(^|[^[:alnum:]_])sale\.collfee([^[:alnum:]_]|$)' THEN
      RAISE EXCEPTION '% masih membaca field sale.collfee.', fn.sig;
    END IF;
    IF position('to_jsonb(sale)' IN src) = 0 THEN
      RAISE EXCEPTION '% tidak memakai pembacaan collfee yang aman.', fn.sig;
    END IF;
    IF src IS NOT DISTINCT FROM original THEN
      CONTINUE;
    END IF;
    EXECUTE src;
    changed := changed + 1;
    RAISE NOTICE '% tidak lagi membaca field sale.collfee.', fn.sig;
  END LOOP;

  IF to_regprocedure('public.stamp_sale_hierarchy()') IS NOT NULL THEN
    EXECUTE replace(pg_get_functiondef('public.stamp_sale_hierarchy()'::regprocedure), chr(13), '');
  END IF;

  IF changed = 0 THEN
    RAISE NOTICE 'Tidak ada fungsi lain yang membaca field sale.collfee.';
  END IF;
END
$repair_collfee$;
