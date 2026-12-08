-- Setiap potongan saldo sukses menyimpan jejak: harga dasar, collfee, fee,
-- saldo sebelum/sesudah, dan nomor transaksi. Bila jejak tidak ada, status
-- tidak menjadi sukses. Gagal dan pending tidak memanggil fungsi ini.
-- Aman dijalankan dua kali.

ALTER TABLE public.fund_entries
  ADD COLUMN IF NOT EXISTS balance_before bigint,
  ADD COLUMN IF NOT EXISTS cost_price bigint,
  ADD COLUMN IF NOT EXISTS collfee bigint,
  ADD COLUMN IF NOT EXISTS profit bigint,
  ADD COLUMN IF NOT EXISTS reference_no text;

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
  v_collfee := GREATEST(COALESCE(p_collfee, 0), COALESCE(sale.collfee, 0));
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

  IF v_collfee > 0 AND COALESCE(sale.collfee, 0) = 0 THEN
    UPDATE public.transactions SET collfee = v_collfee WHERE id = p_sale;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.ledger_stamp_sale_mutation(text, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_stamp_sale_mutation(text, uuid, bigint) TO service_role;

DO $fix$
DECLARE
  src text;
  debit_pos integer;
  tail text;
  rel integer;
  chunk text;
  semi integer;
  statement text;
  stamped text;
BEGIN
  src := replace(pg_get_functiondef('public.ledger_api(text,uuid,jsonb)'::regprocedure), chr(13), '');
  IF position('ledger_stamp_sale_mutation' IN src) = 0 THEN
    debit_pos := position(''':debit''' IN src);
    IF debit_pos = 0 THEN
      RAISE EXCEPTION 'Blok potong saldo pada ledger_api tidak dikenali.';
    END IF;
    tail := substr(src, debit_pos);
    rel := position('UPDATE public.transactions' IN tail);
    IF rel = 0 THEN
      RAISE EXCEPTION 'Update sukses setelah potong saldo tidak dikenali.';
    END IF;
    chunk := substr(tail, rel);
    semi := position(';' IN chunk);
    IF semi = 0 THEN
      RAISE EXCEPTION 'Akhir update sukses tidak dikenali.';
    END IF;
    statement := substr(chunk, 1, semi);
    IF position('success' IN statement) = 0 THEN
      RAISE EXCEPTION 'Update sukses setelah potong saldo tidak dikenali. Cuplikan: %', substr(chunk, 1, 400);
    END IF;
    stamped := statement || chr(10)
      || '    PERFORM public.ledger_stamp_sale_mutation(client_ref || '':debit'', sale.id, CASE WHEN COALESCE(p_payload->>''collfee'', '''') ~ ''^[0-9]+$'' THEN (p_payload->>''collfee'')::bigint ELSE 0 END);';
    src := replace(src, statement, stamped);
    EXECUTE src;
  END IF;

  src := replace(pg_get_functiondef('public.ledger_api(text,uuid,jsonb)'::regprocedure), chr(13), '');
  IF position('''balanceBefore''' IN src) = 0 AND position('''balanceAfter'', e.balance_after' IN src) > 0 THEN
    src := replace(
      src,
      '''balanceAfter'', e.balance_after, ''route'', e.route',
      '''balanceAfter'', e.balance_after, ''balanceBefore'', e.balance_before, ''costPrice'', e.cost_price, ''collfee'', e.collfee, ''profit'', e.profit, ''referenceNo'', e.reference_no, ''route'', e.route'
    );
    EXECUTE src;
  END IF;
  RAISE NOTICE 'Jejak mutasi penjualan sudah terpasang.';
END
$fix$;
